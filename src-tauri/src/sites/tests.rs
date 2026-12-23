use std::sync::atomic::AtomicUsize;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::time::timeout;

use super::*;

/// A web server on this computer. `respond` gets the request and returns the
/// whole response, or None to say nothing at all.
struct Web {
    port: u16,
    requests: Arc<AtomicUsize>,
    task: JoinHandle<()>,
}

impl Drop for Web {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn web(respond: impl Fn(&str) -> Option<String> + Send + Sync + 'static) -> Web {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let requests = Arc::new(AtomicUsize::new(0));
    let (respond, count) = (Arc::new(respond), requests.clone());
    let task = tokio::spawn(async move {
        loop {
            let (mut socket, _) = listener.accept().await.unwrap();
            let (respond, count) = (respond.clone(), count.clone());
            tokio::spawn(async move {
                let mut buffer = [0; 4096];
                let read = socket.read(&mut buffer).await.unwrap_or(0);
                count.fetch_add(1, Ordering::SeqCst);
                match respond(&String::from_utf8_lossy(&buffer[..read])) {
                    Some(response) => drop(socket.write_all(response.as_bytes()).await),
                    None => sleep(Duration::from_secs(60)).await,
                }
            });
        }
    });
    Web { port, requests, task }
}

fn status(code: u16) -> Option<String> {
    Some(format!("HTTP/1.1 {code} X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"))
}

fn site(port: u16) -> Site {
    let url = format!("http://127.0.0.1:{port}/");
    Site { id: "s".into(), name: "Shop".into(), url, interval_secs: 10, timeout_secs: 1 }
}

async fn check(site: &Site) -> Answer {
    Client { user_agent: "Test/1".into() }.check(site).await
}

#[tokio::test]
async fn only_errors_and_silence_count_as_down() {
    for (code, up) in [(200, true), (204, true), (304, true), (401, false), (404, false), (500, false), (503, false)] {
        let web = web(move |_| status(code)).await;
        let answer = check(&site(web.port)).await;
        assert_eq!((answer.http_status, answer.problem.is_none()), (Some(code), up), "{code}");
        assert!(answer.took.is_some());
    }
    let web = web(|_| None).await;
    assert_eq!(check(&site(web.port)).await.problem.unwrap(), "No answer within 1 second.");
}

#[tokio::test]
async fn redirects_are_followed_but_not_forever() {
    let to = |path: &str| Some(format!("HTTP/1.1 302 X\r\nLocation: {path}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"));
    let login = web(move |request| if request.starts_with("GET /login ") { status(200) } else { to("/login") }).await;
    assert_eq!(check(&site(login.port)).await.http_status, Some(200));
    let circle = web(move |_| to("/")).await;
    assert!(check(&site(circle.port)).await.problem.unwrap().contains("redirects"));
    // Never leaves the web.
    let file = web(move |_| to("file:///C:/Windows/win.ini")).await;
    assert!(check(&site(file.port)).await.problem.unwrap().contains("not a web address"));
}

#[tokio::test]
async fn problems_are_explained_without_the_address() {
    let closed = { web(|_| None).await.port };
    sleep(Duration::from_millis(50)).await;
    // Windows tries for two seconds before it gives up.
    let refused = check(&Site { timeout_secs: 10, ..site(closed) }).await.problem.unwrap();
    assert!(refused.contains("refused"), "{refused}");
    let garbage = web(|_| Some("this is not HTTP\r\n\r\n".into())).await;
    let mut secret = site(garbage.port);
    secret.url += "health?token=hunter2";
    let problem = check(&secret).await.problem.unwrap();
    assert!(!problem.contains("hunter2") && !problem.contains("127.0.0.1"), "{problem}");
    let edited_by_hand = Site { url: "file:///C:/x".into(), ..site(1) };
    assert!(check(&edited_by_hand).await.problem.unwrap().contains("http"));
}

#[test]
fn one_failure_is_not_down_and_news_comes_once() {
    let mut record = Record::default();
    let steps = [
        // Down when the app starts is shown, but it did not "go" down.
        (false, Verdict::Doubt, false),
        (false, Verdict::Down, false),
        (true, Verdict::Up, true),
        // A hiccup.
        (false, Verdict::Doubt, false),
        (true, Verdict::Up, false),
        (false, Verdict::Doubt, false),
        (false, Verdict::Down, true),
        (false, Verdict::Down, false),
        (true, Verdict::Up, true),
        (true, Verdict::Up, false),
    ];
    for (step, (answered, verdict, news)) in steps.into_iter().enumerate() {
        assert_eq!(record.judge(answered, false), (verdict, news), "step {step}");
    }
}

#[test]
fn being_offline_is_no_news_about_the_site() {
    let mut record = Record { up: Some(true), doubt: false };
    assert_eq!(record.judge(false, false).0, Verdict::Doubt);
    assert_eq!(record.judge(false, true), (Verdict::Offline, false));
    // The first failure with a connection is a first failure again.
    assert_eq!(record.judge(false, false), (Verdict::Doubt, false));
    assert_eq!(record.judge(false, false), (Verdict::Down, true));
    assert_eq!(record.judge(false, true), (Verdict::Offline, false));
    assert_eq!(record.judge(true, false), (Verdict::Up, true));
}

#[test]
fn what_a_missing_connection_explains() {
    let place = |url: &str| check::place(&url.parse().unwrap());
    let answer = |http_status| Answer { http_status, took: None, problem: Some("x".into()) };
    let blamed = |connectivity, url| blame_connection(&answer(None), connectivity, place(url));
    // The site itself said so.
    assert!(!blame_connection(&answer(Some(503)), Connectivity::LocalOnly, place("https://example.com")));
    for url in ["http://localhost:3000", "http://127.0.0.1", "http://[::1]:80", "http://app.localhost"] {
        assert!(!blamed(Connectivity::None, url), "{url}");
    }
    for url in ["http://192.168.1.5", "http://10.0.0.1", "http://[fd00::1]"] {
        assert!(blamed(Connectivity::None, url) && !blamed(Connectivity::LocalOnly, url), "{url}");
    }
    assert!(blamed(Connectivity::LocalOnly, "https://example.com"));
    assert!(!blamed(Connectivity::Internet, "https://example.com"));
    assert!(!blamed(Connectivity::Unknown, "https://example.com"));
}

// ---- The monitor ----

struct Watching {
    monitor: Arc<Monitor>,
    statuses: mpsc::UnboundedReceiver<SiteStatus>,
    changes: mpsc::UnboundedReceiver<Change>,
}

/// An interval of 10 "seconds" lasts 100 ms.
fn watching(connectivity: Connectivity) -> Watching {
    watching_with(Box::new(move || connectivity))
}

fn watching_with(connectivity: Box<dyn Fn() -> Connectivity + Send + Sync>) -> Watching {
    let (send_status, statuses) = mpsc::unbounded_channel();
    let (send_change, changes) = mpsc::unbounded_channel();
    let ms = Duration::from_millis;
    let timing = Timing { confirm_after: ms(20), confirm_unanswered: ms(20), offline_retry: ms(20), second: ms(10) };
    let listeners = Listeners {
        status: Box::new(move |status| drop(send_status.send(status))),
        change: Box::new(move |change| drop(send_change.send(change))),
    };
    let monitor = Monitor::new("Test/1", connectivity, timing, listeners);
    Watching { monitor, statuses, changes }
}

impl Watching {
    async fn until(&mut self, state: SiteState) -> SiteStatus {
        let wait = async {
            loop {
                let status = self.statuses.recv().await.unwrap();
                if status.state == state {
                    return status;
                }
            }
        };
        timeout(Duration::from_secs(10), wait).await.unwrap_or_else(|_| panic!("never {state:?}"))
    }
}

#[tokio::test]
async fn reports_going_down_and_recovering() {
    let healthy = Arc::new(AtomicBool::new(true));
    let answer = healthy.clone();
    let web = web(move |_| status(if answer.load(Ordering::SeqCst) { 200 } else { 503 })).await;
    let mut w = watching(Connectivity::Internet);
    w.monitor.watch(site(web.port));
    let up = w.until(SiteState::Up).await;
    assert_eq!((up.http_status, up.message), (Some(200), None));
    healthy.store(false, Ordering::SeqCst);
    let down = w.until(SiteState::Down).await;
    assert!(down.since >= up.since && !down.confirming);
    healthy.store(true, Ordering::SeqCst);
    w.until(SiteState::Up).await;
    let first = w.changes.recv().await.unwrap();
    assert_eq!((first.up, first.name.as_str()), (false, "Shop"));
    assert!(first.problem.unwrap().contains("503"));
    assert!(w.changes.recv().await.unwrap().up);
    assert!(w.changes.try_recv().is_err());
}

#[tokio::test]
async fn offline_is_shown_without_news() {
    let mut w = watching(Connectivity::None);
    // Reserved for documentation, so nobody is there. The name never resolves.
    w.monitor.watch(Site { url: "http://site.invalid/".into(), ..site(1) });
    w.until(SiteState::Offline).await;
    assert!(w.changes.try_recv().is_err());
}

#[tokio::test]
async fn being_offline_in_between_does_not_change_since_when() {
    let online = Arc::new(AtomicBool::new(true));
    let now = online.clone();
    let mut w = watching_with(Box::new(move || match now.load(Ordering::SeqCst) {
        true => Connectivity::Internet,
        false => Connectivity::None,
    }));
    w.monitor.watch(Site { url: "http://site.invalid/".into(), ..site(1) });
    let down = w.until(SiteState::Down).await;
    assert!(down.since.is_some());
    online.store(false, Ordering::SeqCst);
    assert_eq!(w.until(SiteState::Offline).await.since, down.since);
    online.store(true, Ordering::SeqCst);
    assert_eq!(w.until(SiteState::Down).await.since, down.since);
}

#[tokio::test]
async fn a_removed_site_is_left_alone() {
    let web = web(|_| status(200)).await;
    let mut w = watching(Connectivity::Internet);
    w.monitor.watch(site(web.port));
    w.until(SiteState::Up).await;
    w.monitor.forget("s");
    sleep(Duration::from_millis(50)).await;
    let before = web.requests.load(Ordering::SeqCst);
    sleep(Duration::from_millis(400)).await;
    assert_eq!(web.requests.load(Ordering::SeqCst), before);
    assert!(w.monitor.statuses().is_empty());
    assert!(w.monitor.check_now("s").await.is_err());
}

#[tokio::test]
async fn an_edit_keeps_what_is_known_unless_the_address_changes() {
    let web = web(|_| status(200)).await;
    let mut w = watching(Connectivity::Internet);
    w.monitor.watch(site(web.port));
    let known = w.until(SiteState::Up).await;
    w.monitor.watch(Site { name: "Renamed".into(), ..site(web.port) });
    let kept = &w.monitor.statuses()[0];
    assert_eq!((kept.state, kept.since), (SiteState::Up, known.since));
    assert!(kept.revision > known.revision);
    w.monitor.watch(Site { url: format!("http://127.0.0.1:{}/other", web.port), ..site(web.port) });
    assert_eq!(w.monitor.statuses()[0].state, SiteState::Checking);
    assert_eq!(w.monitor.statuses().len(), 1);
}

#[tokio::test]
async fn checks_on_request_without_waiting_for_the_interval() {
    let web = web(|_| status(200)).await;
    let mut w = watching(Connectivity::Internet);
    w.monitor.watch(Site { interval_secs: 86_400, ..site(web.port) });
    w.until(SiteState::Up).await;
    let result = timeout(Duration::from_secs(5), w.monitor.check_now("s")).await.unwrap().unwrap();
    assert_eq!((result.state, result.http_status), (SiteState::Up, Some(200)));
    assert_eq!(web.requests.load(Ordering::SeqCst), 2);
    // Started once only, whatever the page asks for.
    w.monitor.begin(vec![]);
    w.monitor.begin(vec![Site { id: "other".into(), ..site(web.port) }]);
    assert_eq!(w.monitor.statuses().len(), 1);
}

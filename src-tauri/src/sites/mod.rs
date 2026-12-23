//! Checks the user's sites at regular intervals, for as long as the app runs.
//! Independent of Tauri.

mod check;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::sync::{mpsc, oneshot, Semaphore};
use tokio::task::JoinHandle;
use tokio::time::sleep;

use crate::error::{AppError, AppResult};
use crate::model::{now_ms, Site, SiteState, SiteStatus};
use crate::platform::Connectivity;
use crate::validate;
use check::{Answer, Client, Place};

/// The app may start with a hundred sites that are all due at once.
const MAX_AT_ONCE: usize = 16;

pub struct Timing {
    /// One failure can be a hiccup, so a second check follows soon. Only if that
    /// fails too is the site down.
    pub confirm_after: Duration,
    /// The same for a site on the internet that gave no answer at all. That may
    /// be this computer's connection, and Windows needs a while to notice.
    pub confirm_unanswered: Duration,
    /// While this computer is offline.
    pub offline_retry: Duration,
    /// How long one "second" of an interval lasts. Shorter in tests.
    pub second: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            confirm_after: Duration::from_secs(5),
            confirm_unanswered: Duration::from_secs(30),
            offline_retry: Duration::from_secs(15),
            second: Duration::from_secs(1),
        }
    }
}

/// A site went down or recovered. For the notification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    pub site_id: String,
    pub name: String,
    pub up: bool,
    /// Why it is down.
    pub problem: Option<String>,
}

/// Both run while the list is locked, so that nothing arrives out of order. They
/// must not call back.
pub struct Listeners {
    pub status: Box<dyn Fn(SiteStatus) + Send + Sync>,
    pub change: Box<dyn Fn(Change) + Send + Sync>,
}

pub struct Monitor {
    client: Client,
    connectivity: Box<dyn Fn() -> Connectivity + Send + Sync>,
    timing: Timing,
    listeners: Listeners,
    slots: Semaphore,
    begun: AtomicBool,
    watched: Mutex<Watched>,
}

#[derive(Default)]
struct Watched {
    revision: u64,
    sites: HashMap<String, Entry>,
}

struct Entry {
    site: Site,
    /// Tells the current task from one that was replaced while it was checking.
    epoch: u64,
    record: Record,
    status: SiteStatus,
    ask: mpsc::UnboundedSender<oneshot::Sender<()>>,
    task: JoinHandle<()>,
}

impl Drop for Entry {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// What is known for sure about a site.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct Record {
    up: Option<bool>,
    /// The last check failed, but that is not confirmed yet.
    doubt: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict {
    Up,
    Down,
    Doubt,
    Offline,
}

impl Record {
    /// Returns whether this is news as well: only a site that was up goes down,
    /// and only one that was down recovers.
    fn judge(&mut self, answered: bool, offline: bool) -> (Verdict, bool) {
        if answered {
            self.doubt = false;
            let news = self.up.replace(true) == Some(false);
            return (Verdict::Up, news);
        }
        if offline {
            // Says nothing about the site, so what was known still counts.
            self.doubt = false;
            return (Verdict::Offline, false);
        }
        if self.up == Some(false) {
            return (Verdict::Down, false);
        }
        if !std::mem::replace(&mut self.doubt, true) {
            return (Verdict::Doubt, false);
        }
        self.doubt = false;
        let news = self.up.replace(false) == Some(true);
        (Verdict::Down, news)
    }
}

/// Whether a failed check is explained by this computer having no connection.
fn blame_connection(answer: &Answer, connectivity: Connectivity, place: Place) -> bool {
    // An error from the site itself proves that the connection works.
    if answer.http_status.is_some() {
        return false;
    }
    match (connectivity, place) {
        (Connectivity::Unknown | Connectivity::Internet, _) | (_, Place::ThisComputer) => false,
        (Connectivity::LocalOnly, place) => place == Place::Elsewhere,
        (Connectivity::None, _) => true,
    }
}

impl Monitor {
    pub fn new(
        user_agent: &str,
        connectivity: Box<dyn Fn() -> Connectivity + Send + Sync>,
        timing: Timing,
        listeners: Listeners,
    ) -> Arc<Self> {
        Arc::new(Self {
            client: Client { user_agent: user_agent.to_owned() },
            connectivity,
            timing,
            listeners,
            slots: Semaphore::new(MAX_AT_ONCE),
            begun: AtomicBool::new(false),
            watched: Mutex::default(),
        })
    }

    /// Starts checking the saved sites. Does nothing after the first time.
    pub fn begin(self: &Arc<Self>, sites: Vec<Site>) {
        if !self.begun.swap(true, Ordering::SeqCst) {
            sites.into_iter().for_each(|site| self.watch(site));
        }
    }

    /// Starts checking a site, at once and then at its interval. If it is already
    /// being checked, the new settings replace the old ones. Needs a Tokio runtime.
    pub fn watch(self: &Arc<Self>, site: Site) {
        let mut watched = self.lock();
        watched.revision += 1;
        let revision = watched.revision;
        let (ask, asks) = mpsc::unbounded_channel();
        let kept = watched.sites.remove(&site.id).filter(|entry| entry.site.url == site.url);
        let (record, mut status) = match &kept {
            Some(entry) => (Record { doubt: false, ..entry.record }, entry.status.clone()),
            None => (Record::default(), unchecked(&site.id)),
        };
        status.revision = revision;
        (self.listeners.status)(status.clone());
        let task = tokio::spawn(self.clone().run(site.clone(), revision, asks));
        watched.sites.insert(site.id.clone(), Entry { site, epoch: revision, record, status, ask, task });
    }

    pub fn forget(&self, site_id: &str) {
        self.lock().sites.remove(site_id);
    }

    pub fn statuses(&self) -> Vec<SiteStatus> {
        self.lock().sites.values().map(|entry| entry.status.clone()).collect()
    }

    /// Checks a site now and returns the result.
    pub async fn check_now(&self, site_id: &str) -> AppResult<SiteStatus> {
        let (done, wait) = oneshot::channel();
        {
            let watched = self.lock();
            let entry = watched.sites.get(site_id).ok_or_else(|| AppError::not_found("site"))?;
            let _ = entry.ask.send(done);
        }
        // An error means that the site was changed or removed in the meantime.
        let _ = wait.await;
        let watched = self.lock();
        watched.sites.get(site_id).map(|entry| entry.status.clone()).ok_or_else(|| AppError::not_found("site"))
    }

    async fn run(self: Arc<Self>, site: Site, epoch: u64, mut asks: mpsc::UnboundedReceiver<oneshot::Sender<()>>) {
        // Dropping them tells whoever asked that the check is done.
        let mut asked = Vec::new();
        loop {
            let answer = match self.slots.acquire().await {
                Ok(_slot) => self.client.check(&site).await,
                Err(_) => return,
            };
            let Some(pause) = self.record(&site, epoch, answer) else { return };
            asked.clear();
            tokio::select! {
                () = sleep(pause) => {}
                ask = asks.recv() => asked.extend(ask),
            }
            while let Ok(ask) = asks.try_recv() {
                asked.push(ask);
            }
        }
    }

    /// Returns how long to wait before the next check. None if this task was
    /// replaced.
    fn record(&self, site: &Site, epoch: u64, answer: Answer) -> Option<Duration> {
        let place = validate::site_url(&site.url).map_or(Place::ThisComputer, |url| check::place(&url));
        let offline = answer.problem.is_some() && blame_connection(&answer, (self.connectivity)(), place);
        let mut guard = self.lock();
        let watched = &mut *guard;
        let entry = watched.sites.get_mut(&site.id).filter(|entry| entry.epoch == epoch)?;
        let up_before = entry.record.up;
        let (verdict, news) = entry.record.judge(answer.problem.is_none(), offline);

        let interval = site.interval_secs.clamp(validate::MIN_INTERVAL_SECS, validate::MAX_INTERVAL_SECS);
        let interval = self.timing.second * interval;
        let (state, pause) = match verdict {
            Verdict::Up => (SiteState::Up, interval),
            Verdict::Down => (SiteState::Down, interval),
            Verdict::Doubt => {
                let unanswered = answer.http_status.is_none() && place == Place::Elsewhere;
                let confirm = if unanswered { self.timing.confirm_unanswered } else { self.timing.confirm_after };
                // It was not down before, or there would be no doubt.
                let state = if up_before.is_some() { SiteState::Up } else { SiteState::Checking };
                (state, interval.min(confirm))
            }
            Verdict::Offline => (SiteState::Offline, interval.min(self.timing.offline_retry)),
        };
        let now = now_ms();
        watched.revision += 1;
        let status = &mut entry.status;
        status.state = state;
        // Not when this computer goes offline and comes back.
        if entry.record.up != up_before {
            status.since = Some(now);
        }
        status.confirming = verdict == Verdict::Doubt;
        status.checked_at = Some(now);
        status.http_status = answer.http_status;
        status.response_ms = answer.took.map(|took| took.as_millis().try_into().unwrap_or(u32::MAX));
        status.message = answer.problem.clone();
        status.revision = watched.revision;
        (self.listeners.status)(status.clone());
        if news {
            (self.listeners.change)(Change {
                site_id: site.id.clone(),
                name: entry.site.name.clone(),
                up: verdict == Verdict::Up,
                problem: answer.problem,
            });
        }
        Some(pause)
    }

    fn lock(&self) -> MutexGuard<'_, Watched> {
        self.watched.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn unchecked(site_id: &str) -> SiteStatus {
    SiteStatus {
        site_id: site_id.to_owned(),
        state: SiteState::Checking,
        since: None,
        confirming: false,
        checked_at: None,
        http_status: None,
        response_ms: None,
        message: None,
        revision: 0,
    }
}

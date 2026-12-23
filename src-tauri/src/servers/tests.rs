use std::collections::VecDeque;

use super::*;

/// Answers in order and remembers what was sent.
#[derive(Default)]
struct Fake {
    answers: Mutex<VecDeque<Result<Output, RunError>>>,
    sent: Mutex<Vec<String>>,
    delay: Duration,
}

impl Remote for Fake {
    async fn run(&self, host: &HostAlias, command: &RemoteCommand<'_>, _: Duration) -> Result<Output, RunError> {
        self.sent.lock().unwrap().push(format!("{}: {}", host.as_str(), command.line()));
        sleep(self.delay).await;
        self.answers.lock().unwrap().pop_front().expect("an unexpected command was sent")
    }

    async fn user(&self, _: &HostAlias) -> Option<String> {
        Some("deploy".into())
    }
}

fn answer(code: i32, stdout: &str, stderr: &str) -> Result<Output, RunError> {
    Ok(Output { code: Some(code), stdout: stdout.into(), stderr: stderr.into() })
}

fn servers(answers: impl IntoIterator<Item = Result<Output, RunError>>) -> Servers<Fake> {
    Servers::with(Fake { answers: Mutex::new(answers.into_iter().collect()), ..Fake::default() })
}

fn sent(servers: &Servers<Fake>) -> Vec<String> {
    servers.remote.sent.lock().unwrap().clone()
}

fn web() -> HostAlias {
    HostAlias::parse("web").unwrap()
}

fn unit(name: &str) -> UnitName {
    UnitName::parse(name).unwrap()
}

const PLAIN: &str = "web: env LC_ALL=C systemctl --no-ask-password restart nginx.service";
const SUDO: &str = "web: env LC_ALL=C sudo -n systemctl restart nginx.service";
const NEEDS_AUTH: &str = "Failed to restart nginx.service: Interactive authentication required.\nSee system logs for details.";

#[tokio::test]
async fn restarts_without_sudo_if_allowed() {
    let servers = servers([answer(0, "", "")]);
    servers.restart(&web(), &unit("nginx")).await.unwrap();
    assert_eq!(sent(&servers), [PLAIN]);
}

#[tokio::test]
async fn uses_sudo_only_when_permission_is_missing() {
    let allowed = servers([answer(1, "", NEEDS_AUTH), answer(0, "", "")]);
    allowed.restart(&web(), &unit("nginx")).await.unwrap();
    assert_eq!(sent(&allowed), [PLAIN, SUDO]);

    for (code, stderr) in [
        (1, "Job for nginx.service failed because the control process exited with error code."),
        (5, "Failed to restart nginx.service: Unit nginx.service not found."),
    ] {
        let failing = servers([answer(code, "", stderr)]);
        let error = failing.restart(&web(), &unit("nginx")).await.unwrap_err();
        assert_eq!((error.code, error.detail.as_deref()), (ErrorCode::Remote, Some(stderr)));
        assert_eq!(sent(&failing), [PLAIN]);
    }
}

#[tokio::test]
async fn a_refused_sudo_comes_with_a_rule_for_that_command_only() {
    for (code, refusal) in [
        (1, "sudo: a password is required"),
        (1, "sudo: unable to resolve host web\nsudo: a password is required"),
        (1, "Sorry, user deploy is not allowed to execute '/usr/bin/systemctl restart nginx.service' as root on web."),
        (1, "deploy is not in the sudoers file."),
        (127, "env: 'sudo': No such file or directory"),
    ] {
        let servers = servers([answer(1, "", NEEDS_AUTH), answer(code, "", refusal)]);
        let error = servers.restart(&web(), &unit("nginx")).await.unwrap_err();
        assert_eq!(error.code, ErrorCode::SudoRefused, "{refusal}");
        assert_eq!(error.example.unwrap(), "deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart nginx.service");
    }
}

#[tokio::test]
async fn a_failure_after_sudo_is_not_blamed_on_sudo() {
    for said_before in [
        "sudo: unable to resolve host web: Name or service not known",
        "sudo: setrlimit(RLIMIT_CORE): Operation not permitted",
        "A visitor is not allowed to use this system.",
    ] {
        let servers = servers([
            answer(1, "", NEEDS_AUTH),
            answer(1, "", &format!("{said_before}\nJob for nginx.service failed.")),
        ]);
        assert_eq!(servers.restart(&web(), &unit("nginx")).await.unwrap_err().code, ErrorCode::Remote);
    }
}

/// The restart was tried. Trying again with sudo would be a second one that the
/// user has not confirmed.
#[tokio::test]
async fn a_login_banner_never_causes_a_second_restart() {
    for banner in ["Unauthorized access is not permitted.", "Permission denied to visitors.\nAuthentication required."] {
        for failure in ["Job for nginx.service failed.", "Failed to restart nginx.service: Unit nginx.service not found."] {
            let servers = servers([answer(1, "", &format!("{banner}\n{failure}"))]);
            assert_eq!(servers.restart(&web(), &unit("nginx")).await.unwrap_err().code, ErrorCode::Remote);
            assert_eq!(sent(&servers), [PLAIN]);
        }
    }
}

#[tokio::test]
async fn an_unclear_outcome_is_never_reported_as_failure_or_repeated() {
    let ended = Ok(Output { code: None, stdout: String::new(), stderr: String::new() });
    let lost = answer(255, "", "Connection to web closed by remote host.");
    let crashed = answer(-1073741819, "", "some banner");
    for unclear in [lost, Err(RunError::TimedOut), ended, answer(1, "", ""), crashed] {
        let servers = servers([unclear]);
        let error = servers.restart(&web(), &unit("nginx")).await.unwrap_err();
        assert_eq!(error.code, ErrorCode::Unconfirmed);
        assert_eq!(sent(&servers).len(), 1);
    }
    // But if the connection was never made, nothing can have happened.
    let refused = servers([answer(255, "", "Host key verification failed.")]);
    assert_eq!(refused.restart(&web(), &unit("nginx")).await.unwrap_err().code, ErrorCode::HostKeyUnknown);
}

#[tokio::test(start_paused = true)]
async fn the_same_service_is_not_restarted_twice_at_once() {
    let fake = Fake {
        answers: Mutex::new([answer(0, "", ""), answer(0, "", ""), answer(0, "", "")].into()),
        delay: Duration::from_secs(5),
        ..Fake::default()
    };
    let servers = Servers::with(fake);
    let (web, nginx, db) = (web(), unit("nginx"), unit("db"));
    let (first, second, other) =
        tokio::join!(servers.restart(&web, &nginx), servers.restart(&web, &nginx), servers.restart(&web, &db));
    assert!(first.is_ok() && other.is_ok());
    assert_eq!(second.unwrap_err().code, ErrorCode::AlreadyRunning);
    // And it can be restarted again afterwards.
    servers.restart(&web, &nginx).await.unwrap();
}

const SHOWN: &str = "\
Welcome to web!
Id=nginx.service
Names=nginx.service
LoadState=loaded
ActiveState=active
SubState=running
Result=success
MainPID=812
NRestarts=2
ActiveEnterTimestamp=Tue 2026-12-22 10:11:12 UTC
Description=A web server = fast\x1b[31m

Id=mariadb.service
Names=mariadb.service mysql.service
LoadState=loaded
ActiveState=failed
SubState=failed
Result=exit-code
MainPID=0
ActiveEnterTimestamp=Tue 2026-12-22 09:00:00 UTC
Description=MariaDB

Id=gone.service
Names=gone.service
LoadState=not-found
ActiveState=inactive
SubState=dead
Result=success
ActiveEnterTimestamp=
Description=gone.service
";

#[tokio::test]
async fn reads_the_status_of_each_service_in_order() {
    let servers = servers([answer(0, SHOWN, "")]);
    let units = [unit("gone"), unit("mysql"), unit("nginx"), unit("other")];
    let [gone, mysql, nginx, other] = servers.status(&web(), &units).await.unwrap().try_into().unwrap();
    assert_eq!((gone.state, gone.since), (ServiceState::NotFound, None));
    assert_eq!((mysql.unit.as_str(), mysql.state), ("mysql.service", ServiceState::Failed));
    assert_eq!((mysql.result.as_deref(), mysql.main_pid, mysql.since, mysql.restarts), (Some("exit-code"), None, None, None));
    assert_eq!((nginx.state, nginx.main_pid, nginx.restarts, nginx.result), (ServiceState::Active, Some(812), Some(2), None));
    assert_eq!(nginx.since.as_deref(), Some("Tue 2026-12-22 10:11:12 UTC"));
    assert_eq!(nginx.description, "A web server = fast[31m");
    assert_eq!(other.state, ServiceState::Unknown);
}

#[tokio::test]
async fn does_not_connect_for_a_server_without_services() {
    let servers = servers([]);
    assert!(servers.status(&web(), &[]).await.unwrap().is_empty());
    assert!(sent(&servers).is_empty());
}

#[tokio::test]
async fn explains_why_there_is_no_status() {
    for (reply, code) in [
        (answer(255, "", "deploy@web: Permission denied (publickey)."), ErrorCode::SshAuth),
        (answer(127, "", "env: 'systemctl': No such file or directory"), ErrorCode::Remote),
        (answer(1, "", "System has not been booted with systemd as init system"), ErrorCode::Remote),
        (answer(0, "This account is currently not available.", ""), ErrorCode::Remote),
        (Err(RunError::TimedOut), ErrorCode::Unreachable),
    ] {
        assert_eq!(servers([reply]).status(&web(), &[unit("nginx")]).await.unwrap_err().code, code);
    }
}

#[test]
fn explains_why_there_is_no_journal() {
    let result = |code, stderr| journal_result(&web(), code, stderr, false);
    assert!(result(Some(0), "").is_ok());
    let error = result(Some(1), "No journal files were opened due to insufficient permissions.").unwrap_err();
    assert!(error.message.contains("systemd-journal"));
    assert_eq!(result(Some(255), "Connection to web closed by remote host.").unwrap_err().code, ErrorCode::Unreachable);
    assert_eq!(result(None, "").unwrap_err().code, ErrorCode::Remote);
    let lost = journal_result(&web(), Some(255), "Welcome! Permission denied (publickey) to visitors.", true).unwrap_err();
    assert_eq!(lost.code, ErrorCode::Unreachable);
    assert!(lost.message.contains("was lost"));
}

/// The real ssh program, with a config of its own and nothing that answers.
/// The folder has a space in it, as in "C:\Users\Jane Doe".
struct RealSsh {
    _dir: tempfile::TempDir,
    servers: Servers,
}

impl RealSsh {
    fn new() -> Option<Self> {
        platform::ssh_program()?;
        let dir = tempfile::Builder::new().prefix("jane doe").tempdir().unwrap();
        let config = dir.path().join("user config");
        // A port that was free a moment ago.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let text = format!(
            "Host web hop\n  HostName 127.0.0.1\n  Port {port}\n  User deploy\n  StrictHostKeyChecking no\nHost inner\n  ProxyJump hop\nHost *\n  IdentityAgent none\n  UserKnownHostsFile none\n"
        );
        std::fs::write(&config, text).unwrap();
        only_for_me(&config);
        let platform = platform::current(PathBuf::new());
        let servers = Servers::new(platform, dir.path().join("app data"), vec![config, dir.path().join("missing")]);
        Some(Self { _dir: dir, servers })
    }
}

/// ssh refuses a config file that other accounts can change, and some computers
/// give another account access to the temporary folder.
fn only_for_me(file: &std::path::Path) {
    #[cfg(windows)]
    {
        let me = format!("{}:F", std::env::var("USERNAME").unwrap());
        let result = std::process::Command::new("icacls").arg(file).args(["/inheritance:r", "/grant:r", &me]).output();
        assert!(result.unwrap().status.success());
    }
    #[cfg(not(windows))]
    let _ = file;
}

#[tokio::test(flavor = "multi_thread")]
async fn real_ssh_uses_the_users_config_under_the_strict_settings() {
    let Some(ssh) = RealSsh::new() else { return };
    assert_eq!(ssh.servers.remote.user(&web()).await.as_deref(), Some("deploy"));
    for host in ["web", "inner"] {
        let host = HostAlias::parse(host).unwrap();
        let error = ssh.servers.status(&host, &[unit("nginx")]).await.unwrap_err();
        let detail = error.detail.unwrap_or_default();
        assert_eq!(error.code, ErrorCode::Unreachable, "{detail}");
        assert!(detail.contains("Connection refused"), "{detail}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_log_stream_says_why_and_ends() {
    let Some(ssh) = RealSsh::new() else { return };
    let events = Mutex::new(Vec::new());
    ssh.servers
        .stream_logs(&web(), &unit("nginx"), true, |event| {
            if let ServiceLogEvent::Progress(progress) = event {
                events.lock().unwrap().push((progress.state, progress.error.map(|e| e.code)));
            }
            true
        })
        .await;
    assert_eq!(*events.lock().unwrap(), [("connecting", None), ("failed", Some(ErrorCode::Unreachable))]);
}

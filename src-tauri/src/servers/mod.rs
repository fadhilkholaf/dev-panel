//! systemd services on servers, over SSH: status, restart and journal.

mod client;
pub mod hosts;
pub mod names;
mod problem;
mod remote;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::pin::pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::sync::Notify;
use tokio::time::{sleep, timeout};

use crate::error::{AppError, AppResult, ErrorCode};
use crate::model::{LogEvent, LogProgress, LogStream, ServiceLogEvent, ServiceState, ServiceStatus};
use crate::platform::{self, Launched, Platform};
use crate::process::logs::{capture, CommandLog};
use client::{Output, Remote, RunError, Ssh};
use names::{HostAlias, UnitName};
use remote::{sudoers_rule, RemoteCommand};

/// The exit code ssh uses for its own failures.
const SSH_FAILED: i32 = 255;
const NOT_FOUND: i32 = 127;
const STATUS_LIMIT: Duration = Duration::from_secs(30);
const RECENT_LOGS_LIMIT: Duration = Duration::from_secs(60);
/// systemd itself gives up on most services after 90 seconds to stop and 90 to start.
const RESTART_LIMIT: Duration = Duration::from_secs(200);
/// A connection that has not failed by now is working, even if the journal is
/// empty and has printed nothing. The limit for connecting is 10 seconds, but
/// for each address of the host and each jump host.
const CONNECTED_AFTER: Duration = Duration::from_secs(60);
/// After journalctl has said that it cannot show everything.
const HINT_GRACE: Duration = Duration::from_secs(2);
/// Part of that message.
const HIDDEN_ENTRIES: &str = "not seeing messages from other users";
const MAX_TEXT: usize = 300;

pub struct Servers<R = Ssh> {
    remote: R,
    restarting: Mutex<HashSet<(HostAlias, UnitName)>>,
}

impl Servers {
    /// `dir` is where a config file for ssh is written; `includes` are the config
    /// files of the user and the system.
    pub fn new(platform: Arc<dyn Platform>, dir: PathBuf, includes: Vec<PathBuf>) -> Self {
        Self::with(Ssh::new(platform, dir, includes))
    }

    /// Sends the last lines of a service's journal, then new ones if `live`, until
    /// `send` returns false. Dropping the future ends the connection.
    pub async fn stream_logs(
        &self,
        host: &HostAlias,
        unit: &UnitName,
        live: bool,
        send: impl Fn(ServiceLogEvent) -> bool + Sync,
    ) {
        let progress = |state, error| ServiceLogEvent::Progress(LogProgress { state, error });
        if !send(progress("connecting", None)) {
            return;
        }
        match self.remote.launch(host, &RemoteCommand::Logs { unit, live }).await {
            Ok(launched) => {
                let limit = (!live).then_some(RECENT_LOGS_LIMIT);
                let Some(result) = follow(host, launched, limit, &send).await else { return };
                match result {
                    Ok(()) if live => {
                        let error = AppError::new(ErrorCode::Remote, "The server ended the live log.");
                        send(progress("failed", Some(error)))
                    }
                    Ok(()) => send(progress("done", None)),
                    Err(error) => send(progress("failed", Some(error))),
                };
            }
            Err(error) => {
                send(progress("failed", Some(error)));
            }
        }
    }
}

/// None if nobody is listening any more.
async fn follow(
    host: &HostAlias,
    launched: Launched,
    limit: Option<Duration>,
    send: &(impl Fn(ServiceLogEvent) -> bool + Sync),
) -> Option<AppResult<()>> {
    let log = Arc::new(CommandLog::default());
    // Kept apart from the journal: it starts with the server's login banner.
    let stderr = Arc::new(CommandLog::with_limits(200, 64 * 1024));
    let connected = AtomicBool::new(false);
    let announce = || {
        // Reading recent lines ends in "done" instead.
        limit.is_some()
            || connected.swap(true, Ordering::Relaxed)
            || send(ServiceLogEvent::Progress(LogProgress { state: "live", error: None }))
    };
    let forward = log.clone().stream(|event| {
        let from_journal = matches!(&event, LogEvent::Lines { lines, .. } if lines.iter().any(|l| l.stream == LogStream::Stdout));
        (!from_journal || announce()) && send(ServiceLogEvent::Log(event))
    });
    let hinted = Notify::new();
    let watch_stderr = stderr.clone().stream(|event| {
        if matches!(&event, LogEvent::Lines { lines, .. } if lines.iter().any(|l| l.text.contains(HIDDEN_ENTRIES))) {
            log.system("Your user on the server may not see all entries. An administrator can add it to the group \"systemd-journal\".");
            hinted.notify_one();
        }
        true
    });
    // An empty journal prints nothing that would show that the connection works.
    let connected_for_sure = async {
        tokio::select! {
            () = sleep(CONNECTED_AFTER) => {}
            // journalctl is running, but it may be about to give up.
            () = async { hinted.notified().await; sleep(HINT_GRACE).await } => {}
        }
    };
    let read = async {
        let work = read_journal(launched, &log, &stderr);
        let code = match limit {
            Some(limit) => timeout(limit, work).await.ok(),
            None => {
                let mut work = pin!(work);
                tokio::select! {
                    code = &mut work => Some(code),
                    () = connected_for_sure => {
                        announce();
                        Some(work.await)
                    }
                }
            }
        };
        stderr.close();
        code
    };
    let run = async {
        let (code, ()) = tokio::join!(read, watch_stderr);
        log.close();
        code
    };
    let (mut forward, mut run) = (pin!(forward), pin!(run));
    let code = tokio::select! {
        biased;
        () = &mut forward => return None,
        code = &mut run => code,
    };
    // Whatever was read last must be shown before the end is announced.
    forward.await;
    let Some(code) = code else {
        return Some(Err(AppError::new(
            ErrorCode::Unreachable,
            format!("\"{}\" did not send the journal in time.", host.as_str()),
        )));
    };
    let complaints: Vec<String> = stderr.lines().into_iter().map(|line| line.text).collect();
    let connected = log.lines().iter().any(|line| line.stream == LogStream::Stdout);
    Some(journal_result(host, code, &complaints.join("\n"), connected))
}

async fn read_journal(launched: Launched, log: &Arc<CommandLog>, errors: &Arc<CommandLog>) -> Option<i32> {
    let Launched { mut child, tree } = launched;
    drop(child.stdin.take());
    let (stdout, stderr) = (child.stdout.take()?, child.stderr.take()?);
    let (code, (), ()) = tokio::join!(
        async {
            let status = child.wait().await;
            let _ = tree.kill();
            status.ok().and_then(platform::exit_code)
        },
        capture(stdout, LogStream::Stdout, log.clone()),
        capture(stderr, LogStream::Stderr, errors.clone()),
    );
    code
}

/// `connected` if part of the journal had already arrived.
fn journal_result(host: &HostAlias, code: Option<i32>, stderr: &str, connected: bool) -> AppResult<()> {
    match code {
        Some(0) => Ok(()),
        Some(SSH_FAILED) if connected => {
            let message = format!("The connection to \"{}\" was lost.", host.as_str());
            Err(AppError::new(ErrorCode::Unreachable, message).with_detail(stderr))
        }
        Some(SSH_FAILED) => Err(problem::explain(host.as_str(), stderr).error),
        Some(NOT_FOUND) => Err(no_systemd(host, stderr)),
        _ if stderr.contains("insufficient permissions") || stderr.contains(HIDDEN_ENTRIES) => {
            Err(AppError::new(
                ErrorCode::Remote,
                format!(
                    "Your user on \"{}\" may not read the journal. An administrator of the server can add it to the group \"systemd-journal\".",
                    host.as_str()
                ),
            )
            .with_detail(stderr))
        }
        _ => Err(AppError::new(ErrorCode::Remote, "The server could not read the journal.").with_detail(stderr)),
    }
}

impl<R: Remote> Servers<R> {
    fn with(remote: R) -> Self {
        Self { remote, restarting: Mutex::default() }
    }

    pub async fn status(&self, host: &HostAlias, units: &[UnitName]) -> AppResult<Vec<ServiceStatus>> {
        // Without a unit, systemctl would describe the server itself.
        if units.is_empty() {
            return Ok(Vec::new());
        }
        let output = match self.remote.run(host, &RemoteCommand::Status(units), STATUS_LIMIT).await {
            Ok(output) => output,
            Err(RunError::Launch(error)) => return Err(error),
            Err(RunError::TimedOut) => {
                return Err(AppError::new(ErrorCode::Unreachable, format!("\"{}\" did not answer in time.", host.as_str())))
            }
        };
        match output.code {
            Some(0) => parse_status(&output.stdout, units).ok_or_else(|| {
                AppError::new(ErrorCode::Remote, "The server's answer could not be understood.").with_detail(&output.stdout)
            }),
            Some(SSH_FAILED) => Err(problem::explain(host.as_str(), &output.stderr).error),
            Some(NOT_FOUND) => Err(no_systemd(host, &output.stderr)),
            _ => Err(AppError::new(ErrorCode::Remote, "The server could not report the status.").with_detail(&output.stderr)),
        }
    }

    pub async fn restart(&self, host: &HostAlias, unit: &UnitName) -> AppResult<()> {
        let _running = self.begin_restart(host, unit)?;
        let output = self.run_restart(host, unit, &RemoteCommand::Restart(unit)).await?;
        if output.code == Some(0) {
            return Ok(());
        }
        if !needs_privileges(&output.stderr) {
            return Err(restart_failed(host, unit, &output));
        }
        let output = self.run_restart(host, unit, &RemoteCommand::SudoRestart(unit)).await?;
        if output.code == Some(0) {
            return Ok(());
        }
        if !sudo_refused(&output) {
            return Err(restart_failed(host, unit, &output));
        }
        let user = self.remote.user(host).await;
        let mut error = AppError::new(
            ErrorCode::SudoRefused,
            format!(
                "Your user on \"{}\" may not restart {unit}, and sudo does not allow it without a password. The rule below allows exactly this command. Check the path in it with \"command -v systemctl\" on the server.",
                host.as_str()
            ),
        )
        .with_detail(&output.stderr);
        error.example = Some(sudoers_rule(user.as_deref(), unit));
        Err(error)
    }

    /// Runs one restart command. An error means that it failed before or outside
    /// systemctl, or that nobody knows whether it ran.
    async fn run_restart(&self, host: &HostAlias, unit: &UnitName, command: &RemoteCommand<'_>) -> AppResult<Output> {
        let unconfirmed = |why: &str, detail: &str| {
            AppError::new(
                ErrorCode::Unconfirmed,
                format!("{why} It is not known whether {unit} on \"{}\" was restarted.", host.as_str()),
            )
            .with_detail(detail)
        };
        match self.remote.run(host, command, RESTART_LIMIT).await {
            Ok(output) if output.code == Some(SSH_FAILED) => {
                let problem = problem::explain(host.as_str(), &output.stderr);
                Err(if problem.maybe_ran { unconfirmed("The connection was lost.", &output.stderr) } else { problem.error })
            }
            Ok(output) if was_killed(&output) => Err(unconfirmed("ssh was ended from outside.", &output.stderr)),
            Ok(output) => Ok(output),
            Err(RunError::Launch(error)) => Err(error),
            Err(RunError::TimedOut) => Err(unconfirmed("The server did not finish in time.", "")),
        }
    }

    fn begin_restart(&self, host: &HostAlias, unit: &UnitName) -> AppResult<impl Drop + use<'_, R>> {
        struct Running<'a> {
            set: &'a Mutex<HashSet<(HostAlias, UnitName)>>,
            key: (HostAlias, UnitName),
        }
        impl Drop for Running<'_> {
            fn drop(&mut self) {
                self.set.lock().unwrap_or_else(PoisonError::into_inner).remove(&self.key);
            }
        }
        let key = (host.clone(), unit.clone());
        if !self.restarting.lock().unwrap_or_else(PoisonError::into_inner).insert(key.clone()) {
            return Err(AppError::new(ErrorCode::AlreadyRunning, format!("{unit} is already being restarted.")));
        }
        Ok(Running { set: &self.restarting, key })
    }
}

fn no_systemd(host: &HostAlias, stderr: &str) -> AppError {
    AppError::new(
        ErrorCode::Remote,
        format!("\"{}\" does not seem to use systemd, so its services cannot be managed from here.", host.as_str()),
    )
    .with_detail(stderr)
}

fn restart_failed(host: &HostAlias, unit: &UnitName, output: &Output) -> AppError {
    if output.code == Some(NOT_FOUND) {
        return no_systemd(host, &output.stderr);
    }
    AppError::new(ErrorCode::Remote, format!("\"{}\" could not restart {unit}. Its log may say why.", host.as_str()))
        .with_detail(&output.stderr)
}

/// Task Manager gives a process it ends the exit code 1, and a crash gives a
/// negative one. systemctl never fails without a word.
fn was_killed(output: &Output) -> bool {
    match output.code {
        None => true,
        Some(0) => false,
        Some(code) => code < 0 || (output.stdout.trim().is_empty() && output.stderr.trim().is_empty()),
    }
}

/// Whether systemctl got as far as trying, whatever came of it.
fn job_ran(stderr: &str) -> bool {
    stderr.lines().any(|line| line.starts_with("Job for ") || line.starts_with("A dependency job for "))
}

/// Whether systemctl refused before it did anything. Only its own message
/// counts: stderr also has the server's login banner and warnings from ssh, and
/// a wrong guess would restart the service a second time.
fn needs_privileges(stderr: &str) -> bool {
    !job_ran(stderr)
        && stderr.lines().filter(|line| line.starts_with("Failed to restart ")).any(|line| {
            let line = line.to_ascii_lowercase();
            ["authentication required", "authentication is required", "access denied", "permission denied", "not permitted"]
                .iter()
                .any(|reason| line.contains(reason))
        })
}

/// Whether sudo said no, rather than systemctl after sudo said yes.
fn sudo_refused(output: &Output) -> bool {
    if job_ran(&output.stderr) || output.stderr.lines().any(|line| line.starts_with("Failed to restart ")) {
        return false;
    }
    output.stderr.lines().any(|line| {
        // Only a warning; sudo carries on after it.
        (line.starts_with("sudo") && !line.contains("unable to resolve host"))
            || line.contains("is not allowed to")
            || line.contains("is not in the sudoers file")
            || line.contains("may not run sudo")
            || line.contains("sudo: not found")
    }) || (output.code == Some(NOT_FOUND) && output.stderr.contains("sudo"))
}

/// Reads the blocks of `systemctl show`. None if there is not even one.
fn parse_status(stdout: &str, units: &[UnitName]) -> Option<Vec<ServiceStatus>> {
    let mut blocks: Vec<HashMap<&str, &str>> = vec![HashMap::new()];
    for line in stdout.lines() {
        // A login script may print something of its own; that has no such keys.
        match line.split_once('=') {
            Some((key, value)) => {
                blocks.last_mut()?.insert(key, value.trim());
            }
            None if line.trim().is_empty() => blocks.push(HashMap::new()),
            None => {}
        }
    }
    blocks.retain(|block| block.contains_key("Id") && block.contains_key("ActiveState"));
    if blocks.is_empty() {
        return None;
    }
    let find = |unit: &UnitName| {
        blocks.iter().find(|block| block["Id"] == unit.as_str()).or_else(|| {
            // "mysql.service" can be another name for "mariadb.service".
            blocks.iter().find(|block| {
                block.get("Names").is_some_and(|names| names.split_whitespace().any(|name| name == unit.as_str()))
            })
        })
    };
    Some(units.iter().map(|unit| status_of(unit, find(unit))).collect())
}

fn status_of(unit: &UnitName, block: Option<&HashMap<&str, &str>>) -> ServiceStatus {
    let text = |key: &str| {
        let value = block.and_then(|block| block.get(key)).copied().unwrap_or_default();
        value.chars().filter(|c| !c.is_control()).take(MAX_TEXT).collect::<String>()
    };
    let filled = |key: &str| Some(text(key)).filter(|value| !value.is_empty() && value != "n/a");
    let state = match (text("ActiveState").as_str(), text("LoadState").as_str()) {
        // Before the load state: a service keeps running when its file is deleted.
        ("active", _) => ServiceState::Active,
        ("activating", _) => ServiceState::Activating,
        ("deactivating", _) => ServiceState::Deactivating,
        ("reloading", _) => ServiceState::Reloading,
        (_, "not-found") => ServiceState::NotFound,
        (_, "masked") => ServiceState::Masked,
        ("failed", _) => ServiceState::Failed,
        ("inactive", "loaded") => ServiceState::Inactive,
        _ => ServiceState::Unknown,
    };
    ServiceStatus {
        unit: unit.as_str().to_owned(),
        state,
        sub_state: text("SubState"),
        description: text("Description"),
        // systemd also remembers it for a service that has stopped since.
        since: filled("ActiveEnterTimestamp").filter(|_| matches!(state, ServiceState::Active | ServiceState::Reloading)),
        main_pid: text("MainPID").parse().ok().filter(|&pid| pid != 0),
        restarts: text("NRestarts").parse().ok(),
        result: filled("Result").filter(|result| result != "success"),
    }
}

#[cfg(test)]
mod tests;

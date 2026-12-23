//! Starts real processes and checks that nothing survives. Every process used
//! here is this test executable, re-run with FIXTURE set to one of the modes in
//! `fixture`. Processes are watched through handles opened while they were
//! alive, so a reused PID cannot confuse a test.
#![cfg(windows)]

use std::collections::VecDeque;
use std::io::Write;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use app_lib::model::{CommandState, CommandStatus, LogStream};
use app_lib::platform::{self, EndError, Invocation, LaunchSpec, ProcessIdentity, ProcessInfo, Protection};
use app_lib::process::{ProcessManager, Timing};
use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
use windows_sys::Win32::System::Console::{SetConsoleCtrlHandler, CTRL_C_EVENT};
use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

const FIXTURE_ARGS: [&str; 4] = ["fixture", "--exact", "--ignored", "--nocapture"];
const ID: &str = "cmd";

// ---------------------------------------------------------------- fixture

#[test]
#[ignore = "run by the other tests as a child process"]
fn fixture() {
    let mode = std::env::var("FIXTURE").unwrap_or_default();
    let (mode, arg) = mode.split_once(':').unwrap_or((&mode, ""));
    match mode {
        "" => {}
        "sleep" => {
            announce();
            sleep_forever();
        }
        // A process that starts a process that starts a process.
        "tree" => {
            announce();
            let depth: u32 = arg.parse().unwrap();
            if depth > 0 {
                spawn_self(&format!("tree:{}", depth - 1));
            }
            sleep_forever();
        }
        "orphan" => {
            spawn_self("sleep");
            std::thread::sleep(Duration::from_millis(700));
            std::process::exit(0);
        }
        "listen" => {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            println!("port={}", listener.local_addr().unwrap().port());
            announce();
            sleep_forever();
        }
        // Leaves a server behind whose parent is gone, like one started from a
        // terminal that was closed. Nothing links it to the test process.
        "detached-listen" => {
            spawn_self("listen");
            std::process::exit(0);
        }
        "exit" => {
            println!("to stdout");
            eprintln!("to stderr");
            std::process::exit(arg.parse().unwrap());
        }
        "polite" => {
            unsafe { SetConsoleCtrlHandler(Some(clean_up_on_ctrl_c), 1) };
            announce();
            sleep_forever();
        }
        "stubborn" => {
            unsafe { SetConsoleCtrlHandler(None, 1) };
            announce();
            sleep_forever();
        }
        "flood" => {
            let out = std::io::stdout();
            let mut out = std::io::BufWriter::new(out.lock());
            for i in 0..arg.parse::<u32>().unwrap() {
                writeln!(out, "flood {i}").unwrap();
            }
            out.flush().unwrap();
            std::process::exit(0);
        }
        "stdin" => {
            let mut line = String::new();
            let read = std::io::stdin().read_line(&mut line).unwrap();
            println!("stdin closed after {read} bytes");
            std::process::exit(0);
        }
        "env" => {
            println!("env={}", std::env::var("MY_VAR").unwrap_or_default());
            println!("cwd={}", std::env::current_dir().unwrap().display());
            std::process::exit(0);
        }
        // Stands in for the app: starts a tree, then gets killed by the test.
        "host" => tokio::runtime::Runtime::new().unwrap().block_on(async {
            let app = App::new();
            app.start("tree:2").await;
            for pid in app.announced(3).await {
                println!("pid={pid}");
            }
            std::future::pending::<()>().await;
        }),
        other => panic!("unknown fixture {other}"),
    }
}

fn announce() {
    println!("pid={}", std::process::id());
}

fn sleep_forever() {
    // Not really forever, so that a failing test cannot leave anything behind.
    std::thread::sleep(Duration::from_secs(60));
}

#[expect(clippy::zombie_processes, reason = "outliving the parent is what is being tested")]
fn spawn_self(mode: &str) {
    Command::new(std::env::current_exe().unwrap())
        .args(FIXTURE_ARGS)
        .env("FIXTURE", mode)
        .spawn()
        .unwrap();
}

unsafe extern "system" fn clean_up_on_ctrl_c(event: u32) -> i32 {
    if event == CTRL_C_EVENT {
        println!("cleaned up");
        std::process::exit(0);
    }
    0
}

// ---------------------------------------------------------------- helpers

struct App {
    manager: Arc<ProcessManager>,
    history: Arc<Mutex<Vec<CommandStatus>>>,
}

impl App {
    fn new() -> Self {
        let history = Arc::new(Mutex::new(Vec::new()));
        let sink = history.clone();
        let timing = Timing {
            settle: Duration::from_millis(200),
            stop_grace: Duration::from_secs(3),
            ..Timing::default()
        };
        let platform = platform::current(PathBuf::from(env!("CARGO_BIN_EXE_app")));
        let manager = ProcessManager::new(
            platform,
            timing,
            Box::new(move |status| sink.lock().unwrap().push(status.clone())),
        );
        Self { manager, history }
    }

    async fn start(&self, mode: &str) {
        self.manager.start(ID, fixture_spec(mode)).await.unwrap();
    }

    fn status(&self) -> CommandStatus {
        self.manager.statuses().into_iter().find(|s| s.command_id == ID).unwrap()
    }

    async fn until(&self, state: CommandState) -> CommandStatus {
        eventually(&format!("state {state:?}"), || Some(self.status()).filter(|s| s.state == state)).await
    }

    fn output(&self, stream: LogStream) -> Vec<String> {
        self.manager.log(ID).lines().into_iter().filter(|l| l.stream == stream).map(|l| l.text).collect()
    }

    /// Waits until `count` fixture processes have printed their PID.
    async fn announced(&self, count: usize) -> Vec<u32> {
        eventually(&format!("{count} processes"), || {
            let pids = pids_in(&self.output(LogStream::Stdout));
            (pids.len() == count).then_some(pids)
        })
        .await
    }

    /// Every state the UI was told about, without repeats.
    fn states(&self) -> Vec<CommandState> {
        let mut states: Vec<_> = self.history.lock().unwrap().iter().map(|s| s.state).collect();
        states.dedup();
        states
    }
}

fn fixture_spec(mode: &str) -> LaunchSpec {
    LaunchSpec {
        invocation: Invocation::Direct {
            program: std::env::current_exe().unwrap().to_str().unwrap().into(),
            args: FIXTURE_ARGS.map(String::from).into(),
        },
        cwd: std::env::temp_dir(),
        env: vec![("FIXTURE".into(), mode.into())],
    }
}

fn pids_in(lines: &[String]) -> Vec<u32> {
    // The test harness may print on the same line, so look anywhere in it.
    lines.iter().filter_map(|l| l.split("pid=").nth(1)?.trim().parse().ok()).collect()
}

async fn eventually<T>(what: &str, mut check: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Some(value) = check() {
            return value;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A process that was alive when this was created.
struct Watched(OwnedHandle);

impl Watched {
    fn all(pids: Vec<u32>) -> Vec<Self> {
        let watched: Vec<_> = pids
            .into_iter()
            .map(|pid| unsafe {
                let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
                assert!(!handle.is_null(), "process {pid} is not running");
                Self(OwnedHandle::from_raw_handle(handle))
            })
            .collect();
        assert!(watched.iter().all(|p| !p.ended_within(0)));
        watched
    }

    fn ended_within(&self, ms: u32) -> bool {
        unsafe { WaitForSingleObject(self.0.as_raw_handle(), ms) == WAIT_OBJECT_0 }
    }
}

// ---------------------------------------------------------------- tests

#[tokio::test(flavor = "multi_thread")]
async fn starts_and_stops() {
    let app = App::new();
    app.start("sleep").await;
    let running = app.until(CommandState::Running).await;
    assert!(running.pid.is_some() && running.started_at.is_some());
    let processes = Watched::all(app.announced(1).await);

    app.manager.stop(ID).await;

    assert!(processes[0].ended_within(0), "stop resolves only after the process has ended");
    let stopped = app.status();
    assert_eq!(stopped.state, CommandState::Stopped);
    assert!(stopped.pid.is_none() && stopped.ended_at.is_some());
    use CommandState::*;
    assert_eq!(app.states(), [Starting, Running, Stopping, Stopped]);
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_ends_the_whole_process_tree() {
    let app = App::new();
    app.start("tree:3").await;
    let processes = Watched::all(app.announced(4).await);
    app.manager.stop(ID).await;
    assert!(processes.iter().all(|p| p.ended_within(0)));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_graceful_stop_lets_the_process_clean_up() {
    let app = App::new();
    app.start("polite").await;
    app.announced(1).await;
    let begun = Instant::now();
    app.manager.stop(ID).await;
    assert!(app.output(LogStream::Stdout).contains(&"cleaned up".into()));
    assert_eq!(app.status().exit_code, Some(0));
    assert!(begun.elapsed() < Duration::from_secs(3), "must not wait for the timeout");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_process_that_ignores_the_request_is_ended_by_force() {
    let app = App::new();
    app.start("stubborn").await;
    let processes = Watched::all(app.announced(1).await);
    app.manager.stop(ID).await;
    assert!(processes[0].ended_within(0));
    let status = app.status();
    assert_eq!((status.state, status.exit_code), (CommandState::Stopped, None));
    assert!(app.output(LogStream::System).iter().any(|l| l.contains("by force")));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_non_zero_exit_is_a_crash() {
    let app = App::new();
    app.start("exit:3").await;
    let status = app.until(CommandState::Crashed).await;
    assert_eq!(status.exit_code, Some(3));
    assert!(app.output(LogStream::Stdout).contains(&"to stdout".into()));
    assert!(app.output(LogStream::Stderr).contains(&"to stderr".into()));
}

#[tokio::test(flavor = "multi_thread")]
async fn exit_code_zero_is_not_a_crash() {
    let app = App::new();
    app.start("exit:0").await;
    assert_eq!(app.until(CommandState::Stopped).await.exit_code, Some(0));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_missing_program_is_reported_as_a_crash_with_a_reason() {
    let app = App::new();
    let mut spec = fixture_spec("");
    spec.invocation = Invocation::Direct { program: "no-such-program-here".into(), args: vec![] };
    app.manager.start(ID, spec).await.unwrap();
    let status = app.status();
    assert_eq!(status.state, CommandState::Crashed);
    assert!(status.message.unwrap().contains("no-such-program-here"));
}

#[tokio::test(flavor = "multi_thread")]
async fn children_left_behind_by_an_exited_command_are_ended() {
    let app = App::new();
    app.start("orphan").await;
    let processes = Watched::all(app.announced(1).await);
    app.until(CommandState::Stopped).await;
    assert!(processes[0].ended_within(0));
}

#[tokio::test(flavor = "multi_thread")]
async fn cannot_be_started_twice() {
    let app = App::new();
    let (first, second) =
        tokio::join!(app.manager.start(ID, fixture_spec("sleep")), app.manager.start(ID, fixture_spec("sleep")));
    assert!(first.is_ok() != second.is_ok(), "exactly one of two simultaneous starts wins");
    assert!(app.manager.start(ID, fixture_spec("sleep")).await.is_err());
    app.until(CommandState::Running).await;
    assert_eq!(app.announced(1).await.len(), 1);
    app.manager.stop(ID).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn restart_replaces_the_process() {
    let app = App::new();
    app.start("sleep").await;
    let old = app.announced(1).await;
    let processes = Watched::all(old.clone());
    app.manager.restart(ID, fixture_spec("sleep")).await.unwrap();
    assert!(processes[0].ended_within(0));
    let both = app.announced(2).await;
    assert_ne!(both[1], old[0]);
    app.manager.stop(ID).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_something_that_is_not_running_does_nothing() {
    let app = App::new();
    app.manager.stop(ID).await;
    assert_eq!(app.status().state, CommandState::Stopped);
    assert!(app.states().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn shutting_down_stops_everything_and_refuses_new_starts() {
    let app = App::new();
    app.start("tree:1").await;
    let processes = Watched::all(app.announced(2).await);
    app.manager.shut_down().await;
    assert!(processes.iter().all(|p| p.ended_within(0)));
    assert!(app.manager.start(ID, fixture_spec("sleep")).await.is_err());
}

/// Kills a stand-in for the app without any warning, as a crash would.
#[tokio::test(flavor = "multi_thread")]
async fn nothing_survives_if_the_app_itself_dies() {
    use std::io::{BufRead, BufReader};
    let mut host = Command::new(std::env::current_exe().unwrap())
        .args(FIXTURE_ARGS)
        .env("FIXTURE", "host")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut pids = Vec::new();
    for line in BufReader::new(host.stdout.take().unwrap()).lines() {
        pids.extend(pids_in(&[line.unwrap()]));
        if pids.len() == 3 {
            break;
        }
    }
    let processes = Watched::all(pids);
    host.kill().unwrap();
    host.wait().unwrap();
    assert!(processes.iter().all(|p| p.ended_within(5_000)));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_log_stays_within_its_limit() {
    let app = App::new();
    app.start("flood:30000").await;
    app.until(CommandState::Stopped).await;
    let lines: VecDeque<_> = app.manager.log(ID).lines().into();
    assert_eq!(lines.len(), app_lib::process::logs::MAX_LINES);
    assert!(lines.iter().any(|l| l.text == "flood 29999"), "the newest output is kept");
    assert!(!lines.iter().any(|l| l.text == "flood 0"));
}

#[tokio::test(flavor = "multi_thread")]
async fn stdin_stays_open_until_the_command_is_stopped() {
    let app = App::new();
    app.start("stdin").await;
    app.until(CommandState::Running).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert_eq!(app.status().state, CommandState::Running);
    app.manager.stop(ID).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn passes_the_environment_and_working_folder() {
    let dir = tempfile::tempdir().unwrap();
    let app = App::new();
    let mut spec = fixture_spec("env");
    spec.cwd = dir.path().to_owned();
    spec.env.push(("MY_VAR".into(), "a b & c".into()));
    app.manager.start(ID, spec).await.unwrap();
    app.until(CommandState::Stopped).await;
    let output = app.output(LogStream::Stdout);
    assert!(output.contains(&"env=a b & c".into()));
    assert!(output.contains(&format!("cwd={}", dir.path().display())));
}

// ---------------------------------------------------------------- .cmd files

/// Writes a launcher like npm.cmd into a folder with a space in its name.
fn cmd_launcher(root: &Path, body: &str) -> LaunchSpec {
    let bin = root.join("my tools");
    std::fs::create_dir(&bin).unwrap();
    std::fs::write(bin.join("launch.cmd"), format!("@echo off\r\n{body}\r\n")).unwrap();
    // The extensionless Unix script that npm installs next to npm.cmd.
    std::fs::write(bin.join("launch"), "#!/bin/sh\n").unwrap();
    LaunchSpec {
        invocation: Invocation::Direct { program: "launch".into(), args: vec![] },
        cwd: root.to_owned(),
        env: vec![("PATH".into(), bin.to_str().unwrap().into())],
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cmd_launcher_runs_and_stops_without_asking_to_terminate_the_batch_job() {
    let dir = tempfile::tempdir().unwrap();
    let app = App::new();
    let mut spec = cmd_launcher(dir.path(), &format!("\"%TEST_EXE%\" {}", FIXTURE_ARGS.join(" ")));
    spec.env.push(("TEST_EXE".into(), std::env::current_exe().unwrap().to_str().unwrap().into()));
    spec.env.push(("FIXTURE".into(), "tree:1".into()));
    app.manager.start(ID, spec).await.unwrap();
    let processes = Watched::all(app.announced(2).await);
    let begun = Instant::now();
    app.manager.stop(ID).await;
    assert!(processes.iter().all(|p| p.ended_within(0)));
    assert!(begun.elapsed() < Duration::from_secs(3), "must not wait for the timeout");
    assert!(!app.output(LogStream::System).iter().any(|l| l.contains("by force")));
}

#[tokio::test(flavor = "multi_thread")]
async fn arguments_cannot_break_out_into_a_batch_file_command() {
    let dir = tempfile::tempdir().unwrap();
    let app = App::new();
    let mut spec = cmd_launcher(dir.path(), "echo got [%1]");
    let Invocation::Direct { args, .. } = &mut spec.invocation else { unreachable!() };
    args.push("x\" & echo INJECTED & \"".into());
    app.manager.start(ID, spec).await.unwrap();
    eventually("the end", || (!app.manager.is_active(ID)).then_some(())).await;
    let output = app.output(LogStream::Stdout);
    assert!(output.iter().any(|line| line.starts_with("got [")), "the launcher ran: {output:?}");
    assert!(!output.iter().any(|line| line.trim() == "INJECTED"), "{output:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn shell_mode_supports_shell_syntax_and_ends_the_tree() {
    let app = App::new();
    let mut spec = fixture_spec("sleep");
    let exe = std::env::current_exe().unwrap();
    spec.invocation = Invocation::Shell(format!(
        "echo \"first\" && \"{}\" {} || echo never",
        exe.display(),
        FIXTURE_ARGS.join(" ")
    ));
    app.manager.start(ID, spec).await.unwrap();
    let processes = Watched::all(app.announced(1).await);
    assert!(app.output(LogStream::Stdout)[0].contains("\"first\""));
    app.manager.stop(ID).await;
    assert!(processes[0].ended_within(0));
}

// ---------------------------------------------------------------- ports

/// A process that listens on a free port, started outside the app.
struct Server {
    child: std::process::Child,
    /// Kept open: the server would crash if it printed to a closed pipe.
    _output: std::io::Lines<std::io::BufReader<std::process::ChildStdout>>,
}

impl Server {
    fn start() -> Self {
        use std::io::{BufRead, BufReader};
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(FIXTURE_ARGS)
            .env("FIXTURE", "listen")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        assert!(lines.any(|line| line.unwrap().contains("port=")), "it never listened");
        Self { child, _output: lines }
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }

    fn info(&self) -> ProcessInfo {
        platform::system_processes().describe(&[self.pid()]).unwrap().remove(&self.pid()).unwrap()
    }

    fn is_running(&mut self) -> bool {
        self.child.try_wait().unwrap().is_none()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn listens(port: u16, pid: u32) -> bool {
    platform::system_processes()
        .listeners()
        .unwrap()
        .iter()
        .any(|l| l.port == port && l.pid == pid && l.address.is_loopback())
}

#[test]
fn finds_the_process_behind_a_port_and_ends_exactly_that_one() {
    use std::io::{BufRead, BufReader};
    let mut other = Server::start();
    let mut launcher = Command::new(std::env::current_exe().unwrap())
        .args(FIXTURE_ARGS)
        .env("FIXTURE", "detached-listen")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let (mut port, mut pid) = (0, 0);
    for line in BufReader::new(launcher.stdout.take().unwrap()).lines().map(Result::unwrap) {
        if let Some(found) = line.split("port=").nth(1) {
            port = found.trim().parse().unwrap();
        }
        if let Some(&found) = pids_in(&[line]).first() {
            pid = found;
            break;
        }
    }
    launcher.wait().unwrap();
    let process = Watched::all(vec![pid]);

    assert!(listens(port, pid));
    let info = platform::system_processes().describe(&[pid]).unwrap().remove(&pid).unwrap();
    let own_exe = std::env::current_exe().unwrap();
    assert_eq!(info.name, own_exe.file_name().unwrap().to_str().unwrap());
    assert!(info.path.is_some() && info.protection.is_none());

    platform::system_processes().end(pid, info.identity.unwrap()).unwrap();
    assert!(process[0].ended_within(0));
    assert!(!listens(port, pid));
    assert!(other.is_running());
}

/// Such as the WebView. A child of this test process stands in for it.
#[test]
fn processes_of_this_app_are_protected() {
    let mut server = Server::start();
    let identity = server.info().identity.unwrap();
    let result = platform::system_processes().end(server.pid(), identity);
    assert!(matches!(result, Err(EndError::Protected(Protection::ThisApp))), "{result:?}");
    assert!(server.is_running());
}

/// What happens when a PID was reused between listing and confirming.
#[test]
fn a_different_process_with_the_same_pid_is_left_alone() {
    let mut server = Server::start();
    let ProcessIdentity(real) = server.info().identity.unwrap();
    for wrong in [real - 1, real + 1, 0] {
        let result = platform::system_processes().end(server.pid(), ProcessIdentity(wrong));
        assert!(matches!(result, Err(EndError::Changed)), "{result:?}");
    }
    assert!(server.is_running());
}

#[test]
fn a_process_that_already_ended_is_reported_as_gone() {
    let mut server = Server::start();
    let identity = server.info().identity.unwrap();
    server.child.kill().unwrap();
    server.child.wait().unwrap();
    // The handle in `server` keeps the PID from being reused.
    let result = platform::system_processes().end(server.pid(), identity);
    assert!(matches!(result, Err(EndError::Gone)), "{result:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn knows_which_command_a_listening_process_belongs_to() {
    let app = App::new();
    app.start("listen").await;
    let pid = app.announced(1).await[0];
    assert_eq!(app.manager.owners().get(&pid).map(String::as_str), Some(ID));
    app.manager.stop(ID).await;
    assert!(app.manager.owners().is_empty());
}

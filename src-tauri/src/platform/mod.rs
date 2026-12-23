//! Everything that differs between operating systems, behind three small traits.
//!
//! To add Linux: write `linux.rs` (a process group per command, SIGTERM then
//! SIGKILL to the group; /proc for ports and processes) and select it as `imp`.

use std::collections::HashMap;
use std::io;
use std::net::IpAddr;
use std::path::PathBuf;
use std::process::ExitStatus;
use std::sync::Arc;

use tokio::process::Child;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as imp;

#[cfg(not(windows))]
mod unsupported;
#[cfg(not(windows))]
use unsupported as imp;

/// First argument that turns this executable into a short-lived helper.
pub(crate) const STOP_HELPER_ARG: &str = "--internal-request-stop";

pub enum Invocation {
    /// A program and its arguments, passed on exactly. No shell is involved.
    Direct { program: String, args: Vec<String> },
    /// A line for the system shell.
    Shell(String),
}

pub struct LaunchSpec {
    pub invocation: Invocation,
    pub cwd: PathBuf,
    pub env: Vec<(String, String)>,
}

pub struct Launched {
    /// The process that was started. Its stdin, stdout and stderr are pipes.
    pub child: Child,
    pub tree: Arc<dyn ProcessTree>,
}

pub trait Platform: Send + Sync {
    /// Starts a command so that every process it ever creates belongs to the
    /// returned tree. The error is shown to the user.
    fn launch(&self, spec: &LaunchSpec) -> Result<Launched, String>;
}

/// A started process and all its descendants. Dropping it, or this app dying in
/// any way, ends whatever is still running.
pub trait ProcessTree: Send + Sync {
    /// Asks the processes to stop, like Ctrl+C in a terminal. May block briefly.
    fn request_stop(&self) -> io::Result<()>;
    /// Ends all processes immediately.
    fn kill(&self) -> io::Result<()>;
    /// How many processes are still running.
    fn alive(&self) -> io::Result<u32>;
    /// The PIDs of the running processes.
    fn pids(&self) -> io::Result<Vec<u32>>;
}

/// A socket that accepts TCP connections.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Listener {
    pub address: IpAddr,
    pub port: u16,
    pub pid: u32,
}

/// Tells a process apart from a later one that was given the same PID.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ProcessIdentity(pub u64);

/// Why a process may not be ended from here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Protection {
    System,
    ThisApp,
    /// It belongs to the system or another user, and cannot even be inspected.
    NoAccess,
}

#[derive(Debug, Clone)]
pub struct ProcessInfo {
    pub name: String,
    pub path: Option<PathBuf>,
    pub identity: Option<ProcessIdentity>,
    pub protection: Option<Protection>,
}

#[derive(Debug)]
pub enum EndError {
    /// It has already ended.
    Gone,
    /// The PID belongs to a different process now.
    Changed,
    Protected(Protection),
    Denied,
    Failed(io::Error),
}

/// Processes on this computer that this app did not necessarily start.
pub trait SystemProcesses: Send + Sync {
    fn listeners(&self) -> io::Result<Vec<Listener>>;
    /// Processes that have ended in the meantime are left out.
    fn describe(&self, pids: &[u32]) -> io::Result<HashMap<u32, ProcessInfo>>;
    /// Ends one process immediately, if it is still the one with this identity
    /// and is not protected.
    fn end(&self, pid: u32, identity: ProcessIdentity) -> Result<(), EndError>;
}

pub fn system_processes() -> Arc<dyn SystemProcesses> {
    Arc::new(imp::NativeProcesses)
}

/// The OpenSSH client that comes with the system, or else one on the PATH.
pub fn ssh_program() -> Option<PathBuf> {
    imp::ssh_program()
}

/// The SSH config file for all users of this computer, if there is a place for it.
pub fn system_ssh_config() -> Option<PathBuf> {
    imp::system_ssh_config()
}

/// How far this computer's network reaches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Connectivity {
    Unknown,
    None,
    LocalOnly,
    Internet,
}

pub fn connectivity() -> Connectivity {
    imp::connectivity()
}

pub struct Notification {
    /// The identifier from tauri.conf.json.
    pub app_id: String,
    pub app_name: String,
    pub title: String,
    pub body: String,
}

/// Shows a desktop notification. Blocks briefly. `on_click` runs on any thread.
pub fn notify(notification: &Notification, on_click: Box<dyn Fn() + Send>) -> Result<(), String> {
    imp::notify(notification, on_click)
}

/// The exit code a program chose. None if it was ended from outside instead.
pub fn exit_code(status: ExitStatus) -> Option<i32> {
    imp::exit_code(status)
}

/// `helper_exe` is this app's own executable. See `run_helper`.
pub fn current(helper_exe: PathBuf) -> Arc<dyn Platform> {
    Arc::new(imp::Native::new(helper_exe))
}

/// If this process was started as a helper, does that job and returns its exit
/// code. Must be called before anything else in `main`.
pub fn run_helper() -> Option<i32> {
    let mut args = std::env::args().skip(1);
    (args.next()? == STOP_HELPER_ARG).then(|| imp::request_stop_helper(args))
}

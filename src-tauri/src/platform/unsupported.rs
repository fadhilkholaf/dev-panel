use std::collections::HashMap;
use std::io;
use std::path::PathBuf;
use std::process::ExitStatus;

use super::{
    Connectivity, EndError, LaunchSpec, Launched, Listener, Notification, Platform, ProcessIdentity,
    ProcessInfo, SystemProcesses,
};

pub struct Native;

impl Native {
    pub fn new(_helper_exe: PathBuf) -> Self {
        Self
    }
}

impl Platform for Native {
    fn launch(&self, _spec: &LaunchSpec) -> Result<Launched, String> {
        Err("Running commands is only supported on Windows so far.".into())
    }
}

pub fn exit_code(status: ExitStatus) -> Option<i32> {
    status.code()
}

pub fn request_stop_helper(_args: impl Iterator<Item = String>) -> i32 {
    1
}

pub struct NativeProcesses;

impl SystemProcesses for NativeProcesses {
    fn listeners(&self) -> io::Result<Vec<Listener>> {
        Err(io::ErrorKind::Unsupported.into())
    }

    fn describe(&self, _pids: &[u32]) -> io::Result<HashMap<u32, ProcessInfo>> {
        Err(io::ErrorKind::Unsupported.into())
    }

    fn end(&self, _pid: u32, _identity: ProcessIdentity) -> Result<(), EndError> {
        Err(EndError::Failed(io::ErrorKind::Unsupported.into()))
    }
}

pub fn ssh_program() -> Option<PathBuf> {
    None
}

pub fn system_ssh_config() -> Option<PathBuf> {
    None
}

pub fn connectivity() -> Connectivity {
    Connectivity::Unknown
}

pub fn notify(_notification: &Notification, _on_click: Box<dyn Fn() + Send>) -> Result<(), String> {
    Err("not supported on this system".into())
}

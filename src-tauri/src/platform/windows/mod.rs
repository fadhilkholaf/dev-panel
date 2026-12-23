mod network;
mod notify;
mod processes;

pub use network::connectivity;
pub use notify::notify;
pub use processes::NativeProcesses;

use std::ffi::{OsStr, OsString};
use std::io;
use std::mem::size_of;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::process::{Child, Command};
use windows_sys::Win32::Foundation::{
    ERROR_MORE_DATA, HANDLE, INVALID_HANDLE_VALUE, STATUS_CONTROL_C_EXIT,
};
use windows_sys::Win32::System::Console::{
    AttachConsole, FreeConsole, GenerateConsoleCtrlEvent, SetConsoleCtrlHandler, CTRL_C_EVENT,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation,
    JobObjectBasicProcessIdList, JobObjectExtendedLimitInformation, QueryInformationJobObject,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
    JOBOBJECT_BASIC_PROCESS_ID_LIST, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Threading::{
    OpenThread, ResumeThread, CREATE_NO_WINDOW, CREATE_SUSPENDED, THREAD_SUSPEND_RESUME,
};

use crate::platform::{Invocation, LaunchSpec, Launched, Platform, ProcessTree, STOP_HELPER_ARG};

const HELPER_TIMEOUT: Duration = Duration::from_secs(2);
/// Any one process leads to the console, and a command line has a length limit.
const MAX_HELPER_PIDS: usize = 256;

pub struct Native {
    helper_exe: PathBuf,
}

impl Native {
    pub fn new(helper_exe: PathBuf) -> Self {
        // A process can inherit "ignore Ctrl+C" from whatever started it and
        // passes it on to its children. Undo that, or they would not hear a
        // stop request. Failure only means a forced stop later.
        unsafe { SetConsoleCtrlHandler(None, 0) };
        Self { helper_exe }
    }
}

impl Platform for Native {
    fn launch(&self, spec: &LaunchSpec) -> Result<Launched, String> {
        let mut command = build_command(spec)?;
        command
            .current_dir(&spec.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            // Suspended: the process must be in its job before it runs a single
            // instruction, or it could start children outside the job.
            // No window: it still gets its own hidden console, which is what
            // makes Ctrl+C possible.
            .creation_flags(CREATE_SUSPENDED | CREATE_NO_WINDOW)
            .kill_on_drop(true);
        for (name, value) in default_env(spec) {
            command.env(name, value);
        }
        command.envs(spec.env.iter().map(|(name, value)| (name, value)));

        let job = Job::new().map_err(|e| format!("Windows could not create a job object: {e}"))?;
        let mut child = command.spawn().map_err(|e| spawn_error(&e))?;
        if let Err(e) = job.adopt(&child).and_then(|()| resume(&child)) {
            // It never ran, so ending it loses nothing.
            let _ = child.start_kill();
            return Err(format!("Windows could not put the command under this app's control: {e}"));
        }
        Ok(Launched { child, tree: Arc::new(JobTree { job, helper_exe: self.helper_exe.clone() }) })
    }
}

fn build_command(spec: &LaunchSpec) -> Result<Command, String> {
    match &spec.invocation {
        Invocation::Shell(line) => {
            let mut command = Command::new(system32("cmd.exe"));
            // /S makes cmd remove exactly the outer quotes and leave the line alone.
            command.raw_arg(format!("/D /S /C \"{line}\""));
            Ok(command)
        }
        Invocation::Direct { program, args } => {
            let path = resolve_program(program, spec).ok_or_else(|| {
                format!("\"{program}\" was not found. Check the spelling, or that it is installed and on your PATH. If you installed it just now, restart this app.")
            })?;
            // For .cmd and .bat files the standard library runs cmd.exe with
            // arguments escaped for batch files, and refuses any it cannot escape.
            let mut command = Command::new(path);
            command.args(args);
            Ok(command)
        }
    }
}

fn spawn_error(error: &io::Error) -> String {
    match (error.kind(), error.raw_os_error()) {
        (io::ErrorKind::InvalidInput, _) => {
            "The arguments contain characters that cannot be passed safely to a .cmd or .bat file.".into()
        }
        (_, Some(193)) => "This file is not a program that Windows can run.".into(),
        (_, Some(740)) => "This program needs administrator rights, so it cannot be started from here.".into(),
        (io::ErrorKind::PermissionDenied, _) => "Windows denied permission to run this program.".into(),
        _ => format!("Windows could not start the command: {error}"),
    }
}

/// Output goes to a pipe, not a terminal, so many tools would turn colours off
/// or hold their output back. A value that is already set always wins.
fn default_env(spec: &LaunchSpec) -> Vec<(&'static str, &'static str)> {
    let is_set = |name: &str| {
        spec.env.iter().any(|(n, _)| n.eq_ignore_ascii_case(name)) || std::env::var_os(name).is_some()
    };
    // Python writes to pipes in the old ANSI code page, where printing a check
    // mark is an error that ends the program.
    let mut defaults = vec![("PYTHONUNBUFFERED", "1"), ("PYTHONIOENCODING", "utf-8")];
    if !is_set("NO_COLOR") {
        defaults.extend([("FORCE_COLOR", "1"), ("CLICOLOR_FORCE", "1")]);
    }
    defaults.retain(|(name, _)| !is_set(name));
    defaults
}

/// The one from Windows first: only that one can use the ssh-agent service.
pub fn ssh_program() -> Option<PathBuf> {
    let own = system32(r"OpenSSH\ssh.exe");
    if own.is_file() {
        return Some(own);
    }
    find_on_path("ssh", &std::env::var_os("PATH")?)
}

pub fn system_ssh_config() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("ProgramData")?).join("ssh").join("ssh_config"))
}

fn system32(file: &str) -> PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| OsString::from(r"C:\Windows"));
    Path::new(&root).join("System32").join(file)
}

/// Finds a program the way a terminal does, with two differences: a bare name
/// is never looked up in the project folder (a cloned repository could plant an
/// "npm.cmd" there), and only .exe, .com, .cmd and .bat files are considered.
fn resolve_program(program: &str, spec: &LaunchSpec) -> Option<PathBuf> {
    if program.contains(['\\', '/', ':']) {
        return with_extension(&spec.cwd.join(program));
    }
    let path = spec
        .env
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
        .map(|(_, value)| OsString::from(value))
        .or_else(|| std::env::var_os("PATH"))?;
    find_on_path(program, &path)
}

fn find_on_path(program: &str, path: &OsStr) -> Option<PathBuf> {
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .find_map(|dir| with_extension(&dir.join(program)))
}

fn with_extension(path: &Path) -> Option<PathBuf> {
    const EXTENSIONS: [&str; 4] = ["com", "exe", "bat", "cmd"];
    let has_known_extension = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| EXTENSIONS.iter().any(|known| e.eq_ignore_ascii_case(known)));
    if has_known_extension && is_program_file(path) {
        return Some(path.to_owned());
    }
    // npm ships both "npm" (a Unix script) and "npm.cmd", so a file without a
    // known extension is never a match by itself.
    EXTENSIONS.iter().find_map(|extension| {
        let mut name = path.as_os_str().to_owned();
        name.push(".");
        name.push(extension);
        let candidate = PathBuf::from(name);
        is_program_file(&candidate).then_some(candidate)
    })
}

fn is_program_file(path: &Path) -> bool {
    // Store apps such as python.exe are special links that cannot be followed
    // with `metadata`, only inspected.
    path.is_file() || std::fs::symlink_metadata(path).is_ok_and(|m| !m.is_dir())
}

struct Job(OwnedHandle);

impl Job {
    fn new() -> io::Result<Self> {
        // SAFETY: null arguments are allowed; the handle is checked before use.
        // It is not inheritable, so no child can keep the job open.
        let job = unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            Self(OwnedHandle::from_raw_handle(handle))
        };
        // Windows closes our handles however this app ends, crashes included,
        // and closing the last handle to this job ends everything in it.
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: the pointer and size describe `limits`, which outlives the call.
        check(unsafe {
            SetInformationJobObject(
                job.raw(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        })?;
        Ok(job)
    }

    fn raw(&self) -> HANDLE {
        self.0.as_raw_handle()
    }

    fn adopt(&self, child: &Child) -> io::Result<()> {
        let process = child.raw_handle().ok_or_else(|| io::Error::other("it has already ended"))?;
        // SAFETY: both handles are open for the duration of the call.
        check(unsafe { AssignProcessToJobObject(self.raw(), process) })
    }

    fn pids(&self) -> io::Result<Vec<u32>> {
        // The struct ends in a variable-length array of usize.
        const HEADER: usize = size_of::<JOBOBJECT_BASIC_PROCESS_ID_LIST>() / size_of::<usize>() - 1;
        let mut capacity = 256;
        loop {
            let mut buffer = vec![0usize; HEADER + capacity];
            // SAFETY: the buffer is aligned for the struct and its real size is passed.
            let result = check(unsafe {
                QueryInformationJobObject(
                    self.raw(),
                    JobObjectBasicProcessIdList,
                    buffer.as_mut_ptr().cast(),
                    (buffer.len() * size_of::<usize>()) as u32,
                    std::ptr::null_mut(),
                )
            });
            match result {
                Err(e) if e.raw_os_error() == Some(ERROR_MORE_DATA as i32) => {
                    capacity *= 4;
                    continue;
                }
                result => result?,
            }
            // SAFETY: the call above filled in the header.
            let listed = unsafe {
                (*buffer.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>()).NumberOfProcessIdsInList
            } as usize;
            return Ok(buffer[HEADER..].iter().take(listed).map(|&pid| pid as u32).collect());
        }
    }
}

/// Starts a process that was created suspended. The standard library does not
/// hand out the main thread, so find it by process id.
fn resume(child: &Child) -> io::Result<()> {
    let pid = child.id().ok_or_else(|| io::Error::other("it has already ended"))?;
    // SAFETY: handles are checked before use and closed by OwnedHandle; the
    // entry has its size set as the API requires.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        let _close_snapshot = OwnedHandle::from_raw_handle(snapshot);
        let mut entry =
            THREADENTRY32 { dwSize: size_of::<THREADENTRY32>() as u32, ..Default::default() };
        let mut resumed = false;
        let mut more = Thread32First(snapshot, &mut entry);
        while more != 0 {
            if entry.th32OwnerProcessID == pid {
                let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                if thread.is_null() {
                    return Err(io::Error::last_os_error());
                }
                let _close_thread = OwnedHandle::from_raw_handle(thread);
                if ResumeThread(thread) == u32::MAX {
                    return Err(io::Error::last_os_error());
                }
                resumed = true;
            }
            more = Thread32Next(snapshot, &mut entry);
        }
        if resumed { Ok(()) } else { Err(io::Error::other("its main thread was not found")) }
    }
}

struct JobTree {
    job: Job,
    helper_exe: PathBuf,
}

impl ProcessTree for JobTree {
    /// Ctrl+C can only be sent from inside the target's console, and a process
    /// can be attached to just one. A helper does it, so this app never has to
    /// give up its own console or risk receiving the signal itself.
    fn request_stop(&self) -> io::Result<()> {
        let pids = self.job.pids()?;
        let mut helper = std::process::Command::new(&self.helper_exe)
            .arg(STOP_HELPER_ARG)
            .args(pids.iter().take(MAX_HELPER_PIDS).map(u32::to_string))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()?;
        let deadline = Instant::now() + HELPER_TIMEOUT;
        loop {
            match helper.try_wait()? {
                Some(status) if status.success() => return Ok(()),
                Some(_) => return Err(io::Error::other("no console to send Ctrl+C to")),
                None if Instant::now() >= deadline => {
                    let _ = helper.kill();
                    return Err(io::Error::from(io::ErrorKind::TimedOut));
                }
                None => std::thread::sleep(Duration::from_millis(10)),
            }
        }
    }

    fn kill(&self) -> io::Result<()> {
        // SAFETY: the job handle is open for as long as `self` lives.
        check(unsafe { TerminateJobObject(self.job.raw(), 1) })
    }

    fn alive(&self) -> io::Result<u32> {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: the pointer and size describe `info`.
        check(unsafe {
            QueryInformationJobObject(
                self.job.raw(),
                JobObjectBasicAccountingInformation,
                (&raw mut info).cast(),
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                std::ptr::null_mut(),
            )
        })?;
        Ok(info.ActiveProcesses)
    }

    fn pids(&self) -> io::Result<Vec<u32>> {
        self.job.pids()
    }
}

pub fn exit_code(status: ExitStatus) -> Option<i32> {
    // What Windows reports for a program that Ctrl+C ended.
    status.code().filter(|&code| code != STATUS_CONTROL_C_EXIT)
}

/// Runs in the helper process: joins the console of the first listed process
/// that has one and presses Ctrl+C there.
pub fn request_stop_helper(pids: impl Iterator<Item = String>) -> i32 {
    // SAFETY: plain calls without pointers.
    unsafe {
        FreeConsole();
        for pid in pids.filter_map(|pid| pid.parse::<u32>().ok()) {
            if AttachConsole(pid) != 0 {
                SetConsoleCtrlHandler(None, 1); // not meant for this process
                return i32::from(GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0) == 0);
            }
        }
    }
    1
}

fn check(result: windows_sys::core::BOOL) -> io::Result<()> {
    if result == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn spec(cwd: &Path, path: &Path) -> LaunchSpec {
        LaunchSpec {
            invocation: Invocation::Shell(String::new()),
            cwd: cwd.to_owned(),
            env: vec![("Path".into(), path.to_str().unwrap().into())],
        }
    }

    #[test]
    fn finds_cmd_launchers_and_skips_unix_scripts() {
        let bin = tempfile::tempdir().unwrap();
        fs::write(bin.path().join("npm"), "#!/bin/sh").unwrap();
        fs::write(bin.path().join("npm.cmd"), "").unwrap();
        fs::write(bin.path().join("only-unix"), "").unwrap();
        let spec = spec(bin.path(), bin.path());
        assert_eq!(resolve_program("npm", &spec).unwrap(), bin.path().join("npm.cmd"));
        assert_eq!(resolve_program("NPM.CMD", &spec).unwrap(), bin.path().join("NPM.CMD"));
        assert!(resolve_program("only-unix", &spec).is_none());
    }

    #[test]
    fn a_program_in_the_project_folder_needs_an_explicit_path() {
        let project = tempfile::tempdir().unwrap();
        let bin = tempfile::tempdir().unwrap();
        fs::write(project.path().join("npm.cmd"), "").unwrap();
        let spec = spec(project.path(), bin.path());
        assert!(resolve_program("npm", &spec).is_none());
        assert!(resolve_program(r".\npm", &spec).is_some());
        assert!(resolve_program("./npm.cmd", &spec).is_some());
    }

    #[test]
    fn your_own_variables_win_over_the_defaults() {
        let dir = std::env::temp_dir();
        let mut spec = spec(&dir, &dir);
        spec.env.push(("pythonunbuffered".into(), "0".into()));
        spec.env.push(("NO_COLOR".into(), "1".into()));
        assert_eq!(default_env(&spec), [("PYTHONIOENCODING", "utf-8")]);
        spec.env.push(("PYTHONIOENCODING".into(), "cp1252".into()));
        assert!(default_env(&spec).is_empty());
    }
}

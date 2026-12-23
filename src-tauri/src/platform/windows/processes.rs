//! Listening ports and the processes behind them.

use std::collections::HashMap;
use std::io;
use std::mem::size_of;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};

use windows_sys::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_PARAMETER, FILETIME, HANDLE,
    INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
};
use windows_sys::Win32::NetworkManagement::IpHelper::{
    GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
};
use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    GetProcessTimes, IsProcessCritical, OpenProcess, QueryFullProcessImageNameW, TerminateProcess,
    WaitForSingleObject, PROCESS_ACCESS_RIGHTS, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
};

use super::check;
use crate::platform::{EndError, Listener, ProcessIdentity, ProcessInfo, Protection, SystemProcesses};

const END_WAIT_MS: u32 = 3_000;
/// Programs in the Windows folder that people run themselves, such as an SSH
/// tunnel. Everything else in there counts as part of Windows.
const USER_TOOLS: [&str; 3] = ["ssh.exe", "powershell.exe", "curl.exe"];

pub struct NativeProcesses;

impl SystemProcesses for NativeProcesses {
    fn listeners(&self) -> io::Result<Vec<Listener>> {
        let v4 = tcp_table::<MIB_TCPROW_OWNER_PID>(u32::from(AF_INET))?.into_iter().map(|row| Listener {
            // Stored in network byte order, so the bytes are already in sequence.
            address: IpAddr::V4(Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes())),
            port: port(row.dwLocalPort),
            pid: row.dwOwningPid,
        });
        let v6 = tcp_table::<MIB_TCP6ROW_OWNER_PID>(u32::from(AF_INET6))?.into_iter().map(|row| Listener {
            address: IpAddr::V6(Ipv6Addr::from(row.ucLocalAddr)),
            port: port(row.dwLocalPort),
            pid: row.dwOwningPid,
        });
        Ok(v4.chain(v6).collect())
    }

    fn describe(&self, pids: &[u32]) -> io::Result<HashMap<u32, ProcessInfo>> {
        let snapshot = Snapshot::take()?;
        Ok(pids.iter().filter_map(|&pid| Some((pid, snapshot.describe(pid)?))).collect())
    }

    fn end(&self, pid: u32, identity: ProcessIdentity) -> Result<(), EndError> {
        // One handle for the check and the ending. While it is open Windows
        // cannot give the PID to another process, so nothing can change between.
        let access = PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE;
        let process = Process::open(pid, access).map_err(|e| match e.raw_os_error().map(|c| c as u32) {
            Some(ERROR_INVALID_PARAMETER) => EndError::Gone,
            Some(ERROR_ACCESS_DENIED) => EndError::Denied,
            _ => EndError::Failed(e),
        })?;
        if process.identity().map_err(EndError::Failed)? != identity {
            return Err(EndError::Changed);
        }
        if process.has_ended_within(0) {
            return Err(EndError::Gone);
        }
        // Checked here too, so that no caller can get around it.
        if let Some(protection) = Snapshot::take().map_err(EndError::Failed)?.protection(pid, &process) {
            return Err(EndError::Protected(protection));
        }
        // SAFETY: the handle is open and has the right to terminate.
        check(unsafe { TerminateProcess(process.raw(), 1) }).map_err(|e| match e.raw_os_error() {
            // Also what Windows answers for a process that is just ending.
            _ if process.has_ended_within(0) => EndError::Gone,
            Some(code) if code as u32 == ERROR_ACCESS_DENIED => EndError::Denied,
            _ => EndError::Failed(e),
        })?;
        if process.has_ended_within(END_WAIT_MS) {
            Ok(())
        } else {
            Err(EndError::Failed(io::Error::from(io::ErrorKind::TimedOut)))
        }
    }
}

fn port(raw: u32) -> u16 {
    // The low 16 bits, in network byte order.
    u16::from_be(raw as u16)
}

/// Reads the table of listening sockets. `Row` must be the row type that
/// Windows uses for this address family.
fn tcp_table<Row: Copy>(family: u32) -> io::Result<Vec<Row>> {
    // A count, then the rows. All fields are 32 bits wide or bytes.
    let mut buffer: Vec<u32> = vec![0; 4096];
    loop {
        let mut size = (buffer.len() * size_of::<u32>()) as u32;
        // SAFETY: `size` is the real size of the buffer.
        let result = unsafe {
            GetExtendedTcpTable(
                buffer.as_mut_ptr().cast(),
                &mut size,
                0,
                family,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        match result {
            0 => break,
            // It can grow again before the next call, hence the loop and margin.
            ERROR_INSUFFICIENT_BUFFER => buffer = vec![0; size as usize / size_of::<u32>() + 1024],
            code => return Err(io::Error::from_raw_os_error(code as i32)),
        }
    }
    let count = buffer[0] as usize;
    let rows = &buffer[1..];
    assert!(count * size_of::<Row>() <= size_of_val(rows) && align_of::<Row>() <= align_of::<u32>());
    // SAFETY: Windows wrote `count` rows there; size and alignment checked above.
    Ok(unsafe { std::slice::from_raw_parts(rows.as_ptr().cast::<Row>(), count) }.to_vec())
}

struct Process(OwnedHandle);

impl Process {
    fn open(pid: u32, access: PROCESS_ACCESS_RIGHTS) -> io::Result<Self> {
        // SAFETY: the handle is checked before it is wrapped.
        unsafe {
            let handle = OpenProcess(access, 0, pid);
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(OwnedHandle::from_raw_handle(handle)))
        }
    }

    fn raw(&self) -> HANDLE {
        self.0.as_raw_handle()
    }

    /// When it was created. Together with the PID this is unique.
    fn identity(&self) -> io::Result<ProcessIdentity> {
        let mut times = [FILETIME::default(); 4];
        let [created, exited, kernel, user] = &mut times;
        // SAFETY: all four pointers are valid for the call.
        check(unsafe { GetProcessTimes(self.raw(), created, exited, kernel, user) })?;
        Ok(ProcessIdentity(u64::from(created.dwHighDateTime) << 32 | u64::from(created.dwLowDateTime)))
    }

    fn path(&self) -> Option<PathBuf> {
        let mut buffer = vec![0u16; 32 * 1024];
        let mut length = buffer.len() as u32;
        // SAFETY: `length` is the size of the buffer in characters.
        check(unsafe { QueryFullProcessImageNameW(self.raw(), 0, buffer.as_mut_ptr(), &mut length) }).ok()?;
        Some(PathBuf::from(String::from_utf16_lossy(&buffer[..length as usize])))
    }

    /// Whether Windows would crash if it ended.
    fn is_critical(&self) -> bool {
        let mut critical = 0;
        // SAFETY: the pointer is valid. If Windows does not say, assume the worst.
        unsafe { IsProcessCritical(self.raw(), &mut critical) == 0 || critical != 0 }
    }

    fn has_ended_within(&self, ms: u32) -> bool {
        // SAFETY: the handle is open.
        unsafe { WaitForSingleObject(self.raw(), ms) == WAIT_OBJECT_0 }
    }
}

/// Names and parents of all processes at one moment. Unlike opening a process,
/// this also works for those that belong to Windows or another user.
struct Snapshot(HashMap<u32, (String, u32)>);

impl Snapshot {
    fn take() -> io::Result<Self> {
        let mut processes = HashMap::new();
        // SAFETY: the handle is checked and closed by OwnedHandle; the entry has
        // its size set as the API requires.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Err(io::Error::last_os_error());
            }
            let _close = OwnedHandle::from_raw_handle(snapshot);
            let mut entry =
                PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            let mut more = Process32FirstW(snapshot, &mut entry);
            while more != 0 {
                let length = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..length]);
                processes.insert(entry.th32ProcessID, (name, entry.th32ParentProcessID));
                more = Process32NextW(snapshot, &mut entry);
            }
        }
        Ok(Self(processes))
    }

    fn describe(&self, pid: u32) -> Option<ProcessInfo> {
        let (name, _) = self.0.get(&pid)?;
        let name = name.clone();
        Some(match Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION) {
            Ok(process) => ProcessInfo {
                name,
                path: process.path(),
                identity: process.identity().ok(),
                protection: self.protection(pid, &process),
            },
            Err(_) => {
                let protection = if is_kernel(pid) { Protection::System } else { Protection::NoAccess };
                ProcessInfo { name, path: None, identity: None, protection: Some(protection) }
            }
        })
    }

    fn protection(&self, pid: u32, process: &Process) -> Option<Protection> {
        if self.is_this_app(pid) {
            return Some(Protection::ThisApp);
        }
        let in_windows = process.path().is_none_or(|path| is_part_of_windows(&path));
        (is_kernel(pid) || in_windows || process.is_critical()).then_some(Protection::System)
    }

    /// This process or one it started, such as the WebView.
    fn is_this_app(&self, mut pid: u32) -> bool {
        let created = |pid| Process::open(pid, PROCESS_QUERY_LIMITED_INFORMATION)?.identity();
        let this = std::process::id();
        for _ in 0..16 {
            if pid == this {
                return true;
            }
            let Some(&(_, parent)) = self.0.get(&pid) else { return false };
            // Windows keeps the PID of a parent that is long gone, and it may
            // have been given to a newer process that is not the parent at all.
            match (created(parent), created(pid)) {
                (Ok(parent), Ok(child)) if parent.0 <= child.0 => {}
                _ => return false,
            }
            pid = parent;
        }
        false
    }
}

/// The idle process and the kernel.
fn is_kernel(pid: u32) -> bool {
    matches!(pid, 0 | 4)
}

fn is_part_of_windows(path: &Path) -> bool {
    let windows = std::env::var_os("SystemRoot").map_or_else(|| PathBuf::from(r"C:\Windows"), PathBuf::from);
    let lower = |path: &Path| PathBuf::from(path.to_string_lossy().to_lowercase());
    let is_user_tool = path
        .file_name()
        .is_some_and(|name| USER_TOOLS.iter().any(|tool| name.eq_ignore_ascii_case(tool)));
    lower(path).starts_with(lower(&windows)) && !is_user_tool
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ports_are_read_in_network_byte_order() {
        assert_eq!(port(u32::from(3000u16.to_be())), 3000);
        assert_eq!(port(0xABCD_0000 | u32::from(65535u16.to_be())), 65535);
    }

    #[test]
    fn programs_in_the_windows_folder_are_protected() {
        assert!(is_part_of_windows(Path::new(r"C:\WINDOWS\system32\svchost.exe")));
        assert!(is_part_of_windows(Path::new(r"c:\windows\System32\OpenSSH\sshd.exe")));
        assert!(!is_part_of_windows(Path::new(r"C:\Windows\System32\OpenSSH\ssh.exe")));
        assert!(!is_part_of_windows(Path::new(r"C:\WindowsTools\server.exe")));
        assert!(!is_part_of_windows(Path::new(r"C:\Program Files\nodejs\node.exe")));
    }

    #[test]
    fn the_kernel_and_this_process_are_protected() {
        let this = std::process::id();
        let found = NativeProcesses.describe(&[4, this]).unwrap();
        assert_eq!(found[&4].protection, Some(Protection::System));
        assert_eq!(found[&this].protection, Some(Protection::ThisApp));
        let identity = found[&this].identity.unwrap();
        assert!(matches!(NativeProcesses.end(this, identity), Err(EndError::Protected(Protection::ThisApp))));
    }

    #[test]
    fn system_services_cannot_be_ended() {
        // Only asks; every one of these must be refused before anything happens.
        let snapshot = Snapshot::take().unwrap();
        for name in ["csrss.exe", "wininit.exe", "services.exe", "lsass.exe", "svchost.exe"] {
            for (&pid, _) in snapshot.0.iter().filter(|(_, (n, _))| n.eq_ignore_ascii_case(name)) {
                let info = snapshot.describe(pid).unwrap();
                assert!(info.protection.is_some(), "{name} ({pid}) is not protected");
            }
        }
    }
}

//! Which process listens on which TCP port, and ending one on request.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::IpAddr;

use crate::error::{AppError, AppResult, ErrorCode};
use crate::model::{Blocked, BlockedReason, PortEntry, PortOwner, Project};
use crate::platform::{EndError, ProcessIdentity, Protection, SystemProcesses};

/// `owners` maps the PIDs of running commands to command ids.
pub fn list(
    system: &dyn SystemProcesses,
    owners: &HashMap<u32, String>,
    projects: &[Project],
) -> AppResult<Vec<PortEntry>> {
    let failed = |e| AppError::new(ErrorCode::Internal, format!("Could not read the list of ports: {e}"));
    // One row per port and process, however many addresses it listens on.
    let mut rows: BTreeMap<(u16, u32), Vec<IpAddr>> = BTreeMap::new();
    for listener in system.listeners().map_err(failed)? {
        rows.entry((listener.port, listener.pid)).or_default().push(listener.address);
    }
    let mut pids: Vec<u32> = rows.keys().map(|&(_, pid)| pid).collect();
    pids.sort_unstable();
    pids.dedup();
    let processes = system.describe(&pids).map_err(failed)?;
    // A process can end between the two calls. But Windows also keeps naming the
    // process that opened a port after it ended, for as long as a child that got
    // the socket from it is using it. Then the port is still taken.
    let still_held: HashSet<(u16, u32)> = if pids.iter().all(|pid| processes.contains_key(pid)) {
        HashSet::new()
    } else {
        system.listeners().map_err(failed)?.iter().map(|l| (l.port, l.pid)).collect()
    };

    let entry = |((port, pid), mut addresses): ((u16, u32), Vec<IpAddr>)| {
        addresses.sort_unstable();
        addresses.dedup();
        let addresses = addresses.iter().map(IpAddr::to_string).collect();
        let Some(process) = processes.get(&pid) else {
            return still_held.contains(&(port, pid)).then(|| held_by_a_child(port, pid, addresses));
        };
        let owner = owners.get(&pid).and_then(|id| owner(projects, id));
        Some(PortEntry {
            port,
            pid,
            addresses,
            process_name: process.name.clone(),
            path: process.path.as_ref().map(|path| path.to_string_lossy().into_owned()),
            identity: process.identity.map(|identity| identity.0.to_string()),
            blocked: if owner.is_some() { None } else { process.protection.map(blocked) },
            owner,
        })
    };
    Ok(rows.into_iter().filter_map(entry).collect())
}

fn held_by_a_child(port: u16, pid: u32, addresses: Vec<String>) -> PortEntry {
    PortEntry {
        port,
        pid,
        addresses,
        process_name: "Ended process".into(),
        path: None,
        identity: None,
        owner: None,
        blocked: Some(Blocked {
            reason: BlockedReason::Ended,
            message: "The process that opened this port has ended, but one it started still uses the port. Windows does not say which. Look for it in Task Manager.".into(),
        }),
    }
}

fn owner(projects: &[Project], command_id: &str) -> Option<PortOwner> {
    projects.iter().find_map(|project| {
        let command = project.commands.iter().find(|c| c.id == command_id)?;
        Some(PortOwner {
            project_id: project.id.clone(),
            project_name: project.name.clone(),
            command_id: command.id.clone(),
            command_name: command.name.clone(),
        })
    })
}

fn blocked(protection: Protection) -> Blocked {
    let (reason, message) = match protection {
        Protection::System => {
            (BlockedReason::System, "This is part of Windows. Ending it could make your computer unstable.")
        }
        Protection::ThisApp => (BlockedReason::ThisApp, "This is this app itself."),
        Protection::NoAccess => (
            BlockedReason::NoAccess,
            "Windows does not allow this app to stop it. It is a service or was started by another user or as administrator. Stop it in Windows Services, or in Task Manager as administrator.",
        ),
    };
    Blocked { reason, message: message.into() }
}

/// Ends a process that the user picked from the list. Only a process that is
/// listening on that port right now qualifies, so the UI cannot be used to end
/// arbitrary processes.
pub fn end(
    system: &dyn SystemProcesses,
    owners: &HashMap<u32, String>,
    port: u16,
    pid: u32,
    identity: Option<&str>,
) -> AppResult<()> {
    if owners.contains_key(&pid) {
        return Err(AppError::new(
            ErrorCode::Protected,
            "This process belongs to one of your commands. Stop that command instead.",
        ));
    }
    let Some(identity) = identity.and_then(|text| text.parse().ok()).map(ProcessIdentity) else {
        let blocked = blocked(Protection::NoAccess);
        return Err(AppError::new(ErrorCode::AccessDenied, blocked.message));
    };
    let listeners = system
        .listeners()
        .map_err(|e| AppError::new(ErrorCode::Internal, format!("Could not read the list of ports: {e}")))?;
    if !listeners.iter().any(|l| l.port == port && l.pid == pid) {
        return Err(AppError::new(
            ErrorCode::NotFound,
            format!("Process {pid} no longer listens on port {port}. Nothing was stopped."),
        ));
    }
    system.end(pid, identity).map_err(|error| match error {
        EndError::Gone => AppError::new(ErrorCode::NotFound, "The process had already ended."),
        EndError::Changed => AppError::new(
            ErrorCode::ProcessChanged,
            format!("Process ID {pid} now belongs to a different process, so nothing was stopped."),
        ),
        EndError::Protected(protection) => AppError::new(ErrorCode::Protected, blocked(protection).message),
        EndError::Denied => AppError::new(ErrorCode::AccessDenied, blocked(Protection::NoAccess).message),
        EndError::Failed(e) => {
            AppError::new(ErrorCode::Internal, format!("Windows could not stop the process: {e}"))
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::CommandConfig;
    use crate::platform::{Listener, ProcessInfo};
    use std::io;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;

    /// A pretend computer. Records what was ended and ends nothing.
    #[derive(Default)]
    struct Fake {
        listeners: Vec<Listener>,
        processes: HashMap<u32, ProcessInfo>,
        ended: Mutex<Vec<u32>>,
        /// What the ports are when read again. The same if None.
        later: Option<Vec<Listener>>,
        reads: AtomicUsize,
    }

    impl Fake {
        fn with(mut self, pid: u32, protection: Option<Protection>, listening: &[(&str, u16)]) -> Self {
            self.listeners.extend(listening.iter().map(|&(address, port)| Listener {
                address: address.parse().unwrap(),
                port,
                pid,
            }));
            self.processes.insert(
                pid,
                ProcessInfo {
                    name: format!("p{pid}.exe"),
                    path: None,
                    identity: Some(ProcessIdentity(u64::from(pid) + 1000)),
                    protection,
                },
            );
            self
        }

        fn end(&self, port: u16, pid: u32, identity: &str) -> Result<(), ErrorCode> {
            super::end(self, &HashMap::new(), port, pid, Some(identity)).map_err(|e| e.code)
        }
    }

    impl SystemProcesses for Fake {
        fn listeners(&self) -> io::Result<Vec<Listener>> {
            let first = self.reads.fetch_add(1, Ordering::Relaxed) == 0;
            let later = self.later.as_ref().filter(|_| !first);
            Ok(later.unwrap_or(&self.listeners).clone())
        }
        fn describe(&self, pids: &[u32]) -> io::Result<HashMap<u32, ProcessInfo>> {
            Ok(pids.iter().filter_map(|pid| Some((*pid, self.processes.get(pid)?.clone()))).collect())
        }
        fn end(&self, pid: u32, identity: ProcessIdentity) -> Result<(), EndError> {
            let process = self.processes.get(&pid).ok_or(EndError::Gone)?;
            if process.identity != Some(identity) {
                return Err(EndError::Changed);
            }
            self.ended.lock().unwrap().push(pid);
            Ok(())
        }
    }

    fn shop() -> Vec<Project> {
        let command = CommandConfig {
            id: "c1".into(),
            name: "dev".into(),
            command_line: "x".into(),
            cwd: String::new(),
            use_shell: false,
            env: vec![],
        };
        vec![Project { id: "p1".into(), name: "Shop".into(), path: "C:\\shop".into(), commands: vec![command] }]
    }

    #[test]
    fn lists_one_row_per_port_and_process_and_marks_projects() {
        let system = Fake::default()
            .with(20, None, &[("::", 5173), ("0.0.0.0", 5173), ("127.0.0.1", 80)])
            .with(30, Some(Protection::System), &[("127.0.0.1", 5173)]);
        let owners = HashMap::from([(20, "c1".to_owned())]);
        let ports = list(&system, &owners, &shop()).unwrap();
        let rows: Vec<_> = ports.iter().map(|p| (p.port, p.pid)).collect();
        assert_eq!(rows, [(80, 20), (5173, 20), (5173, 30)]);
        assert_eq!(ports[1].addresses, ["0.0.0.0", "::"]);
        assert_eq!(ports[1].owner.as_ref().unwrap().project_name, "Shop");
        assert!(ports[2].owner.is_none());
        assert_eq!(ports[2].blocked.as_ref().unwrap().reason, BlockedReason::System);
    }

    #[test]
    fn a_process_that_ended_meanwhile_is_left_out() {
        let mut system = Fake::default().with(20, None, &[("127.0.0.1", 80)]);
        system.processes.clear();
        system.later = Some(vec![]);
        assert!(list(&system, &HashMap::new(), &[]).unwrap().is_empty());
    }

    #[test]
    fn a_port_that_outlives_its_process_is_still_listed() {
        let mut system = Fake::default().with(20, None, &[("127.0.0.1", 80)]);
        system.processes.clear();
        let ports = list(&system, &HashMap::new(), &[]).unwrap();
        assert_eq!((ports[0].port, ports[0].pid), (80, 20));
        assert!(ports[0].identity.is_none());
        assert_eq!(ports[0].blocked.as_ref().unwrap().reason, BlockedReason::Ended);
    }

    #[test]
    fn ends_only_the_process_that_was_listed() {
        let system = Fake::default().with(20, None, &[("127.0.0.1", 80)]);
        assert_eq!(system.end(80, 20, "999"), Err(ErrorCode::ProcessChanged));
        assert_eq!(system.end(80, 20, "nonsense"), Err(ErrorCode::AccessDenied));
        assert_eq!(system.end(81, 20, "1020"), Err(ErrorCode::NotFound), "not listening on that port");
        assert_eq!(system.end(80, 21, "1021"), Err(ErrorCode::NotFound), "not listening at all");
        assert!(system.ended.lock().unwrap().is_empty());
        assert_eq!(system.end(80, 20, "1020"), Ok(()));
        assert_eq!(*system.ended.lock().unwrap(), [20]);
    }

    #[test]
    fn processes_of_a_command_are_not_ended_behind_its_back() {
        let system = Fake::default().with(20, None, &[("127.0.0.1", 80)]);
        let owners = HashMap::from([(20, "c1".to_owned())]);
        assert_eq!(end(&system, &owners, 80, 20, Some("1020")).unwrap_err().code, ErrorCode::Protected);
        assert!(system.ended.lock().unwrap().is_empty());
    }
}

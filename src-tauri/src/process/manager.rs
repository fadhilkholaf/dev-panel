//! Starts, watches and stops commands. Knows nothing about Tauri, so it can be
//! tested directly.

use std::collections::HashMap;
use std::pin::pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use tokio::sync::{oneshot, watch};
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::{sleep, timeout, Instant};

use crate::error::{AppError, AppResult, ErrorCode};
use crate::model::{now_ms, CommandState, CommandStatus, LogStream};
use crate::platform::{self, LaunchSpec, Launched, Platform, ProcessTree};
use crate::process::logs::{capture, CommandLog};

const POLL: Duration = Duration::from_millis(50);

#[derive(Clone, Copy)]
pub struct Timing {
    /// How long a new process must survive to count as running.
    pub settle: Duration,
    /// How long a graceful stop may take before it is forced.
    pub stop_grace: Duration,
    /// How long child processes may outlive the main one after it exits by itself.
    pub leftover_grace: Duration,
    /// How long to wait for Windows to finish ending processes.
    pub kill_wait: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            settle: Duration::from_millis(500),
            stop_grace: Duration::from_secs(5),
            leftover_grace: Duration::from_millis(500),
            kill_wait: Duration::from_secs(5),
        }
    }
}

/// Called while the status is locked, so it must be quick and not call back.
type StatusListener = Box<dyn Fn(&CommandStatus) + Send + Sync>;

pub struct ProcessManager {
    platform: Arc<dyn Platform>,
    timing: Timing,
    on_status: StatusListener,
    slots: Mutex<HashMap<String, Arc<Slot>>>,
    revision: AtomicU64,
    shutting_down: AtomicBool,
}

/// Everything known about one command while the app is open.
struct Slot {
    status: watch::Sender<CommandStatus>,
    log: Arc<CommandLog>,
    /// Held while a start, stop or restart is in progress, so they cannot overlap.
    operation: tokio::sync::Mutex<()>,
    /// Tells the supervisor of the current run to stop it.
    stop: Mutex<Option<oneshot::Sender<()>>>,
    /// The processes of the current run. Weak, because dropping the last strong
    /// reference is what guarantees that they end.
    tree: Mutex<Option<Weak<dyn ProcessTree>>>,
}

impl Slot {
    fn state(&self) -> CommandState {
        self.status.borrow().state
    }
}

impl ProcessManager {
    pub fn new(platform: Arc<dyn Platform>, timing: Timing, on_status: StatusListener) -> Arc<Self> {
        Arc::new(Self {
            platform,
            timing,
            on_status,
            slots: Mutex::default(),
            revision: AtomicU64::new(0),
            shutting_down: AtomicBool::new(false),
        })
    }

    pub fn statuses(&self) -> Vec<CommandStatus> {
        lock(&self.slots).values().map(|slot| slot.status.borrow().clone()).collect()
    }

    pub fn is_active(&self, id: &str) -> bool {
        lock(&self.slots).get(id).is_some_and(|slot| slot.state().is_active())
    }

    pub fn log(&self, id: &str) -> Arc<CommandLog> {
        self.slot(id).log.clone()
    }

    /// Which command each running process belongs to.
    pub fn owners(&self) -> HashMap<u32, String> {
        let slots = lock(&self.slots);
        let trees = slots.iter().filter_map(|(id, slot)| Some((id, lock(&slot.tree).as_ref()?.upgrade()?)));
        trees
            .flat_map(|(id, tree)| tree.pids().unwrap_or_default().into_iter().map(|pid| (pid, id.clone())))
            .collect()
    }

    /// Stops everything but keeps accepting starts.
    pub async fn stop_all(self: &Arc<Self>) {
        let ids: Vec<String> = lock(&self.slots).keys().cloned().collect();
        let mut stops = JoinSet::new();
        for id in ids {
            let manager = self.clone();
            stops.spawn(async move { manager.stop(&id).await });
        }
        stops.join_all().await;
    }

    /// Forgets a command that was deleted.
    pub fn forget(&self, id: &str) {
        let mut slots = lock(&self.slots);
        if slots.get(id).is_some_and(|slot| !slot.state().is_active()) {
            slots.remove(id);
        }
    }

    /// Starts a command. If it cannot be launched, that is reported through its
    /// status and log, not as an error.
    pub async fn start(self: &Arc<Self>, id: &str, spec: LaunchSpec) -> AppResult<()> {
        let slot = self.slot(id);
        // Not waiting for the lock is what makes a double click harmless: the
        // second start fails instead of queueing up behind the first.
        let _operation = slot.operation.try_lock().map_err(|_| already_running())?;
        self.start_locked(&slot, spec).await
    }

    /// Stops a command and resolves once its whole process tree has ended.
    /// Does nothing if it is not running.
    pub async fn stop(self: &Arc<Self>, id: &str) {
        let slot = self.slot(id);
        let _operation = slot.operation.lock().await;
        self.stop_locked(&slot).await;
    }

    pub async fn restart(self: &Arc<Self>, id: &str, spec: LaunchSpec) -> AppResult<()> {
        let slot = self.slot(id);
        let _operation = slot.operation.try_lock().map_err(|_| already_running())?;
        self.stop_locked(&slot).await;
        self.start_locked(&slot, spec).await
    }

    /// Refuses new starts and stops everything. Used when quitting.
    pub async fn shut_down(self: &Arc<Self>) {
        self.shutting_down.store(true, Ordering::SeqCst);
        self.stop_all().await;
    }

    fn slot(&self, id: &str) -> Arc<Slot> {
        lock(&self.slots)
            .entry(id.to_owned())
            .or_insert_with(|| {
                Arc::new(Slot {
                    status: watch::Sender::new(CommandStatus {
                        command_id: id.to_owned(),
                        state: CommandState::Stopped,
                        pid: None,
                        started_at: None,
                        ended_at: None,
                        exit_code: None,
                        message: None,
                        revision: 0,
                    }),
                    log: Arc::default(),
                    operation: tokio::sync::Mutex::default(),
                    stop: Mutex::default(),
                    tree: Mutex::default(),
                })
            })
            .clone()
    }

    fn set_status(&self, slot: &Slot, change: impl FnOnce(&mut CommandStatus)) {
        slot.status.send_modify(|status| {
            change(status);
            status.revision = self.revision.fetch_add(1, Ordering::Relaxed) + 1;
            // In here, so the UI has been told before `stop` sees the change and
            // returns. The listener must not ask the manager for a status.
            (self.on_status)(status);
        });
    }

    async fn start_locked(self: &Arc<Self>, slot: &Arc<Slot>, spec: LaunchSpec) -> AppResult<()> {
        // Checked while holding the lock: shut_down sets the flag first and then
        // takes each lock, so no start can slip past it.
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err(AppError::new(ErrorCode::ShuttingDown, "The app is closing."));
        }
        if slot.state().is_active() {
            return Err(already_running());
        }
        self.set_status(slot, |s| {
            s.state = CommandState::Starting;
            s.pid = None;
            s.started_at = Some(now_ms());
            s.ended_at = None;
            s.exit_code = None;
            s.message = None;
        });

        let platform = self.platform.clone();
        let launched = tokio::task::spawn_blocking(move || platform.launch(&spec))
            .await
            .unwrap_or_else(|_| Err("Something went wrong inside the app while starting the command.".into()));
        match launched {
            Ok(launched) => {
                let pid = launched.child.id();
                let (stop, stop_requested) = oneshot::channel();
                *lock(&slot.stop) = Some(stop);
                *lock(&slot.tree) = Some(Arc::downgrade(&launched.tree));
                slot.log.system(match pid {
                    Some(pid) => format!("Started (PID {pid})"),
                    None => "Started".into(),
                });
                self.set_status(slot, |s| s.pid = pid);
                tokio::spawn(self.clone().supervise(slot.clone(), launched, stop_requested));
            }
            Err(message) => {
                slot.log.system(format!("Could not start: {message}"));
                self.set_status(slot, |s| {
                    s.state = CommandState::Crashed;
                    s.ended_at = Some(now_ms());
                    s.message = Some(message);
                });
            }
        }
        Ok(())
    }

    async fn stop_locked(&self, slot: &Slot) {
        if let Some(stop) = lock(&slot.stop).take() {
            let _ = stop.send(());
        }
        // The supervisor always reaches an inactive state, within a bounded time.
        let _ = slot.status.subscribe().wait_for(|status| !status.state.is_active()).await;
    }

    /// Owns one run from launch until nothing of it is left.
    async fn supervise(
        self: Arc<Self>,
        slot: Arc<Slot>,
        launched: Launched,
        mut stop_requested: oneshot::Receiver<()>,
    ) {
        let Launched { mut child, tree } = launched;
        // Kept open while running: some dev servers quit when stdin closes.
        let stdin = child.stdin.take();
        let mut readers = Vec::new();
        if let Some(pipe) = child.stdout.take() {
            readers.push(tokio::spawn(capture(pipe, LogStream::Stdout, slot.log.clone())));
        }
        if let Some(pipe) = child.stderr.take() {
            readers.push(tokio::spawn(capture(pipe, LogStream::Stderr, slot.log.clone())));
        }

        let mut settled = pin!(sleep(self.timing.settle));
        let mut is_settled = false;
        let exited = loop {
            tokio::select! {
                // If it ended by itself just before the stop request, say so.
                biased;
                result = child.wait() => break Some(result),
                _ = &mut stop_requested => break None,
                () = &mut settled, if !is_settled => {
                    is_settled = true;
                    self.set_status(&slot, |s| s.state = CommandState::Running);
                }
            }
        };

        let by_user = exited.is_none();
        let mut forced = false;
        if by_user {
            self.set_status(&slot, |s| s.state = CommandState::Stopping);
            slot.log.system("Stopping");
            let asked = {
                let tree = tree.clone();
                tokio::task::spawn_blocking(move || tree.request_stop()).await
            };
            // Also answers the "Terminate batch job (Y/N)?" question of .cmd files.
            drop(stdin);
            let grace = if matches!(asked, Ok(Ok(()))) { self.timing.stop_grace } else { Duration::ZERO };
            if !wait_until_empty(&*tree, grace).await {
                slot.log.system(if grace.is_zero() {
                    "It cannot be asked to stop, so it was ended by force".to_owned()
                } else {
                    format!("Still running after {} s, so it was ended by force", grace.as_secs_f32())
                });
                forced = true;
            }
        } else {
            drop(stdin);
            if !wait_until_empty(&*tree, self.timing.leftover_grace).await {
                slot.log.system("The command exited but left processes running. Ending them");
            }
        }

        // Always: after this line nothing in the tree may survive.
        let killed = tree.kill();
        let all_ended = wait_until_empty(&*tree, self.timing.kill_wait).await;
        let result = match exited {
            Some(result) => Some(result),
            None => timeout(self.timing.kill_wait, child.wait()).await.ok(),
        };
        finish_reading(readers).await;

        let exit_code = result.and_then(Result::ok).filter(|_| !forced).and_then(platform::exit_code);
        let message = (!all_ended).then(|| match killed {
            Err(e) => format!("Some processes could not be ended: {e}"),
            Ok(()) => "Some processes could not be ended.".to_owned(),
        });
        if let Some(message) = &message {
            slot.log.system(message.clone());
        }
        slot.log.system(match (by_user, exit_code) {
            (true, Some(code)) => format!("Stopped (exit code {code})"),
            (true, None) => "Stopped".into(),
            (false, Some(code)) => format!("Exited with code {code}"),
            (false, None) => "Ended from outside this app".into(),
        });
        lock(&slot.stop).take();
        lock(&slot.tree).take();
        self.set_status(&slot, |s| {
            s.state = if message.is_some() || (!by_user && exit_code != Some(0)) {
                CommandState::Crashed
            } else {
                CommandState::Stopped
            };
            s.pid = None;
            s.ended_at = Some(now_ms());
            s.exit_code = exit_code;
            s.message = message;
        });
    }
}

async fn wait_until_empty(tree: &dyn ProcessTree, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        if matches!(tree.alive(), Ok(0)) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        sleep(POLL).await;
    }
}

/// The pipes close when the last process holding them ends, so this is normally
/// immediate. The limit covers a handle that leaked to an unrelated process.
async fn finish_reading(readers: Vec<JoinHandle<()>>) {
    for mut reader in readers {
        if timeout(Duration::from_secs(1), &mut reader).await.is_err() {
            reader.abort();
        }
    }
}

fn already_running() -> AppError {
    AppError::new(ErrorCode::AlreadyRunning, "This command is already running, or still starting or stopping.")
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

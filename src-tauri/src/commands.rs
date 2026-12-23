//! The only functions the UI can call. Each must also be listed in build.rs and
//! allowed in capabilities/main.json. All input is validated here.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use tauri::ipc::Channel;
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::error::{AppError, AppResult, ErrorCode};
use crate::model::{
    AppState, CommandConfig, CommandInput, FolderInspection, LogEvent, PortEntry, Preferences,
    Project, Server, ServerInput, ServiceLogEvent, ServiceStatus, Site, SiteInput, SiteStatus,
    WorkdirCheck,
};
use crate::platform::{Invocation, LaunchSpec, SystemProcesses};
use crate::process::ProcessManager;
use crate::servers::names::{HostAlias, UnitName};
use crate::servers::{hosts, Servers};
use crate::sites::Monitor;
use crate::store::Store;
use crate::{detect, ports, validate, window};

const MAX_PROJECTS: usize = 500;
const MAX_COMMANDS: usize = 200;
const MAX_SERVERS: usize = 200;
const MAX_SITES: usize = 100;
/// All of them are asked about in one command line.
const MAX_SERVICES: usize = 60;

/// The user's own SSH config file.
pub struct SshConfigPath(pub PathBuf);

/// Log streams the window is currently watching.
#[derive(Default)]
pub struct LogSubscriptions {
    next_id: AtomicU64,
    tasks: Mutex<HashMap<u64, tauri::async_runtime::JoinHandle<()>>>,
}

impl LogSubscriptions {
    fn add(&self, task: tauri::async_runtime::JoinHandle<()>) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        self.tasks.lock().unwrap_or_else(PoisonError::into_inner).insert(id, task);
        id
    }

    fn remove(&self, id: u64) {
        if let Some(task) = self.tasks.lock().unwrap_or_else(PoisonError::into_inner).remove(&id) {
            task.abort();
        }
    }

    /// The page was (re)loaded, so nobody is listening to the old streams.
    pub fn clear(&self) {
        for (_, task) in self.tasks.lock().unwrap_or_else(PoisonError::into_inner).drain() {
            task.abort();
        }
    }
}

type Manager<'a> = State<'a, Arc<ProcessManager>>;

#[tauri::command(async)]
pub fn get_state(
    store: State<'_, Store>,
    manager: Manager<'_>,
    monitor: State<'_, Arc<Monitor>>,
) -> AppResult<AppState> {
    let projects = store.projects()?;
    let sites = store.sites()?;
    // Not earlier: before this it is not certain that the settings can be read.
    monitor.begin(sites.clone());
    Ok(AppState {
        projects,
        servers: store.servers()?,
        sites,
        site_statuses: monitor.statuses(),
        statuses: manager.statuses(),
        notice: store.take_notice(),
        preferences: store.preferences()?,
    })
}

#[tauri::command]
pub async fn pick_folder(window: WebviewWindow, start_in: Option<String>) -> AppResult<Option<String>> {
    let mut dialog = window.dialog().file().set_parent(&window).set_title("Choose a folder");
    if let Some(dir) = start_in.filter(|dir| Path::new(dir).is_dir()) {
        dialog = dialog.set_directory(dir);
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    dialog.pick_folder(move |picked| {
        let _ = send.send(picked);
    });
    let Some(picked) = receive.await.ok().flatten() else { return Ok(None) };
    let path = picked.into_path().map_err(|_| AppError::invalid("That folder cannot be used."))?;
    path.into_os_string()
        .into_string()
        .map(Some)
        .map_err(|_| AppError::invalid("That folder's name contains characters that cannot be used."))
}

#[tauri::command(async)]
pub fn inspect_folder(store: State<'_, Store>, path: String) -> AppResult<FolderInspection> {
    let dir = validate::project_dir(&path)?;
    let detected = detect::package_scripts(&dir);
    Ok(FolderInspection {
        name: dir.file_name().unwrap_or(dir.as_os_str()).to_string_lossy().into_owned(),
        already_added: store.projects()?.iter().any(|p| same_dir(Path::new(&p.path), &dir)),
        has_env_file: detect::has_env_file(&dir),
        path: dir.to_string_lossy().into_owned(),
        package_manager: detected.package_manager,
        suggestions: detected.suggestions,
        warning: detected.warning,
    })
}

/// Saves a project. Never starts anything.
#[tauri::command(async)]
pub fn add_project(
    store: State<'_, Store>,
    path: String,
    name: String,
    commands: Vec<CommandInput>,
) -> AppResult<Project> {
    let dir = validate::project_dir(&path)?;
    if commands.len() > MAX_COMMANDS {
        return Err(too_many("commands"));
    }
    let project = Project {
        id: uuid::Uuid::new_v4().to_string(),
        name: validate::name(&name, "project")?,
        path: dir.to_string_lossy().into_owned(),
        // Ids are always made here, never taken from the UI.
        commands: commands
            .into_iter()
            .map(|c| validate::command(CommandInput { id: None, ..c }))
            .collect::<AppResult<_>>()?,
    };
    let already_added = || AppError::invalid("This folder has already been added.");
    // Looks at the disk, which can hang on a network drive. So it happens before
    // `update`, which locks the settings that every other command needs.
    if store.projects()?.iter().any(|p| same_dir(Path::new(&p.path), &dir)) {
        return Err(already_added());
    }
    store.update(|settings| {
        if settings.projects.len() >= MAX_PROJECTS {
            return Err(too_many("projects"));
        }
        if settings.projects.iter().any(|p| p.path == project.path) {
            return Err(already_added());
        }
        settings.projects.push(project.clone());
        Ok(project)
    })
}

#[tauri::command(async)]
pub fn rename_project(store: State<'_, Store>, project_id: String, name: String) -> AppResult<Project> {
    let name = validate::name(&name, "project")?;
    store.update(|settings| {
        let project = settings.project_mut(&project_id)?;
        project.name = name;
        Ok(project.clone())
    })
}

#[tauri::command(async)]
pub fn remove_project(store: State<'_, Store>, manager: Manager<'_>, project_id: String) -> AppResult<()> {
    let removed = store.update(|settings| {
        let project = settings.project_mut(&project_id)?.clone();
        for command in &project.commands {
            require_inactive(&manager, command)?;
        }
        settings.projects.retain(|p| p.id != project_id);
        Ok(project)
    })?;
    for command in removed.commands {
        manager.forget(&command.id);
    }
    Ok(())
}

#[tauri::command(async)]
pub fn save_command(
    store: State<'_, Store>,
    project_id: String,
    command: CommandInput,
) -> AppResult<Project> {
    let existing_id = command.id.clone();
    let command = validate::command(command)?;
    // Before `update`, for the same reason as in add_project.
    validate::workdir(&store.project(&project_id)?.path, &command.cwd)?;
    store.update(|settings| {
        let project = settings.project_mut(&project_id)?;
        match existing_id {
            Some(id) => {
                let slot = project
                    .commands
                    .iter_mut()
                    .find(|c| c.id == id)
                    .ok_or_else(|| AppError::not_found("command"))?;
                *slot = command;
            }
            None if project.commands.len() >= MAX_COMMANDS => return Err(too_many("commands")),
            None => project.commands.push(command),
        }
        Ok(project.clone())
    })
}

#[tauri::command(async)]
pub fn delete_command(
    store: State<'_, Store>,
    manager: Manager<'_>,
    project_id: String,
    command_id: String,
) -> AppResult<Project> {
    let project = store.update(|settings| {
        let project = settings.project_mut(&project_id)?;
        let index = project
            .commands
            .iter()
            .position(|c| c.id == command_id)
            .ok_or_else(|| AppError::not_found("command"))?;
        require_inactive(&manager, &project.commands[index])?;
        project.commands.remove(index);
        Ok(project.clone())
    })?;
    manager.forget(&command_id);
    Ok(project)
}

#[tauri::command(async)]
pub fn check_workdir(store: State<'_, Store>, project_id: String, cwd: String) -> AppResult<WorkdirCheck> {
    let project = store.project(&project_id)?;
    let dir = validate::workdir(&project.path, &cwd)?;
    Ok(WorkdirCheck {
        has_env_file: detect::has_env_file(&dir),
        resolved: dir.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub async fn start_command(store: State<'_, Store>, manager: Manager<'_>, command_id: String) -> AppResult<()> {
    manager.start(&command_id, launch_spec(&store, &command_id)?).await
}

#[tauri::command]
pub async fn stop_command(store: State<'_, Store>, manager: Manager<'_>, command_id: String) -> AppResult<()> {
    store.command(&command_id)?;
    manager.stop(&command_id).await;
    Ok(())
}

#[tauri::command]
pub async fn restart_command(store: State<'_, Store>, manager: Manager<'_>, command_id: String) -> AppResult<()> {
    // Checked first, so a command that cannot start again is not stopped.
    let spec = launch_spec(&store, &command_id)?;
    manager.restart(&command_id, spec).await
}

#[tauri::command(async)]
pub fn subscribe_logs(
    store: State<'_, Store>,
    manager: Manager<'_>,
    subscriptions: State<'_, LogSubscriptions>,
    command_id: String,
    channel: Channel<LogEvent>,
) -> AppResult<u64> {
    store.command(&command_id)?;
    let stream = manager.log(&command_id).stream(move |event| channel.send(event).is_ok());
    Ok(subscriptions.add(tauri::async_runtime::spawn(stream)))
}

#[tauri::command(async)]
pub fn unsubscribe_logs(subscriptions: State<'_, LogSubscriptions>, subscription_id: u64) {
    subscriptions.remove(subscription_id);
}

#[tauri::command(async)]
pub fn clear_logs(store: State<'_, Store>, manager: Manager<'_>, command_id: String) -> AppResult<()> {
    store.command(&command_id)?;
    manager.log(&command_id).clear();
    Ok(())
}

#[tauri::command(async)]
pub fn save_preferences(app: AppHandle, store: State<'_, Store>, preferences: Preferences) -> AppResult<()> {
    let is_id = |id: &String| id.len() <= 64 && !id.chars().any(char::is_control);
    let preferences = Preferences {
        project_id: preferences.project_id.filter(is_id),
        command_id: preferences.command_id.filter(is_id),
        server_id: preferences.server_id.filter(is_id),
        service_unit: preferences.service_unit.filter(|unit| UnitName::parse(unit).is_ok()),
        ..preferences
    };
    if store.preferences()? != preferences {
        store.update(|settings| {
            settings.preferences = preferences.clone();
            Ok(())
        })?;
    }
    window::apply_theme(&app, preferences.theme);
    Ok(())
}

#[tauri::command(async)]
pub fn list_ports(
    store: State<'_, Store>,
    manager: Manager<'_>,
    system: State<'_, Arc<dyn SystemProcesses>>,
) -> AppResult<Vec<PortEntry>> {
    ports::list(&**system, &manager.owners(), &store.projects()?)
}

#[tauri::command(async)]
pub fn end_port_process(
    manager: Manager<'_>,
    system: State<'_, Arc<dyn SystemProcesses>>,
    port: u16,
    pid: u32,
    identity: Option<String>,
) -> AppResult<()> {
    ports::end(&**system, &manager.owners(), port, pid, identity.as_deref())
}

#[tauri::command(async)]
pub fn list_ssh_hosts(config: State<'_, SshConfigPath>) -> Vec<String> {
    hosts::aliases(&config.0)
}

#[tauri::command(async)]
pub fn save_server(store: State<'_, Store>, server: ServerInput) -> AppResult<Server> {
    let name = validate::name(&server.name, "server")?;
    let host = HostAlias::parse(&server.host)?.as_str().to_owned();
    store.update(|settings| match server.id {
        Some(id) => {
            let saved = settings.server_mut(&id)?;
            (saved.name, saved.host) = (name, host);
            Ok(saved.clone())
        }
        None if settings.servers.len() >= MAX_SERVERS => Err(too_many("servers")),
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            let added = Server { id, name, host, services: Vec::new() };
            settings.servers.push(added.clone());
            Ok(added)
        }
    })
}

#[tauri::command(async)]
pub fn remove_server(store: State<'_, Store>, server_id: String) -> AppResult<()> {
    store.update(|settings| {
        settings.server_mut(&server_id)?;
        settings.servers.retain(|server| server.id != server_id);
        Ok(())
    })
}

#[tauri::command(async)]
pub fn add_service(store: State<'_, Store>, server_id: String, unit: String) -> AppResult<Server> {
    let unit = UnitName::parse(&unit)?.as_str().to_owned();
    store.update(|settings| {
        let server = settings.server_mut(&server_id)?;
        if server.services.contains(&unit) {
            return Err(AppError::invalid(format!("{unit} is already in the list.")));
        }
        if server.services.len() >= MAX_SERVICES {
            return Err(too_many("services"));
        }
        server.services.push(unit);
        Ok(server.clone())
    })
}

/// Only takes it off the list. Nothing happens on the server.
#[tauri::command(async)]
pub fn remove_service(store: State<'_, Store>, server_id: String, unit: String) -> AppResult<Server> {
    store.update(|settings| {
        let server = settings.server_mut(&server_id)?;
        server.services.retain(|service| *service != unit);
        Ok(server.clone())
    })
}

/// Saves a site and starts checking it.
#[tauri::command(async)]
pub fn save_site(store: State<'_, Store>, monitor: State<'_, Arc<Monitor>>, site: SiteInput) -> AppResult<Site> {
    let is_new = site.id.is_none();
    let site = validate::site(site)?;
    store.update(|settings| {
        if !is_new {
            let saved = settings.sites.iter_mut().find(|saved| saved.id == site.id);
            *saved.ok_or_else(|| AppError::not_found("site"))? = site.clone();
        } else if settings.sites.len() >= MAX_SITES {
            return Err(too_many("sites"));
        } else {
            settings.sites.push(site.clone());
        }
        Ok(())
    })?;
    monitor.watch(site.clone());
    Ok(site)
}

#[tauri::command(async)]
pub fn remove_site(store: State<'_, Store>, monitor: State<'_, Arc<Monitor>>, site_id: String) -> AppResult<()> {
    store.update(|settings| {
        settings.sites.retain(|site| site.id != site_id);
        Ok(())
    })?;
    monitor.forget(&site_id);
    Ok(())
}

#[tauri::command]
pub async fn check_site(monitor: State<'_, Arc<Monitor>>, site_id: String) -> AppResult<SiteStatus> {
    monitor.check_now(&site_id).await
}

#[tauri::command]
pub async fn server_status(
    store: State<'_, Store>,
    servers: State<'_, Arc<Servers>>,
    server_id: String,
) -> AppResult<Vec<ServiceStatus>> {
    let server = store.server(&server_id)?;
    let units = server.services.iter().map(|unit| UnitName::parse(unit)).collect::<AppResult<Vec<_>>>()?;
    servers.status(&HostAlias::parse(&server.host)?, &units).await
}

#[tauri::command]
pub async fn restart_service(
    store: State<'_, Store>,
    servers: State<'_, Arc<Servers>>,
    server_id: String,
    unit: String,
) -> AppResult<()> {
    let (host, unit) = service(&store, &server_id, &unit)?;
    servers.restart(&host, &unit).await
}

#[tauri::command(async)]
pub fn subscribe_service_logs(
    store: State<'_, Store>,
    servers: State<'_, Arc<Servers>>,
    subscriptions: State<'_, LogSubscriptions>,
    server_id: String,
    unit: String,
    live: bool,
    channel: Channel<ServiceLogEvent>,
) -> AppResult<u64> {
    let (host, unit) = service(&store, &server_id, &unit)?;
    let servers = servers.inner().clone();
    Ok(subscriptions.add(tauri::async_runtime::spawn(async move {
        servers.stream_logs(&host, &unit, live, |event| channel.send(event).is_ok()).await;
    })))
}

/// Only services that the user has added can be used, whatever the page asks for.
fn service(store: &Store, server_id: &str, unit: &str) -> AppResult<(HostAlias, UnitName)> {
    let server = store.server(server_id)?;
    if !server.services.iter().any(|service| service == unit) {
        return Err(AppError::not_found("service"));
    }
    Ok((HostAlias::parse(&server.host)?, UnitName::parse(unit)?))
}

fn launch_spec(store: &Store, command_id: &str) -> AppResult<LaunchSpec> {
    let (project, command) = store.command(command_id)?;
    let cwd = validate::workdir(&project.path, &command.cwd)?;
    // Checked again here because the settings file can be edited by hand.
    let command = validate::command(CommandInput {
        id: Some(command.id),
        name: command.name,
        command_line: command.command_line,
        cwd: command.cwd,
        use_shell: command.use_shell,
        env: command.env,
    })?;
    let invocation = if command.use_shell {
        Invocation::Shell(command.command_line)
    } else {
        let mut parts = validate::split_command_line(&command.command_line)?;
        let program = parts.remove(0);
        Invocation::Direct { program, args: parts }
    };
    Ok(LaunchSpec {
        invocation,
        cwd,
        env: command.env.into_iter().map(|var| (var.name, var.value)).collect(),
    })
}

fn require_inactive(manager: &ProcessManager, command: &CommandConfig) -> AppResult<()> {
    if manager.is_active(&command.id) {
        return Err(AppError::new(ErrorCode::StillRunning, format!("Stop \"{}\" first.", command.name)));
    }
    Ok(())
}

fn too_many(what: &str) -> AppError {
    AppError::invalid(format!("There are too many {what}."))
}

fn same_dir(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

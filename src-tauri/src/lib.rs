mod commands;
mod detect;
mod error;
mod notify;
mod ports;
mod servers;
mod sites;
mod store;
mod tray;
mod validate;
mod window;

pub mod model;
pub mod platform;
pub mod process;

use std::sync::Arc;

use tauri::{Emitter, Manager};
use tauri_plugin_window_state::StateFlags;
use tokio::sync::Notify;

use commands::{LogSubscriptions, SshConfigPath};
use process::{ProcessManager, Timing};
use servers::Servers;
use sites::{Listeners, Monitor};
use store::Store;
use window::WindowState;

pub fn run() {
    tauri::Builder::default()
        // Two copies would overwrite each other's settings and could start the
        // same command twice. Must be the first plugin.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| window::show(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            // Not whether it was visible: the app must never start hidden.
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
                .with_filename("window.json")
                .build(),
        )
        .manage(LogSubscriptions::default())
        .manage(WindowState::default())
        .manage(platform::system_processes())
        .setup(|app| {
            let app = app.handle();
            let data_dir = app.path().app_data_dir()?;
            app.manage(Store::new(&data_dir));
            let status_changed = Arc::new(Notify::new());
            let (emitter, notify) = (app.clone(), status_changed.clone());
            app.manage(site_monitor(app, status_changed.clone()));
            let platform = platform::current(std::env::current_exe()?);
            let user_config = ssh_config(app)?;
            let includes = [user_config.clone()].into_iter().chain(platform::system_ssh_config()).collect();
            app.manage(SshConfigPath(user_config));
            app.manage(Arc::new(Servers::new(platform.clone(), data_dir, includes)));
            app.manage(ProcessManager::new(
                platform,
                Timing::default(),
                Box::new(move |status| {
                    let _ = emitter.emit_to(window::MAIN, "command-status", status);
                    notify.notify_one();
                }),
            ));
            if let Err(e) = tray::create(app, status_changed) {
                // Not worth failing for. Closing the window then always quits.
                eprintln!("no tray icon: {e}");
            }
            window::create(app)
        })
        .on_window_event(window::on_event)
        .invoke_handler(tauri::generate_handler![
            commands::get_state,
            commands::pick_folder,
            commands::inspect_folder,
            commands::add_project,
            commands::rename_project,
            commands::remove_project,
            commands::save_command,
            commands::delete_command,
            commands::check_workdir,
            commands::start_command,
            commands::stop_command,
            commands::restart_command,
            commands::subscribe_logs,
            commands::unsubscribe_logs,
            commands::clear_logs,
            commands::save_preferences,
            commands::list_ports,
            commands::end_port_process,
            commands::list_ssh_hosts,
            commands::save_server,
            commands::remove_server,
            commands::add_service,
            commands::remove_service,
            commands::server_status,
            commands::restart_service,
            commands::subscribe_service_logs,
            commands::save_site,
            commands::remove_site,
            commands::check_site,
        ])
        .run(tauri::generate_context!())
        .expect("the app could not start");
}

fn site_monitor(app: &tauri::AppHandle, status_changed: Arc<Notify>) -> Arc<Monitor> {
    let user_agent = format!("{}/{}", window::app_name(app).replace(' ', "-"), app.package_info().version);
    let (emitter, news) = (app.clone(), notify::start(app));
    let listeners = Listeners {
        status: Box::new(move |status| {
            let _ = emitter.emit_to(window::MAIN, "site-status", status);
            status_changed.notify_one();
        }),
        change: Box::new(move |change| {
            let _ = news.send(change);
        }),
    };
    Monitor::new(&user_agent, Box::new(platform::connectivity), sites::Timing::default(), listeners)
}

fn ssh_config(app: &tauri::AppHandle) -> tauri::Result<std::path::PathBuf> {
    // For testing the whole app without touching the real config. Not compiled
    // into normal builds.
    #[cfg(feature = "test-ssh-config")]
    if let Some(path) = std::env::var_os("TEST_SSH_CONFIG") {
        return Ok(path.into());
    }
    Ok(app.path().home_dir()?.join(".ssh").join("config"))
}

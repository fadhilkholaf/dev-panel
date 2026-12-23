//! The icon in the notification area.

use std::sync::Arc;
use std::time::Duration;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};
use tokio::sync::Notify;

use crate::model::{CommandState, CommandStatus, SiteState};
use crate::process::ProcessManager;
use crate::sites::Monitor;
use crate::window;

const ID: &str = "main";
/// Several commands often change at once, such as when all are stopped.
const UPDATE_DELAY: Duration = Duration::from_millis(200);

/// Creates the icon. `changed` is notified whenever a command
/// or a site changes state.
pub fn create(app: &AppHandle, changed: Arc<Notify>) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", format!("Open {}", window::app_name(app)), true, None::<&str>)?;
    let stop_all = MenuItem::with_id(app, "stop-all", "Stop all commands", false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &stop_all, &separator, &quit])?;

    let mut tray = TrayIconBuilder::with_id(ID)
        .tooltip(window::app_name(app))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => window::show(app),
            "stop-all" => {
                let manager = app.state::<Arc<ProcessManager>>().inner().clone();
                tauri::async_runtime::spawn(async move { manager.stop_all().await });
            }
            "quit" => window::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                window::show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    tauri::async_runtime::spawn(keep_updated(app.clone(), stop_all, changed));
    Ok(())
}

/// Without the icon a hidden window could not be brought back.
pub fn exists(app: &AppHandle) -> bool {
    app.tray_by_id(ID).is_some()
}

async fn keep_updated(app: AppHandle, stop_all: MenuItem<Wry>, changed: Arc<Notify>) {
    loop {
        changed.notified().await;
        tokio::time::sleep(UPDATE_DELAY).await;
        let statuses = app.state::<Arc<ProcessManager>>().statuses();
        let sites = app.state::<Arc<Monitor>>().statuses();
        let down = sites.iter().filter(|site| site.state == SiteState::Down).count();
        if let Some(tray) = app.tray_by_id(ID) {
            let _ = tray.set_tooltip(Some(tooltip(&window::app_name(&app), &statuses, down)));
        }
        let _ = stop_all.set_enabled(statuses.iter().any(|s| s.state.is_active()));
    }
}

fn tooltip(name: &str, statuses: &[CommandStatus], sites_down: usize) -> String {
    let running = statuses.iter().filter(|s| s.state.is_active()).count();
    let crashed = statuses.iter().filter(|s| s.state == CommandState::Crashed).count();
    let counts: Vec<String> = [
        (running, "running"),
        (crashed, "crashed"),
        (sites_down, if sites_down == 1 { "site down" } else { "sites down" }),
    ]
        .into_iter()
        .filter(|&(count, _)| count > 0)
        .map(|(count, what)| format!("{count} {what}"))
        .collect();
    if counts.is_empty() { name.to_owned() } else { format!("{name}: {}", counts.join(", ")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tooltip_counts_running_and_crashed_commands() {
        let status = |state| CommandStatus {
            command_id: String::new(),
            state,
            pid: None,
            started_at: None,
            ended_at: None,
            exit_code: None,
            message: None,
            revision: 0,
        };
        use CommandState::*;
        assert_eq!(tooltip("App", &[], 0), "App");
        assert_eq!(tooltip("App", &[status(Stopped)], 0), "App");
        let some = [status(Running), status(Starting), status(Crashed)];
        assert_eq!(tooltip("App", &some, 0), "App: 2 running, 1 crashed");
        assert_eq!(tooltip("App", &[status(Running)], 1), "App: 1 running, 1 site down");
        assert_eq!(tooltip("App", &[], 2), "App: 2 sites down");
    }
}

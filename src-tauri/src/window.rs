//! The main window: showing, hiding, theme, and what closing it does.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::commands::LogSubscriptions;
use crate::model::Theme;
use crate::process::ProcessManager;
use crate::store::Store;
use crate::tray;

pub const MAIN: &str = "main";

#[derive(Default)]
pub struct WindowState {
    page_hidden: AtomicBool,
    /// Set while the quit question is open or the app is already stopping
    /// things, so asking to quit again does not ask twice.
    quitting: AtomicBool,
}

/// Opens the window with its remembered size, position and theme.
pub fn create(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let config = app.config();
    let window = config.app.windows.first().ok_or("tauri.conf.json defines no window")?;
    let theme = app.state::<Store>().preferences().unwrap_or_default().theme;
    apply_theme(app, theme);
    let window = WebviewWindowBuilder::from_config(app, window)?
        .title(app_name(app))
        // No theme here: the window would then ignore later changes.
        .on_navigation(is_own_page)
        .on_page_load(|window, payload| {
            if payload.event() == PageLoadEvent::Started {
                window.state::<LogSubscriptions>().clear();
            }
        })
        .build()?;
    // Created hidden, so that it does not jump to its remembered place.
    window.show()?;
    Ok(())
}

pub fn app_name(app: &AppHandle) -> String {
    app.config().product_name.clone().unwrap_or_default()
}

/// The window only ever shows this app. Nothing can navigate it elsewhere.
fn is_own_page(url: &tauri::Url) -> bool {
    let host = url.host_str().unwrap_or_default();
    host == "tauri.localhost"
        || url.scheme() == "tauri"
        || (tauri::is_dev() && host == "127.0.0.1" && url.port() == Some(1420))
}

/// For the title bar and native dialogs. The page follows its own setting.
pub fn apply_theme(app: &AppHandle, theme: Theme) {
    app.set_theme(native_theme(theme));
}

fn native_theme(theme: Theme) -> Option<tauri::Theme> {
    match theme {
        Theme::System => None,
        Theme::Light => Some(tauri::Theme::Light),
        Theme::Dark => Some(tauri::Theme::Dark),
    }
}

pub fn on_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            let close_to_tray = app.state::<Store>().preferences().is_ok_and(|p| p.close_to_tray);
            if close_to_tray && tray::exists(app) {
                api.prevent_close();
                hide_to_tray(app);
            } else if window.is_minimized().unwrap_or(false) {
                api.prevent_close();
                quit(app);
            } else if !may_quit(app) {
                api.prevent_close();
            }
        }
        WindowEvent::Resized(_) => {
            if let Ok(minimized) = window.is_minimized() {
                set_page_hidden(app, minimized || !window.is_visible().unwrap_or(true));
            }
        }
        _ => {}
    }
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN)
}

pub fn show(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        let _ = window.show();
        let _ = window.unminimize();
        set_page_hidden(app, false);
        let _ = window.set_focus();
        // Windows moved the focus when the window appeared, but the page was
        // still hidden then. Without this, shortcuts need a click first.
        let page: &tauri::Webview = window.as_ref();
        let _ = page.set_focus();
    }
}

fn hide_to_tray(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        let _ = window.hide();
        set_page_hidden(app, true);
    }
}

/// WebView2 does not notice that its window is minimized or hidden: the page
/// would stay "visible" and keep drawing logs nobody sees. Hiding it makes the
/// UI drop its log stream and timers until the window is back.
fn set_page_hidden(app: &AppHandle, hidden: bool) {
    if app.state::<WindowState>().page_hidden.swap(hidden, Ordering::SeqCst) == hidden {
        return;
    }
    if let Some(window) = main_window(app) {
        let page: &tauri::Webview = window.as_ref();
        let _ = if hidden { page.hide() } else { page.show() };
    }
}

pub fn quit(app: &AppHandle) {
    if may_quit(app) {
        exit(app);
    }
}

fn exit(app: &AppHandle) {
    // A minimized window does not know whether it is maximized, and that is
    // remembered on exit.
    if let Some(window) = main_window(app).filter(|w| w.is_minimized().unwrap_or(false)) {
        let _ = window.unminimize();
    }
    app.exit(0);
}

/// True if nothing is running, so the app may quit now. Otherwise asks first; if
/// the answer is yes, stops everything and then quits. The question is a native
/// dialog so that it works even if the page does not respond.
fn may_quit(app: &AppHandle) -> bool {
    let manager = app.state::<Arc<ProcessManager>>().inner().clone();
    let running = running_names(app, &manager);
    if running.is_empty() {
        return true;
    }
    if app.state::<WindowState>().quitting.swap(true, Ordering::SeqCst) {
        return false;
    }
    let count = running.len();
    let mut list: Vec<String> = running.into_iter().take(8).map(|name| format!("  - {name}")).collect();
    if count > list.len() {
        list.push(format!("  and {} more", count - list.len()));
    }
    let mut dialog = app
        .dialog()
        .message(format!("Still running:\n{}\n\nStop and quit?", list.join("\n")))
        .title("Commands are still running")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Stop and quit".into(), "Cancel".into()));
    // Quitting from the tray while the window is hidden: a dialog that belongs
    // to a hidden window would be hidden as well.
    if let Some(window) = main_window(app).filter(|w| w.is_visible().unwrap_or(false)) {
        dialog = dialog.parent(&window);
    }
    let app = app.clone();
    dialog.show(move |confirmed| {
        if !confirmed {
            app.state::<WindowState>().quitting.store(false, Ordering::SeqCst);
            return;
        }
        tauri::async_runtime::spawn(async move {
            manager.shut_down().await;
            exit(&app);
        });
    });
    false
}

fn running_names(app: &AppHandle, manager: &ProcessManager) -> Vec<String> {
    let store = app.state::<Store>();
    manager
        .statuses()
        .into_iter()
        .filter(|status| status.state.is_active())
        .map(|status| match store.command(&status.command_id) {
            Ok((project, command)) => format!("{}: {}", project.name, command.name),
            Err(_) => "A command".into(),
        })
        .collect()
}

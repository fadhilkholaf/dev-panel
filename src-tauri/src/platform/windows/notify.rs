use tauri_winrt_notification::Toast;

use crate::platform::Notification;

pub fn notify(notification: &Notification, on_click: Box<dyn Fn() + Send>) -> Result<(), String> {
    let Notification { app_id, app_name, title, body } = notification;
    // Windows drops notifications of apps it does not know, without an error. It
    // knows an app by the shortcut that the installer creates.
    let toast = if is_installed() {
        Toast::new(app_id).title(title)
    } else {
        Toast::new(Toast::POWERSHELL_APP_ID).title(&format!("{app_name}: {title}"))
    };
    toast
        .text1(body)
        .on_activated(move |_| {
            on_click();
            Ok(())
        })
        .show()
        .map_err(|e| e.to_string())
}

/// The installer puts its uninstaller next to the program.
fn is_installed() -> bool {
    std::env::current_exe().is_ok_and(|exe| exe.with_file_name("uninstall.exe").is_file())
}

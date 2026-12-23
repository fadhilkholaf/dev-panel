// Without this, Windows opens a console window next to a release build.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = app_lib::platform::run_helper() {
        std::process::exit(code);
    }
    app_lib::run();
}

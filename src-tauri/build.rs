fn main() {
    // Listing the commands here makes each one need an explicit permission in
    // capabilities/main.json. Without this, every command would be callable.
    let manifest = tauri_build::AppManifest::new().commands(&[
        "get_state",
        "pick_folder",
        "inspect_folder",
        "add_project",
        "rename_project",
        "remove_project",
        "save_command",
        "delete_command",
        "check_workdir",
        "start_command",
        "stop_command",
        "restart_command",
        "subscribe_logs",
        "unsubscribe_logs",
        "clear_logs",
        "save_preferences",
        "list_ports",
        "end_port_process",
        "list_ssh_hosts",
        "save_server",
        "remove_server",
        "add_service",
        "remove_service",
        "server_status",
        "restart_service",
        "subscribe_service_logs",
        "save_site",
        "remove_site",
        "check_site",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run the Tauri build script");
}

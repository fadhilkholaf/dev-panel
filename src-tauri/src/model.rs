//! Types shared with the UI. Mirrored in src/lib/types.ts.

use serde::{Deserialize, Serialize};

use crate::error::AppError;

// No Debug here: values may be sensitive and must not end up in a log by accident.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvVar {
    pub name: String,
    pub value: String,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandConfig {
    pub id: String,
    pub name: String,
    pub command_line: String,
    /// Empty means the project folder. Relative paths resolve against it.
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub use_shell: bool,
    #[serde(default)]
    pub env: Vec<EnvVar>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandInput {
    pub id: Option<String>,
    pub name: String,
    pub command_line: String,
    pub cwd: String,
    pub use_shell: bool,
    pub env: Vec<EnvVar>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub commands: Vec<CommandConfig>,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tab {
    #[default]
    Projects,
    Ports,
    Servers,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Preferences {
    pub theme: Theme,
    pub close_to_tray: bool,
    pub log_wrap: bool,
    pub log_time: bool,
    pub tab: Tab,
    pub project_id: Option<String>,
    pub command_id: Option<String>,
    pub server_id: Option<String>,
    pub service_unit: Option<String>,
    /// The Servers tab shows the site checks.
    pub sites_open: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Server {
    pub id: String,
    pub name: String,
    /// See `HostAlias`. Checked again before use, since the file can be edited.
    pub host: String,
    /// Full unit names. See `UnitName`.
    #[serde(default)]
    pub services: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ServerInput {
    pub id: Option<String>,
    pub name: String,
    pub host: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Site {
    pub id: String,
    pub name: String,
    /// See `validate::site_url`.
    pub url: String,
    /// From the end of one check to the start of the next.
    pub interval_secs: u32,
    pub timeout_secs: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteInput {
    pub id: Option<String>,
    /// Empty = the host name.
    pub name: String,
    pub url: String,
    pub interval_secs: u32,
    pub timeout_secs: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SiteState {
    /// Nothing is known yet.
    Checking,
    Up,
    Down,
    /// This computer has no connection, so nothing can be said about the site.
    Offline,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteStatus {
    pub site_id: String,
    pub state: SiteState,
    /// When it was last found to have gone up or down.
    pub since: Option<u64>,
    /// The last check failed. `state` stays until a second one fails too.
    pub confirming: bool,
    pub checked_at: Option<u64>,
    pub http_status: Option<u16>,
    pub response_ms: Option<u32>,
    /// Why the last check failed.
    pub message: Option<String>,
    pub revision: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceState {
    Active,
    Inactive,
    Failed,
    Activating,
    Deactivating,
    Reloading,
    NotFound,
    Masked,
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatus {
    pub unit: String,
    pub state: ServiceState,
    pub sub_state: String,
    pub description: String,
    pub since: Option<String>,
    pub main_pid: Option<u32>,
    pub restarts: Option<u32>,
    pub result: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortEntry {
    pub port: u16,
    pub addresses: Vec<String>,
    pub pid: u32,
    pub process_name: String,
    pub path: Option<String>,
    /// A string because it does not fit in a JavaScript number.
    pub identity: Option<String>,
    pub owner: Option<PortOwner>,
    pub blocked: Option<Blocked>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortOwner {
    pub project_id: String,
    pub project_name: String,
    pub command_id: String,
    pub command_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Blocked {
    pub reason: BlockedReason,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BlockedReason {
    System,
    ThisApp,
    NoAccess,
    /// The process is gone, but one it started still holds the port.
    Ended,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CommandState {
    Stopped,
    Starting,
    Running,
    Stopping,
    Crashed,
}

impl CommandState {
    /// True while processes may exist for this command.
    pub fn is_active(self) -> bool {
        matches!(self, Self::Starting | Self::Running | Self::Stopping)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandStatus {
    pub command_id: String,
    pub state: CommandState,
    pub pid: Option<u32>,
    pub started_at: Option<u64>,
    pub ended_at: Option<u64>,
    pub exit_code: Option<i32>,
    pub message: Option<String>,
    pub revision: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppState {
    pub projects: Vec<Project>,
    pub servers: Vec<Server>,
    pub sites: Vec<Site>,
    pub site_statuses: Vec<SiteStatus>,
    pub statuses: Vec<CommandStatus>,
    pub notice: Option<String>,
    pub preferences: Preferences,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptSuggestion {
    pub name: String,
    pub command_line: String,
    pub script: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderInspection {
    pub path: String,
    pub name: String,
    pub package_manager: Option<String>,
    pub suggestions: Vec<ScriptSuggestion>,
    pub has_env_file: bool,
    pub already_added: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkdirCheck {
    pub resolved: String,
    pub has_env_file: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LogStream {
    Stdout,
    Stderr,
    /// Written by this app, not by the command.
    System,
}

#[derive(Debug, Clone, Serialize)]
pub struct LogLine {
    pub seq: u64,
    pub time: u64,
    pub stream: LogStream,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum LogEvent {
    Snapshot { lines: Vec<LogLine>, capacity: usize },
    Lines { lines: Vec<LogLine>, skipped: u64 },
    Cleared,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum ServiceLogEvent {
    Log(LogEvent),
    Progress(LogProgress),
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename = "state")]
pub struct LogProgress {
    /// "connecting", "live", "done" or "failed".
    pub state: &'static str,
    pub error: Option<AppError>,
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

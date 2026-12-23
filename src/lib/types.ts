// Mirrors the serde types in src-tauri/src/model.rs. Keep the two in step.

export type CommandState = "stopped" | "starting" | "running" | "stopping" | "crashed";

export interface EnvVar {
  name: string;
  value: string;
}

export interface CommandConfig {
  id: string;
  name: string;
  commandLine: string;
  /** Empty = the project folder. Relative paths resolve against the project folder. */
  cwd: string;
  /** Run through cmd.exe, so &&, pipes and redirects work. */
  useShell: boolean;
  env: EnvVar[];
}

/** `id: null` creates a command; otherwise the command with that id is updated. */
export type CommandInput = Omit<CommandConfig, "id"> & { id: string | null };

export interface Project {
  id: string;
  name: string;
  path: string;
  commands: CommandConfig[];
}

export interface CommandStatus {
  commandId: string;
  state: CommandState;
  pid: number | null;
  /** Epoch milliseconds. */
  startedAt: number | null;
  /** Epoch milliseconds. Set once the run has ended. */
  endedAt: number | null;
  /** Null while running, if it never started, or if it had to be force-stopped. */
  exitCode: number | null;
  /** Human-readable detail, e.g. why it could not start. */
  message: string | null;
  /** Increases with every change across all commands. Ignore a status older than the one you hold. */
  revision: number;
}

export type Theme = "system" | "light" | "dark";
export type Tab = "projects" | "ports" | "servers";

/** Remembered between launches. Window size and position are handled by Rust. */
export interface Preferences {
  theme: Theme;
  /** Closing the window keeps the app and its commands running in the tray. */
  closeToTray: boolean;
  logWrap: boolean;
  logTime: boolean;
  tab: Tab;
  /** Last selection. The project or command may no longer exist. */
  projectId: string | null;
  commandId: string | null;
  serverId: string | null;
  /** The selected service of that server. */
  serviceUnit: string | null;
  /** The Servers tab shows the site checks instead of a server. */
  sitesOpen: boolean;
}

export interface AppState {
  projects: Project[];
  servers: Server[];
  sites: Site[];
  /** One entry per site. */
  siteStatuses: SiteStatus[];
  /** One entry per command that has been started since the app opened. Missing = stopped. */
  statuses: CommandStatus[];
  /** Shown once, e.g. when the settings file was damaged and had to be set aside. */
  notice: string | null;
  preferences: Preferences;
}

export interface ScriptSuggestion {
  name: string;
  commandLine: string;
  /** What the script runs, from package.json. Untrusted text, for display only. */
  script: string;
}

export interface FolderInspection {
  path: string;
  name: string;
  packageManager: string | null;
  suggestions: ScriptSuggestion[];
  hasEnvFile: boolean;
  alreadyAdded: boolean;
  /** E.g. package.json exists but could not be read. */
  warning: string | null;
}

/** A folder that commands can run in. An unusable one rejects the call instead. */
export interface WorkdirCheck {
  resolved: string;
  hasEnvFile: boolean;
}

/** One process listening on one TCP port. */
export interface PortEntry {
  port: number;
  /** E.g. "127.0.0.1", "0.0.0.0", "::1", "::". At least one. */
  addresses: string[];
  pid: number;
  /** Untrusted text, for display only. E.g. "node.exe". */
  processName: string;
  /** Full path of the program, if Windows reveals it. */
  path: string | null;
  /** Opaque. Identifies the process beyond its PID; pass it back to endPortProcess. */
  identity: string | null;
  /** Set if one of your commands started this process. Stop it with stopCommand. */
  owner: { projectId: string; projectName: string; commandId: string; commandName: string } | null;
  /**
   * Set if it cannot be stopped from here. `message` says why, for the user. "ended": the process
   * is gone, but one that it started still holds the port.
   */
  blocked: { reason: "system" | "this_app" | "no_access" | "ended"; message: string } | null;
}

export interface Server {
  id: string;
  name: string;
  /** A Host alias from the user's SSH config, or a plain host name. Never "user@host". */
  host: string;
  /** Full unit names, e.g. "nginx.service". Unique within the server. */
  services: string[];
}

/** `id: null` adds a server; otherwise the server with that id is updated. */
export interface ServerInput {
  id: string | null;
  name: string;
  host: string;
}

/** A web address that is checked at regular intervals while the app runs. */
export interface Site {
  id: string;
  name: string;
  /** Always http or https, without a user name or password. */
  url: string;
  intervalSecs: number;
  timeoutSecs: number;
}

/**
 * `id: null` adds a site; otherwise the site with that id is updated. An empty name becomes the
 * host name.
 */
export type SiteInput = Omit<Site, "id"> & { id: string | null };

export type SiteState =
  /** Nothing is known yet. */
  | "checking"
  | "up"
  | "down"
  /** This computer has no connection, so nothing can be said about the site. */
  | "offline";

export interface SiteStatus {
  siteId: string;
  state: SiteState;
  /** When it was last found to have gone up or down. Epoch milliseconds. */
  since: number | null;
  /** The last check failed. `state` stays until a second one fails too. */
  confirming: boolean;
  checkedAt: number | null;
  /** Null if there was no answer. */
  httpStatus: number | null;
  responseMs: number | null;
  /** Why the last check failed. */
  message: string | null;
  /** Increases with every change across all sites. Ignore a status older than the one you hold. */
  revision: number;
}

export type ServiceState =
  | "active"
  | "inactive"
  | "failed"
  | "activating"
  | "deactivating"
  | "reloading"
  /** The server has no such unit. */
  | "not_found"
  /** Disabled so firmly that it cannot be started. */
  | "masked"
  | "unknown";

/** What systemd reports about one service. All text comes from the server: untrusted, display only. */
export interface ServiceStatus {
  /** The name as in `Server.services`. */
  unit: string;
  state: ServiceState;
  /** E.g. "running", "exited", "auto-restart". */
  subState: string;
  description: string;
  /** When it became active, in the server's own format and time zone. */
  since: string | null;
  mainPid: number | null;
  /** Automatic restarts by systemd since it was last started by hand. */
  restarts: number | null;
  /** Why it failed, e.g. "exit-code", "oom-kill". Null if it did not. */
  result: string | null;
}

export type LogStream = "stdout" | "stderr" | "system";

export interface LogLine {
  /** Increases by one per line within a command and never resets while the app is open. */
  seq: number;
  /** Epoch milliseconds. */
  time: number;
  stream: LogStream;
  /** Raw, untrusted text. May contain ANSI escapes. Never contains a newline. */
  text: string;
}

export type LogEvent =
  /** Replaces everything shown. Always the first message on a subscription. */
  | { type: "snapshot"; lines: LogLine[]; capacity: number }
  /** Appends. `skipped` lines were dropped before these because output was too fast to show. */
  | { type: "lines"; lines: LogLine[]; skipped: number }
  | { type: "cleared" };

/** Messages while watching a service's journal. `seq` starts again with each subscription. */
export type ServiceLogEvent =
  | LogEvent
  /**
   * "connecting" comes before everything else, even the snapshot. "live": connected and following. "done": all recent lines were read.
   * "failed": the connection could not be made or was lost; `error` says why. After "done" and
   * "failed" nothing more follows, so subscribe again to retry.
   */
  | { type: "state"; state: "connecting" | "live" | "done"; error: null }
  | { type: "state"; state: "failed"; error: AppError };

/** What every rejected command call contains. */
export interface AppError {
  code:
    | "invalid_input"
    | "not_found"
    | "already_running"
    | "still_running"
    | "shutting_down"
    | "storage"
    /** The PID now belongs to a different process. */
    | "process_changed"
    | "access_denied"
    | "protected"
    /** The server's host key is not in known_hosts. Never accepted from here. */
    | "host_key_unknown"
    /** The host key differs from the known one. Possibly an attack. */
    | "host_key_changed"
    /** The server accepted none of the user's keys. */
    | "ssh_auth"
    | "unreachable"
    /** Any other problem with ssh or its configuration. */
    | "ssh"
    /** The server answered, but the command failed there. */
    | "remote"
    /** Neither the user nor non-interactive sudo may restart it. `example` is a sudoers rule. */
    | "sudo_refused"
    /** The connection was lost or took too long, so it is not known whether the restart happened. */
    | "unconfirmed"
    | "internal";
  message: string;
  /** What ssh or the server said, word for word. Untrusted, may have several lines. */
  detail?: string;
  /** Text to copy, e.g. a sudoers rule. */
  example?: string;
}

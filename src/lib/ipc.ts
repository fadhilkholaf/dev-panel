// The only place the UI talks to Rust. Each function maps to one command in
// src-tauri/src/commands.rs that is allowed in capabilities/main.json.
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  AppError,
  AppState,
  CommandInput,
  CommandStatus,
  FolderInspection,
  LogEvent,
  PortEntry,
  Preferences,
  Project,
  Server,
  ServerInput,
  ServiceLogEvent,
  ServiceStatus,
  Site,
  SiteInput,
  SiteStatus,
  WorkdirCheck,
} from "./types";

export const getState = () => invoke<AppState>("get_state");

/** Opens the native folder picker. Resolves to null if cancelled. */
export const pickFolder = (startIn: string | null = null) =>
  invoke<string | null>("pick_folder", { startIn });

export const inspectFolder = (path: string) =>
  invoke<FolderInspection>("inspect_folder", { path });

export const addProject = (path: string, name: string, commands: CommandInput[]) =>
  invoke<Project>("add_project", { path, name, commands });

export const renameProject = (projectId: string, name: string) =>
  invoke<Project>("rename_project", { projectId, name });

/** Rejects with `still_running` while any of its commands is active. */
export const removeProject = (projectId: string) =>
  invoke<void>("remove_project", { projectId });

/** Edits to a running command apply from its next start. */
export const saveCommand = (projectId: string, command: CommandInput) =>
  invoke<Project>("save_command", { projectId, command });

/** Rejects with `still_running` while the command is active. */
export const deleteCommand = (projectId: string, commandId: string) =>
  invoke<Project>("delete_command", { projectId, commandId });

export const checkWorkdir = (projectId: string, cwd: string) =>
  invoke<WorkdirCheck>("check_workdir", { projectId, cwd });

export const startCommand = (commandId: string) => invoke<void>("start_command", { commandId });
/** Resolves once the whole process tree has ended. */
export const stopCommand = (commandId: string) => invoke<void>("stop_command", { commandId });
export const restartCommand = (commandId: string) =>
  invoke<void>("restart_command", { commandId });

export const clearLogs = (commandId: string) => invoke<void>("clear_logs", { commandId });

/** Saves all preferences at once and applies the theme to the window frame. */
export const savePreferences = (preferences: Preferences) =>
  invoke<void>("save_preferences", { preferences });

/** Sorted by port. */
export const listPorts = () => invoke<PortEntry[]>("list_ports");

/**
 * Ends a process this app did not start, at once and without a chance to clean up, so ask first.
 * Rejects if the process is gone (`not_found`), if its PID now belongs to another process
 * (`process_changed`), or if it is not allowed (`access_denied`, `protected`).
 */
export const endPortProcess = (entry: Pick<PortEntry, "port" | "pid" | "identity">) =>
  invoke<void>("end_port_process", { port: entry.port, pid: entry.pid, identity: entry.identity });

/** Aliases from the user's SSH config, as suggestions. Empty if there are none. */
export const listSshHosts = () => invoke<string[]>("list_ssh_hosts");

/** Only saves. Does not connect. */
export const saveServer = (server: ServerInput) => invoke<Server>("save_server", { server });
export const removeServer = (serverId: string) => invoke<void>("remove_server", { serverId });
/** `.service` is added to the name if it is missing. Only saves. */
export const addService = (serverId: string, unit: string) =>
  invoke<Server>("add_service", { serverId, unit });
export const removeService = (serverId: string, unit: string) =>
  invoke<Server>("remove_service", { serverId, unit });

/** Connects. One entry per service of the server, in the same order. Takes up to 30 seconds. */
export const serverStatus = (serverId: string) =>
  invoke<ServiceStatus[]>("server_status", { serverId });

/**
 * Restarts a service on the server, so always ask first. Resolves once systemd is done, which can
 * take minutes. Rejects with `already_running` while that service is still being restarted.
 */
export const restartService = (serverId: string, unit: string) =>
  invoke<void>("restart_service", { serverId, unit });

/** Saves a site and checks it at once. */
export const saveSite = (site: SiteInput) => invoke<Site>("save_site", { site });
export const removeSite = (siteId: string) => invoke<void>("remove_site", { siteId });
/** Resolves when the result is there, which can take as long as the site's timeout. */
export const checkSite = (siteId: string) => invoke<SiteStatus>("check_site", { siteId });

export const onSiteStatus = (handler: (status: SiteStatus) => void) =>
  listen<SiteStatus>("site-status", (event) => handler(event.payload));

/** The user clicked a notification about a site. */
export const onOpenSites = (handler: () => void) => listen("open-sites", handler);

export const onCommandStatus = (handler: (status: CommandStatus) => void) =>
  listen<CommandStatus>("command-status", (event) => handler(event.payload));

/** Streams one command's logs until the returned function is called. */
export const subscribeLogs = (
  commandId: string,
  onEvent: (event: LogEvent) => void,
  onError: (error: AppError) => void,
) => subscribe("subscribe_logs", { commandId }, onEvent, onError);

/**
 * Connects and reads the last 500 journal lines of a service, then keeps following if `live`.
 * The connection ends when the returned function is called.
 */
export const subscribeServiceLogs = (
  serverId: string,
  unit: string,
  live: boolean,
  onEvent: (event: ServiceLogEvent) => void,
  onError: (error: AppError) => void,
) => subscribe("subscribe_service_logs", { serverId, unit, live }, onEvent, onError);

function subscribe<Event>(
  command: string,
  args: Record<string, unknown>,
  onEvent: (event: Event) => void,
  onError: (error: AppError) => void,
): () => void {
  let active = true;
  const channel = new Channel<Event>((event) => {
    if (active) onEvent(event);
  });
  const subscription = invoke<number>(command, { ...args, channel });
  subscription.catch((error: unknown) => {
    if (active) onError(toAppError(error));
  });
  return () => {
    active = false;
    subscription
      .then((subscriptionId) => invoke("unsubscribe_logs", { subscriptionId }))
      .catch(() => {});
  };
}

export function toAppError(error: unknown): AppError {
  if (typeof error === "object" && error !== null && "message" in error && "code" in error) {
    return error as AppError;
  }
  return { code: "internal", message: typeof error === "string" ? error : "Something went wrong." };
}

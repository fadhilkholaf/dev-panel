// Pure decisions about projects, commands and statuses. No React, no IPC.
import { foldCase } from "../lib/logBuffer";
import { plural } from "../lib/format";
import type { CommandState, CommandStatus, Preferences, Project } from "../lib/types";

export type Statuses = ReadonlyMap<string, CommandStatus>;
export type CommandAction = "start" | "stop" | "restart";

/** Keeps the newer status per command. Returns the same map when nothing changed. */
export function mergeStatuses(current: Statuses, incoming: readonly CommandStatus[]): Statuses {
  let next: Map<string, CommandStatus> | null = null;
  for (const status of incoming) {
    const held = (next ?? current).get(status.commandId);
    if (held && held.revision >= status.revision) continue;
    next ??= new Map(current);
    next.set(status.commandId, status);
  }
  return next ?? current;
}

export const stateOf = (status: CommandStatus | undefined): CommandState =>
  status?.state ?? "stopped";

export const isActive = (state: CommandState) => state !== "stopped" && state !== "crashed";

export function canRun(action: CommandAction, state: CommandState): boolean {
  switch (action) {
    case "start":
      return state === "stopped" || state === "crashed";
    case "stop":
      return state === "starting" || state === "running";
    case "restart":
      return state === "running" || state === "crashed";
  }
}

export const activeCount = (project: Project, statuses: Statuses) =>
  project.commands.filter((command) => isActive(stateOf(statuses.get(command.id)))).length;

/** "2 running, 1 crashed", or the number of commands when nothing is going on. */
export function summarize(project: Project, statuses: Statuses): string {
  const states = project.commands.map((command) => stateOf(statuses.get(command.id)));
  const count = (state: CommandState) => states.filter((item) => item === state).length;
  const parts = (["running", "starting", "stopping", "crashed"] as const)
    .map((state) => ({ state, total: count(state) }))
    .filter(({ total }) => total > 0)
    .map(({ state, total }) => `${total} ${state}`);
  if (parts.length > 0) return parts.join(", ");
  return states.length === 0 ? "No commands" : plural(states.length, "command");
}

/** The command to show when a project opens: the last one viewed, else an active one, else the first. */
export function pickCommand(
  project: Project,
  statuses: Statuses,
  remembered: string | undefined,
): string | null {
  const { commands } = project;
  if (commands.some((command) => command.id === remembered)) return remembered ?? null;
  const active = commands.find((command) => isActive(stateOf(statuses.get(command.id))));
  return (active ?? commands[0])?.id ?? null;
}

interface Remembered
  extends Omit<Preferences, "projectId" | "commandId" | "serverId" | "serviceUnit"> {
  selectedProjectId: string | null;
  selectedCommands: Readonly<Record<string, string>>;
  selectedServerId: string | null;
  selectedServices: Readonly<Record<string, string>>;
}

/** The complete preferences, as they are saved. */
export function preferencesOf(state: Remembered): Preferences {
  const { theme, closeToTray, logWrap, logTime, tab, sitesOpen } = state;
  const { selectedProjectId: projectId, selectedServerId: serverId } = state;
  const commandId = projectId === null ? null : (state.selectedCommands[projectId] ?? null);
  const serviceUnit = serverId === null ? null : (state.selectedServices[serverId] ?? null);
  const selection = { projectId, commandId, serverId, serviceUnit };
  return { theme, closeToTray, logWrap, logTime, tab, sitesOpen, ...selection };
}

export const isSamePreferences = (a: Preferences, b: Preferences) =>
  (Object.keys(a) as (keyof Preferences)[]).every((key) => a[key] === b[key]);

/** What to open at startup: the last project and command, or the usual choice if they are gone. */
export function restoreSelection(
  { projectId, commandId }: Pick<Preferences, "projectId" | "commandId">,
  projects: readonly Project[],
  statuses: Statuses,
): { projectId: string | null; commandId: string | null } {
  const project = projects.find((item) => item.id === projectId) ?? projects[0];
  if (!project) return { projectId: null, commandId: null };
  return {
    projectId: project.id,
    commandId: pickCommand(project, statuses, commandId ?? undefined),
  };
}

/** What the user chooses in the settings dialog. The rest is remembered silently. */
export type Settings = Pick<Preferences, "theme" | "closeToTray">;

/** Saved values for what `failed` tried to change, except for what has changed again since. */
export function undoSettings(
  failed: Partial<Settings>,
  current: Settings,
  saved: Settings,
): Partial<Settings> | null {
  const undo: Partial<Settings> = {};
  if (failed.theme !== undefined && failed.theme === current.theme) undo.theme = saved.theme;
  if (failed.closeToTray !== undefined && failed.closeToTray === current.closeToTray) {
    undo.closeToTray = saved.closeToTray;
  }
  return Object.keys(undo).length === 0 ? null : undo;
}

/** The item that takes over when `id` disappears from the list. */
export function neighbourOf<T extends { id: string }>(items: readonly T[], id: string): T | null {
  const index = items.findIndex((item) => item.id === id);
  return items[index + 1] ?? items[index - 1] ?? null;
}

/** Only cmd.exe understands these. cmd.exe quotes with double quotes only. */
export function hasShellOperators(commandLine: string): boolean {
  return /[&|<>]/.test(commandLine.replace(/"[^"]*("|$)/g, ""));
}

/** Scripts someone is likely to want in a panel that keeps things running. */
export const isLongRunningScript = (name: string) =>
  /^(dev|develop|start|serve)([:._-].*)?$/i.test(name.trim());

/** Keeps the length, because toWorkdir cuts the original path by it. */
const normalizePath = (path: string) =>
  foldCase(
    path
      .replace(/^\\\\\?\\/, "")
      .replaceAll("/", "\\")
      .replace(/\\+$/, ""),
  );

export const samePath = (a: string, b: string) => normalizePath(a) === normalizePath(b);

/** Folders inside the project are stored relative to it, so the setting survives a move. */
export function toWorkdir(picked: string, projectPath: string): string {
  if (samePath(picked, projectPath)) return "";
  const root = `${normalizePath(projectPath)}\\`;
  if (!normalizePath(picked).startsWith(root)) return picked;
  return picked.replace(/^\\\\\?\\/, "").slice(root.length);
}

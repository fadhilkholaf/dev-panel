// Everything that changes the store. Functions that dialogs call reject on failure, so the dialog
// can show the error next to the input; the others report failures as a banner.
import * as ipc from "../lib/ipc";
import type { CommandInput, CommandStatus, Project, Tab } from "../lib/types";
import { preferencesLoaded } from "./preferences";
import {
  canRun,
  type CommandAction,
  mergeStatuses,
  neighbourOf,
  pickCommand,
  restoreSelection,
  stateOf,
} from "./rules";
import { restoreServer } from "./serverRules";
import { mergeSiteStatuses } from "./siteRules";
import { applySiteStatus, showSites } from "./sites";
import { type Dialog, findProject, getStore, update } from "./store";

// ---- Loading ----

/** Loads the app state and follows status changes until the returned function is called. */
export function connect(): () => void {
  let active = true;
  const unlisten: (() => void)[] = [];

  const stopListening = () => unlisten.splice(0).forEach((stop) => stop());

  const run = async () => {
    // Listen first: a change that happens while the state is loading would otherwise be lost.
    // Whatever arrives twice is sorted out by revision.
    unlisten.push(
      ...(await Promise.all([
        ipc.onCommandStatus(applyStatus),
        ipc.onSiteStatus(applySiteStatus),
        ipc.onOpenSites(showSites),
      ])),
    );
    if (!active) return stopListening();

    const loaded = await ipc.getState();
    // The backend reports the notice once, so keep it even if this load is no longer wanted.
    if (loaded.notice !== null) update({ notice: loaded.notice });
    if (!active) return;
    const { projects, servers, sites, preferences } = loaded;
    const { projectId, commandId, serverId, serviceUnit, ...remembered } = preferences;
    const statuses = mergeStatuses(getStore().statuses, loaded.statuses);
    const selection = restoreSelection({ projectId, commandId }, projects, statuses);
    // All in one step, so nothing is drawn with the wrong theme, tab or selection first.
    update({
      phase: "ready",
      projects,
      statuses,
      ...remembered,
      selectedProjectId: selection.projectId,
      selectedCommands:
        selection.projectId !== null && selection.commandId !== null
          ? { [selection.projectId]: selection.commandId }
          : {},
      servers,
      ...restoreServer(servers, serverId, serviceUnit),
      sites,
      siteStatuses: mergeSiteStatuses(getStore().siteStatuses, loaded.siteStatuses),
      sitesOpen: preferences.sitesOpen || (servers.length === 0 && sites.length > 0),
    });
    preferencesLoaded(preferences);
  };

  update({ phase: "loading", loadError: null });
  run().catch((error: unknown) => {
    if (active) update({ phase: "failed", loadError: ipc.toAppError(error).message });
  });

  return () => {
    active = false;
    stopListening();
  };
}

const ANNOUNCED = { running: "is running", stopped: "stopped", crashed: "crashed" } as const;

function applyStatus(status: CommandStatus) {
  const { statuses, projects } = getStore();
  const merged = mergeStatuses(statuses, [status]);
  if (merged === statuses) return;
  const { state } = status;
  const command = projects
    .flatMap((project) => project.commands)
    .find((item) => item.id === status.commandId);
  if (command && (state === "running" || state === "stopped" || state === "crashed")) {
    update({ statuses: merged, announcement: `${command.name} ${ANNOUNCED[state]}` });
  } else {
    update({ statuses: merged });
  }
}

// ---- Selection ----

/** Before the state has loaded, it is not known yet which tab to open. */
export function selectTab(tab: Tab) {
  if (getStore().phase === "ready" && getStore().tab !== tab) update({ tab });
}

export function openCommand(projectId: string, commandId: string) {
  if (findProject(projectId)?.commands.some((command) => command.id === commandId)) {
    selectCommand(projectId, commandId);
    selectProject(projectId);
  }
  selectTab("projects");
}

export function selectProject(projectId: string | null) {
  update({ selectedProjectId: projectId });
  const project = findProject(projectId);
  if (!project) return;
  const { statuses, selectedCommands } = getStore();
  const commandId = pickCommand(project, statuses, selectedCommands[project.id]);
  if (commandId !== null) selectCommand(project.id, commandId);
}

export function selectCommand(projectId: string, commandId: string) {
  const { selectedCommands } = getStore();
  if (selectedCommands[projectId] === commandId) return;
  update({ selectedCommands: { ...selectedCommands, [projectId]: commandId } });
}

export function moveCommandSelection(step: 1 | -1) {
  const project = findProject(getStore().selectedProjectId);
  if (!project) return;
  const { commands } = project;
  const index = commands.findIndex((item) => item.id === selectedCommandId());
  const next = commands[index + step];
  if (next) selectCommand(project.id, next.id);
}

export function selectedCommandId(): string | null {
  const { selectedProjectId, selectedCommands } = getStore();
  return selectedProjectId === null ? null : (selectedCommands[selectedProjectId] ?? null);
}

// ---- Log display ----

export const setLogWrap = (logWrap: boolean) => update({ logWrap });
export const setLogTime = (logTime: boolean) => update({ logTime });

// ---- Start, stop, restart ----

const REQUESTS = {
  start: ipc.startCommand,
  stop: ipc.stopCommand,
  restart: ipc.restartCommand,
} satisfies Record<CommandAction, (commandId: string) => Promise<void>>;

/** Does nothing if the command is not in a state that allows it, or is already being handled. */
export async function runCommand(action: CommandAction, commandId: string): Promise<void> {
  const { pending, statuses } = getStore();
  if (pending.has(commandId) || !canRun(action, stateOf(statuses.get(commandId)))) return;
  update({ pending: new Set(pending).add(commandId) });
  clearErrorsFor(commandId);
  try {
    await REQUESTS[action](commandId);
  } catch (error) {
    reportError(
      `Could not ${action} ${describeCommand(commandId)}: ${ipc.toAppError(error).message}`,
      commandId,
    );
  } finally {
    const remaining = new Set(getStore().pending);
    remaining.delete(commandId);
    update({ pending: remaining });
  }
}

function describeCommand(commandId: string): string {
  for (const project of getStore().projects) {
    const command = project.commands.find((item) => item.id === commandId);
    if (command) return `"${command.name}" in ${project.name}`;
  }
  return "the command";
}

// ---- Banners ----

let nextErrorId = 1;

function reportError(text: string, commandId: string | null = null) {
  // One banner per command, so repeated failures do not pile up.
  const others = getStore().errors.filter((error) => error.commandId !== commandId);
  update({ errors: [...others, { id: nextErrorId++, commandId, text }] });
}

function clearErrorsFor(commandId: string) {
  const { errors } = getStore();
  const others = errors.filter((error) => error.commandId !== commandId);
  if (others.length !== errors.length) update({ errors: others });
}

export const dismissError = (id: number) =>
  update({ errors: getStore().errors.filter((error) => error.id !== id) });

export const dismissNotice = () => update({ notice: null });

// ---- Dialogs ----

export function openDialog(dialog: Dialog) {
  // The picker's result opens a dialog of its own, which must not replace a half-filled one.
  if (!getStore().pickingFolder) update({ dialog });
}

export const closeDialog = () => update({ dialog: null });

// ---- Projects ----

export async function startAddProject() {
  if (getStore().pickingFolder || getStore().dialog) return;
  update({ pickingFolder: true });
  try {
    const path = await ipc.pickFolder();
    if (path === null) return;
    const inspection = await ipc.inspectFolder(path);
    update({ dialog: { kind: "add-project", inspection } });
  } catch (error) {
    reportError(`Could not open the folder: ${ipc.toAppError(error).message}`);
  } finally {
    update({ pickingFolder: false });
  }
}

export async function addProject(path: string, name: string, commands: CommandInput[]) {
  const project = await ipc.addProject(path, name, commands);
  update({ projects: [...getStore().projects.filter((item) => item.id !== project.id), project] });
  selectProject(project.id);
  // The folder picker does not block the window, so another tab may be open by now.
  selectTab("projects");
}

export async function renameProject(projectId: string, name: string) {
  replaceProject(await ipc.renameProject(projectId, name));
}

export async function removeProject(projectId: string) {
  await ipc.removeProject(projectId);
  const { projects, selectedProjectId, selectedCommands, statuses, errors } = getStore();
  const commandIds = new Set(findProject(projectId)?.commands.map((command) => command.id));
  const { [projectId]: _removed, ...otherSelections } = selectedCommands;
  const next = neighbourOf(projects, projectId);
  update({
    projects: projects.filter((project) => project.id !== projectId),
    selectedCommands: otherSelections,
    statuses: new Map([...statuses].filter(([id]) => !commandIds.has(id))),
    errors: errors.filter((error) => error.commandId === null || !commandIds.has(error.commandId)),
  });
  if (selectedProjectId === projectId) selectProject(next?.id ?? null);
}

// ---- Commands ----

export async function saveCommand(projectId: string, input: CommandInput) {
  const known = new Set(findProject(projectId)?.commands.map((command) => command.id));
  const project = await ipc.saveCommand(projectId, input);
  replaceProject(project);
  const added = input.id === null && project.commands.find((command) => !known.has(command.id));
  if (added) selectCommand(projectId, added.id);
}

export async function deleteCommand(projectId: string, commandId: string) {
  const next = neighbourOf(findProject(projectId)?.commands ?? [], commandId);
  const project = await ipc.deleteCommand(projectId, commandId);
  const { selectedCommands, statuses } = getStore();
  const remaining = new Map(statuses);
  remaining.delete(commandId);
  if (selectedCommands[projectId] === commandId) {
    const { [projectId]: _removed, ...others } = selectedCommands;
    update({ selectedCommands: next ? { ...others, [projectId]: next.id } : others });
  }
  clearErrorsFor(commandId);
  replaceProject(project);
  update({ statuses: remaining });
}

function replaceProject(project: Project) {
  update({
    projects: getStore().projects.map((item) => (item.id === project.id ? project : item)),
  });
}

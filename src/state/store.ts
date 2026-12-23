import { useSyncExternalStore } from "react";
import type {
  CommandStatus,
  FolderInspection,
  PortEntry,
  Project,
  Server,
  Site,
  Tab,
  Theme,
} from "../lib/types";
import { type Statuses, stateOf, summarize } from "./rules";
import type { Restart, ServerCheck } from "./serverRules";
import type { SiteStatuses } from "./siteRules";

export type Dialog =
  | { kind: "add-project"; inspection: FolderInspection }
  | { kind: "rename-project"; projectId: string }
  | { kind: "remove-project"; projectId: string }
  | { kind: "command"; projectId: string; commandId: string | null }
  | { kind: "delete-command"; projectId: string; commandId: string }
  /** Keeps the entry it was opened with, so a refresh cannot change what is about to be stopped. */
  | { kind: "end-process"; entry: PortEntry; otherPorts: readonly number[] }
  | { kind: "server"; serverId: string | null }
  | { kind: "remove-server"; serverId: string }
  | { kind: "add-service"; serverId: string }
  | { kind: "remove-service"; serverId: string; unit: string }
  | { kind: "restart-service"; serverId: string; unit: string }
  | { kind: "site"; siteId: string | null }
  | { kind: "remove-site"; siteId: string }
  | { kind: "settings" }
  | { kind: "shortcuts" };

export interface ActionError {
  id: number;
  /** Null when the error is not about one command. */
  commandId: string | null;
  text: string;
}

export interface PortsState {
  /** Null until the first answer. */
  entries: readonly PortEntry[] | null;
  /** Why the last refresh failed. `entries` may still hold an older list. */
  error: string | null;
  /** At most one per port. */
  notices: readonly { port: number; text: string }[];
}

export const NO_PORTS: PortsState = { entries: null, error: null, notices: [] };

export interface StoreState {
  phase: "loading" | "ready" | "failed";
  loadError: string | null;
  projects: readonly Project[];
  statuses: Statuses;
  /** Commands with a start, stop or restart request in flight. */
  pending: ReadonlySet<string>;
  selectedProjectId: string | null;
  /** Project id -> command id. */
  selectedCommands: Readonly<Record<string, string>>;
  tab: Tab;
  theme: Theme;
  closeToTray: boolean;
  logWrap: boolean;
  logTime: boolean;
  ports: PortsState;
  servers: readonly Server[];
  selectedServerId: string | null;
  /** Server id -> service unit. */
  selectedServices: Readonly<Record<string, string>>;
  /** Server id -> what its last status check gave. Missing = nothing is known. */
  checks: ReadonlyMap<string, ServerCheck>;
  /** By serviceKey: restarts that are going on or did not work. */
  restarts: ReadonlyMap<string, Restart>;
  sites: readonly Site[];
  siteStatuses: SiteStatuses;
  /** The Servers tab shows the sites instead of a server. */
  sitesOpen: boolean;
  notice: string | null;
  errors: readonly ActionError[];
  dialog: Dialog | null;
  /** The native folder picker is open for "Add project". */
  pickingFolder: boolean;
  /** Read out by screen readers, e.g. when a command changes state. */
  announcement: string;
}

let state: StoreState = {
  phase: "loading",
  loadError: null,
  projects: [],
  statuses: new Map(),
  pending: new Set(),
  selectedProjectId: null,
  selectedCommands: {},
  tab: "projects",
  theme: "system",
  closeToTray: false,
  logWrap: false,
  logTime: false,
  ports: NO_PORTS,
  servers: [],
  selectedServerId: null,
  selectedServices: {},
  checks: new Map(),
  restarts: new Map(),
  sites: [],
  siteStatuses: new Map(),
  sitesOpen: false,
  notice: null,
  errors: [],
  dialog: null,
  pickingFolder: false,
  announcement: "",
};

const listeners = new Set<() => void>();

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getStore = () => state;

export function update(patch: Partial<StoreState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

/**
 * Re-renders only when the selected value changes, so `selector` must return a primitive or
 * something already held in the store, never a new object.
 */
export function useStore<T>(selector: (state: StoreState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}

export const findProject = (projectId: string | null) =>
  state.projects.find((project) => project.id === projectId);

export const useProject = (projectId: string | null) =>
  useStore((s) => s.projects.find((project) => project.id === projectId));

export const useStatus = (commandId: string): CommandStatus | undefined =>
  useStore((s) => s.statuses.get(commandId));

export const useCommandState = (commandId: string | null) =>
  useStore((s) => stateOf(commandId === null ? undefined : s.statuses.get(commandId)));

export const useSummary = (project: Project) => useStore((s) => summarize(project, s.statuses));

export const findServer = (serverId: string | null) =>
  state.servers.find((server) => server.id === serverId);

export const useServer = (serverId: string | null) =>
  useStore((s) => s.servers.find((server) => server.id === serverId));

export const useCheck = (serverId: string) => useStore((s) => s.checks.get(serverId));

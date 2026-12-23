import { describe, expect, test } from "bun:test";
import type { CommandState, CommandStatus, Project } from "../lib/types";
import {
  canRun,
  hasShellOperators,
  isLongRunningScript,
  isSamePreferences,
  mergeStatuses,
  neighbourOf,
  pickCommand,
  preferencesOf,
  restoreSelection,
  samePath,
  summarize,
  toWorkdir,
  undoSettings,
} from "./rules";

const status = (commandId: string, state: CommandState, revision: number): CommandStatus => ({
  commandId,
  state,
  revision,
  pid: null,
  startedAt: null,
  endedAt: null,
  exitCode: null,
  message: null,
});

const project = (...ids: string[]): Project => ({
  id: "p",
  name: "p",
  path: "D:\\p",
  commands: ids.map((id) => ({ id, name: id, commandLine: id, cwd: "", useShell: false, env: [] })),
});

describe("mergeStatuses", () => {
  test("an older snapshot never replaces a newer event", () => {
    const fromEvent = mergeStatuses(new Map(), [status("a", "crashed", 5)]);
    const merged = mergeStatuses(fromEvent, [status("a", "running", 4), status("b", "running", 3)]);
    expect(merged.get("a")?.state).toBe("crashed");
    expect(merged.get("b")?.state).toBe("running");
  });

  test("returns the same map when nothing is newer", () => {
    const current = mergeStatuses(new Map(), [status("a", "running", 2)]);
    expect(mergeStatuses(current, [status("a", "stopped", 2)])).toBe(current);
  });

  test("keeps the newest of several updates in one batch", () => {
    const merged = mergeStatuses(new Map(), [status("a", "running", 7), status("a", "starting", 6)]);
    expect(merged.get("a")?.state).toBe("running");
  });
});

test("canRun follows the command's state", () => {
  const allowed = (state: CommandState) =>
    (["start", "stop", "restart"] as const).filter((action) => canRun(action, state));
  expect(allowed("stopped")).toEqual(["start"]);
  expect(allowed("starting")).toEqual(["stop"]);
  expect(allowed("running")).toEqual(["stop", "restart"]);
  expect(allowed("stopping")).toEqual([]);
  expect(allowed("crashed")).toEqual(["start", "restart"]);
});

test("summarize", () => {
  const statuses = mergeStatuses(new Map(), [
    status("a", "running", 1),
    status("b", "running", 2),
    status("c", "crashed", 3),
  ]);
  expect(summarize(project("a", "b", "c", "d"), statuses)).toBe("2 running, 1 crashed");
  expect(summarize(project("d"), statuses)).toBe("1 command");
  expect(summarize(project(), statuses)).toBe("No commands");
});

test("pickCommand prefers the remembered, then an active, then the first command", () => {
  const statuses = mergeStatuses(new Map(), [status("b", "running", 1)]);
  expect(pickCommand(project("a", "b", "c"), statuses, "c")).toBe("c");
  expect(pickCommand(project("a", "b", "c"), statuses, "gone")).toBe("b");
  expect(pickCommand(project("a", "c"), statuses, undefined)).toBe("a");
  expect(pickCommand(project(), statuses, undefined)).toBeNull();
});

describe("restoreSelection", () => {
  const projects = [
    { ...project("a", "b"), id: "p1" },
    { ...project("c", "d"), id: "p2" },
  ];
  const none = new Map<string, CommandStatus>();

  test("opens what was open last", () => {
    expect(restoreSelection({ projectId: "p2", commandId: "d" }, projects, none)).toEqual({
      projectId: "p2",
      commandId: "d",
    });
  });

  test("keeps the project when only the command is gone", () => {
    const statuses = mergeStatuses(none, [status("d", "running", 1)]);
    const saved = { projectId: "p2", commandId: "gone" };
    expect(restoreSelection(saved, projects, none).commandId).toBe("c");
    expect(restoreSelection(saved, projects, statuses).commandId).toBe("d");
  });

  test("falls back to the first project, or to nothing", () => {
    const first = { projectId: "p1", commandId: "a" };
    expect(restoreSelection({ projectId: "gone", commandId: "d" }, projects, none)).toEqual(first);
    expect(restoreSelection({ projectId: null, commandId: null }, projects, none)).toEqual(first);
    expect(restoreSelection({ projectId: "p1", commandId: "a" }, [], none)).toEqual({
      projectId: null,
      commandId: null,
    });
    expect(restoreSelection({ projectId: "p", commandId: "a" }, [project()], none)).toEqual({
      projectId: "p",
      commandId: null,
    });
  });
});

test("preferencesOf always gives the complete object, with the selection of the open project and server", () => {
  const state = {
    theme: "dark",
    closeToTray: true,
    logWrap: true,
    logTime: false,
    tab: "ports",
    sitesOpen: true,
    selectedProjectId: "p2",
    selectedCommands: { p1: "a", p2: "d" },
    selectedServerId: "s1",
    selectedServices: { s1: "nginx.service", s2: "cron.service" },
  } as const;
  const saved = preferencesOf(state);
  expect(saved).toEqual({
    theme: "dark",
    closeToTray: true,
    logWrap: true,
    logTime: false,
    tab: "ports",
    sitesOpen: true,
    projectId: "p2",
    commandId: "d",
    serverId: "s1",
    serviceUnit: "nginx.service",
  });
  expect(preferencesOf({ ...state, selectedProjectId: null }).commandId).toBeNull();
  expect(preferencesOf({ ...state, selectedServerId: null }).serviceUnit).toBeNull();
  expect(isSamePreferences(saved, { ...saved })).toBe(true);
  expect(isSamePreferences(saved, { ...saved, commandId: null })).toBe(false);
});

test("undoSettings goes back to the saved value, but not over a newer choice", () => {
  const saved = { theme: "system", closeToTray: false } as const;
  const current = { theme: "dark", closeToTray: true } as const;
  expect(undoSettings({ theme: "dark" }, current, saved)).toEqual({ theme: "system" });
  expect(undoSettings({ closeToTray: true }, current, saved)).toEqual({ closeToTray: false });
  expect(undoSettings({ theme: "light" }, current, saved)).toBeNull();
});

test("neighbourOf takes the next item, then the previous one", () => {
  const items = [{ id: "a" }, { id: "b" }];
  expect(neighbourOf(items, "a")?.id).toBe("b");
  expect(neighbourOf(items, "b")?.id).toBe("a");
  expect(neighbourOf([{ id: "a" }], "a")).toBeNull();
});

test("hasShellOperators ignores quoted text", () => {
  expect(hasShellOperators("bun run dev")).toBe(false);
  expect(hasShellOperators("bun install && bun run dev")).toBe(true);
  expect(hasShellOperators("node a.js > out.txt")).toBe(true);
  expect(hasShellOperators('curl "http://x/?a=1&b=2"')).toBe(false);
  expect(hasShellOperators('echo "a" | sort')).toBe(true);
  expect(hasShellOperators('echo "unfinished & quote')).toBe(false);
});

test("isLongRunningScript", () => {
  for (const name of ["dev", "start", "serve", "dev:web", "start-api"]) {
    expect(isLongRunningScript(name)).toBe(true);
  }
  for (const name of ["build", "test", "devtools", "predev", "lint"]) {
    expect(isLongRunningScript(name)).toBe(false);
  }
});

test("paths compare like Windows does", () => {
  expect(samePath("D:\\Code\\App\\", "d:/code/app")).toBe(true);
  expect(samePath("D:\\Code\\App", "D:\\Code\\App2")).toBe(false);
});

test("toWorkdir stores folders inside the project as relative", () => {
  expect(toWorkdir("D:\\Code\\App", "D:\\Code\\App")).toBe("");
  expect(toWorkdir("D:\\Code\\App\\Packages\\Web", "D:\\Code\\App")).toBe("Packages\\Web");
  expect(toWorkdir("D:\\Code\\App2", "D:\\Code\\App")).toBe("D:\\Code\\App2");
  // Lower-casing this letter makes it longer.
  expect(toWorkdir("D:\\\u0130\\api", "D:\\\u0130")).toBe("api");
});

// A pretend backend for opening the UI in a normal browser: `bun run dev`, then
// http://127.0.0.1:1420/ (optionally with ?scene=empty, error, ports-error, ports-empty,
// settings-error, servers-empty, servers-many, servers-refresh-error, or servers- and a key of
// ERRORS in mockServers.ts, such as servers-host-key-changed).
// main.tsx loads it in development only; it is not part of the built app.
import type { InvokeArgs } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { endMockProcess, mockPorts } from "./mockPorts";
import { mockServers } from "./mockServers";
import { mockSites } from "./mockSites";
import type {
  AppError,
  AppState,
  CommandConfig,
  CommandInput,
  CommandState,
  CommandStatus,
  FolderInspection,
  LogLine,
  LogStream,
  Preferences,
  Project,
  ServiceLogEvent,
  WorkdirCheck,
} from "./types";

type Args = Record<string, unknown>;
type Internals = { runCallback: (id: number, data: unknown) => void };

const LOG_CAPACITY = 5000;
const HISTORY_LINES = 3000;
const SAMPLE_FOLDER = "D:\\Code\\new-shop";

const scene = new URLSearchParams(window.location.search).get("scene");
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function fail(code: AppError["code"], message: string, more: Partial<AppError> = {}): never {
  const error: AppError = { ...more, code, message };
  throw error;
}

// ---- Sample data ----

const command = (id: string, name: string, commandLine: string): CommandConfig => ({
  id,
  name,
  commandLine,
  cwd: "",
  useShell: false,
  env: [],
});

let projects: Project[] =
  scene === "empty"
    ? []
    : [
        {
          id: "p1",
          name: "Shop",
          path: "D:\\Code\\shop",
          commands: [
            command("c1", "dev", "bun run dev"),
            {
              ...command("c2", "api", "cargo run --bin api -- --port 4000 --log-format pretty"),
              cwd: "services\\api",
              env: [{ name: "RUST_LOG", value: "debug" }],
            },
            command("c3", "worker", "bun run worker --queue emails --concurrency 4 --retry 3"),
            command("c4", "storybook", "bun run storybook"),
            command("c5", "test", "bun test"),
            command("c6", "docs", "bun run docs"),
            command("c7", "broken path", "does-not-exist --serve"),
          ],
        },
        {
          id: "p2",
          name: "Company website with quite a long project name",
          path: "D:\\Clients\\2026\\A folder name with spaces\\company-website\\frontend",
          commands: [
            { ...command("c8", "build and serve", "bun run build && bun run serve"), useShell: true },
          ],
        },
        { id: "p3", name: "Notes", path: "D:\\Code\\notes", commands: [] },
      ];

let revision = 0;
const statuses = new Map<string, CommandStatus>();

function sampleStatus(commandId: string, state: CommandState, rest: Partial<CommandStatus> = {}) {
  statuses.set(commandId, {
    commandId,
    state,
    pid: null,
    startedAt: null,
    endedAt: null,
    exitCode: null,
    message: null,
    revision: ++revision,
    ...rest,
  });
}

if (scene !== "empty") {
  const now = Date.now();
  sampleStatus("c1", "running", { pid: 4120, startedAt: now - 8_040_000 });
  sampleStatus("c2", "crashed", { startedAt: now - 60_000, endedAt: now - 52_000, exitCode: 1 });
  sampleStatus("c3", "starting", { startedAt: now });
  sampleStatus("c4", "stopping", { pid: 9001, startedAt: now - 400_000 });
  sampleStatus("c5", "stopped", { startedAt: now - 90_000, endedAt: now - 80_000, exitCode: 0 });
  sampleStatus("c7", "crashed", {
    endedAt: now - 5_000,
    message: "Could not find the program \"does-not-exist\". Check the spelling and your PATH.",
  });
  sampleStatus("c8", "running", { pid: 7788, startedAt: now - 175_000 });
}

function inspection(path: string): FolderInspection {
  return {
    path,
    name: path.split("\\").at(-1) ?? path,
    packageManager: "bun",
    suggestions: [
      { name: "dev", commandLine: "bun run dev", script: "vite" },
      { name: "dev:api", commandLine: "bun run dev:api", script: "bun --watch src/api.ts" },
      { name: "build", commandLine: "bun run build", script: "tsc --noEmit && vite build" },
      { name: "lint", commandLine: "bun run lint", script: "eslint . --max-warnings 0" },
      { name: "<b>odd</b>", commandLine: 'bun run "<b>odd</b>"', script: "echo <img src=x>" },
    ],
    hasEnvFile: true,
    alreadyAdded: projects.some((project) => project.path === path),
    warning: null,
  };
}

// ---- Lookups and input ----

const projectById = (id: unknown) =>
  projects.find((project) => project.id === id) ?? fail("not_found", "The project no longer exists.");

const statusOf = (commandId: string) => statuses.get(commandId);
const isActive = (commandId: string) =>
  ["starting", "running", "stopping"].includes(statusOf(commandId)?.state ?? "stopped");

const requireText = (value: unknown, what: string) => {
  const text = String(value ?? "").trim();
  return text === "" ? fail("invalid_input", `Enter ${what}.`) : text;
};

function toConfig(input: CommandInput): CommandConfig {
  for (const { name } of input.env) {
    if (!/^[^=\s]+$/.test(name)) {
      fail("invalid_input", `"${name}" is not a valid variable name. Names cannot be empty or contain spaces or =.`);
    }
  }
  return {
    ...input,
    id: input.id ?? crypto.randomUUID(),
    name: requireText(input.name, "a name"),
    commandLine: requireText(input.commandLine, "a command line"),
  };
}

function replaceProject(project: Project) {
  projects = projects.map((item) => (item.id === project.id ? project : item));
  return project;
}

// ---- Logs ----

interface Subscriber {
  /** Null for the log of a service on a server. */
  commandId: string | null;
  callbackId: number;
  index: number;
  stop: () => void;
}

const logs = new Map<string, LogLine[]>();
const nextSeq = new Map<string, number>();
const subscribers = new Map<number, Subscriber>();
let nextSubscription = 1;

const internals = () =>
  (window as unknown as { __TAURI_INTERNALS__: Internals }).__TAURI_INTERNALS__;

/** Channel messages are numbered from 0; the Channel class puts them back in that order. */
function send(subscriber: Subscriber, message: ServiceLogEvent) {
  internals().runCallback(subscriber.callbackId, {
    index: subscriber.index++,
    message: structuredClone(message),
  });
}

function sampleLine(n: number): [LogStream, string] {
  if (n === 5) return ["stdout", "<img src=x onerror=alert(1)> <script>alert(2)</script> is just text"];
  if (n === 8) return ["stdout", `one very long line: ${"abcdefghij ".repeat(600)}end`];
  if (n % 41 === 0) return ["stderr", "\u001b[33mwarning\u001b[39m: unused variable `total` in src/cart.ts:18"];
  if (n % 97 === 0) return ["stderr", "\u001b[31;1mError:\u001b[0m connect ECONNREFUSED 127.0.0.1:5432"];
  if (n % 13 === 0) return ["stdout", ""];
  if (n % 7 === 0) return ["stdout", "\u001b[2m12:04:31\u001b[22m \u001b[36m[vite]\u001b[39m \u001b[32mhmr update\u001b[39m /src/App.tsx"];
  if (n % 5 === 0) return ["stdout", "\u001b[38;5;208m256-colour\u001b[0m \u001b[38;2;120;90;250mtrue-colour\u001b[0m \u001b[4munderlined\u001b[0m \u001b[7minverse\u001b[0m"];
  return ["stdout", `GET /api/products?page=${n} \u001b[32m200\u001b[39m in ${(n * 7) % 90}ms`];
}

function makeLine(commandId: string, stream: LogStream, text: string, time = Date.now()): LogLine {
  const seq = nextSeq.get(commandId) ?? 1;
  nextSeq.set(commandId, seq + 1);
  return { seq, time, stream, text };
}

function logsOf(commandId: string): LogLine[] {
  const held = logs.get(commandId);
  if (held) return held;
  const started = Date.now() - HISTORY_LINES * 1000;
  // Commands that never ran have no history.
  const lines = statusOf(commandId)
    ? Array.from({ length: HISTORY_LINES }, (_, n) => {
        const [stream, text] = sampleLine(n);
        return makeLine(commandId, stream, text, started + n * 1000);
      })
    : [];
  logs.set(commandId, lines);
  return lines;
}

function append(commandId: string, entries: [LogStream, string][]) {
  const lines = entries.map(([stream, text]) => makeLine(commandId, stream, text));
  logs.set(commandId, [...logsOf(commandId), ...lines].slice(-LOG_CAPACITY));
  for (const subscriber of subscribers.values()) {
    if (subscriber.commandId === commandId) send(subscriber, { type: "lines", lines, skipped: 0 });
  }
}

function subscribeLogs(commandId: string, callbackId: number): number {
  const id = nextSubscription++;
  const timer = setInterval(() => {
    if (statusOf(commandId)?.state !== "running") return;
    const n = nextSeq.get(commandId) ?? 1;
    append(commandId, [sampleLine(n), sampleLine(n + 1)]);
  }, 600);
  const stop = () => clearInterval(timer);
  const subscriber: Subscriber = { commandId, callbackId, index: 0, stop };
  subscribers.set(id, subscriber);
  send(subscriber, { type: "snapshot", lines: logsOf(commandId), capacity: LOG_CAPACITY });
  return id;
}

function subscribeServiceLogs(args: Args, callbackId: number): number {
  const id = nextSubscription++;
  const subscriber: Subscriber = { commandId: null, callbackId, index: 0, stop: () => {} };
  subscribers.set(id, subscriber);
  subscriber.stop = sampleServers.followJournal(args, (event) => send(subscriber, event));
  return id;
}

function unsubscribeLogs(id: number) {
  const subscriber = subscribers.get(id);
  if (!subscriber) return;
  subscriber.stop();
  subscribers.delete(id);
  internals().runCallback(subscriber.callbackId, { index: subscriber.index, end: true });
}

// ---- Processes ----

async function setStatus(commandId: string, state: CommandState, rest: Partial<CommandStatus> = {}) {
  sampleStatus(commandId, state, { ...statusOf(commandId), state, revision: ++revision, ...rest });
  await emit("command-status", structuredClone(statusOf(commandId)));
}

async function start(commandId: string) {
  if (isActive(commandId)) fail("already_running", "It is already running.");
  // Reads the old history first, so the new run is appended to it.
  logsOf(commandId);
  const fresh = { startedAt: Date.now(), endedAt: null, exitCode: null, message: null };
  await setStatus(commandId, "starting", fresh);
  append(commandId, [["system", "Starting"]]);
  await wait(700);
  if (commandId === "c7") {
    const message = "Could not find the program \"does-not-exist\". Check the spelling and your PATH.";
    await setStatus(commandId, "crashed", { startedAt: null, endedAt: Date.now(), message });
    fail("internal", message);
  }
  await setStatus(commandId, "running", { pid: 1000 + revision, startedAt: Date.now() });
}

async function stop(commandId: string) {
  if (!isActive(commandId)) return;
  await setStatus(commandId, "stopping");
  await wait(900);
  append(commandId, [["system", "Stopped"]]);
  await setStatus(commandId, "stopped", { pid: null, endedAt: Date.now(), exitCode: null });
}

// ---- Preferences and ports ----

/** Kept per browser tab, so a reload shows what the app would remember. */
const PREFERENCES_KEY = "sample-preferences";

function storedPreferences(): Preferences {
  const defaults: Preferences = {
    theme: "system",
    closeToTray: true,
    logWrap: false,
    logTime: false,
    tab: "projects",
    projectId: null,
    commandId: null,
    serverId: null,
    serviceUnit: null,
    sitesOpen: false,
  };
  return { ...defaults, ...JSON.parse(sessionStorage.getItem(PREFERENCES_KEY) ?? "{}") };
}

const runningCommands = () =>
  projects.flatMap((project) =>
    project.commands.flatMap((item) => {
      const status = statusOf(item.id);
      if (status?.state !== "running" && status?.state !== "stopping") return [];
      const owner = {
        projectId: project.id,
        projectName: project.name,
        commandId: item.id,
        commandName: item.name,
      };
      return [{ owner, pid: status.pid ?? 1 }];
    }),
  );

// ---- Commands, named as in ipc.ts ----

const sampleServers = mockServers(scene, fail);
const sampleSites = mockSites(scene, fail);

const handlers: Record<string, (args: Args) => unknown> = {
  ...sampleServers.handlers,
  ...sampleSites.handlers,
  get_state: async (): Promise<AppState> => {
    await wait(300);
    if (scene === "error") {
      fail("storage", "The settings file could not be read: access is denied. Close other programs that may be using it, then try again.");
    }
    return {
      projects,
      servers: sampleServers.servers(),
      sites: sampleSites.sites(),
      siteStatuses: sampleSites.statuses(),
      statuses: [...statuses.values()],
      notice:
        scene === "empty"
          ? null
          : "This is sample data. Nothing you do here starts a real program or changes a file.",
      preferences: storedPreferences(),
    };
  },
  pick_folder: async ({ startIn }) => {
    await wait(300);
    return typeof startIn === "string" ? `${startIn}\\packages\\web` : SAMPLE_FOLDER;
  },
  inspect_folder: ({ path }) => inspection(String(path)),
  add_project: ({ path, name, commands }): Project => {
    const project: Project = {
      id: crypto.randomUUID(),
      name: requireText(name, "a project name"),
      path: String(path),
      commands: (commands as CommandInput[]).map(toConfig),
    };
    projects = [...projects, project];
    return project;
  },
  rename_project: ({ projectId, name }) =>
    replaceProject({ ...projectById(projectId), name: requireText(name, "a project name") }),
  remove_project: ({ projectId }) => {
    if (projectById(projectId).commands.some((item) => isActive(item.id))) {
      fail("still_running", "Stop its commands first.");
    }
    projects = projects.filter((project) => project.id !== projectId);
  },
  save_command: ({ projectId, command: raw }) => {
    const project = projectById(projectId);
    const input = raw as CommandInput;
    const saved = toConfig(input);
    const commands =
      input.id === null
        ? [...project.commands, saved]
        : project.commands.map((item) => (item.id === saved.id ? saved : item));
    return replaceProject({ ...project, commands });
  },
  delete_command: ({ projectId, commandId }) => {
    if (isActive(String(commandId))) fail("still_running", "Stop the command first.");
    const project = projectById(projectId);
    return replaceProject({
      ...project,
      commands: project.commands.filter((item) => item.id !== commandId),
    });
  },
  check_workdir: ({ projectId, cwd }): WorkdirCheck => {
    const { path } = projectById(projectId);
    const folder = String(cwd).trim();
    const absolute = /^[a-z]:/i.test(folder);
    if (/missing|nope/i.test(folder)) fail("invalid_input", `Folder not found: ${folder}`);
    return {
      resolved: folder === "" ? path : absolute ? folder : `${path}\\${folder}`,
      hasEnvFile: folder === "",
    };
  },
  start_command: ({ commandId }) => start(String(commandId)),
  stop_command: ({ commandId }) => stop(String(commandId)),
  restart_command: async ({ commandId }) => {
    await stop(String(commandId));
    await start(String(commandId));
  },
  clear_logs: ({ commandId }) => {
    logs.set(String(commandId), []);
    for (const subscriber of subscribers.values()) {
      if (subscriber.commandId === commandId) send(subscriber, { type: "cleared" });
    }
  },
  subscribe_logs: ({ commandId, channel }) =>
    subscribeLogs(String(commandId), (channel as { id: number }).id),
  subscribe_service_logs: ({ channel, ...args }) =>
    subscribeServiceLogs(args, (channel as { id: number }).id),
  save_preferences: async ({ preferences }) => {
    await wait(200);
    if (scene === "settings-error") {
      fail("storage", "The settings file could not be written: the disk is full.");
    }
    sessionStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
  },
  list_ports: async () => {
    await wait(150);
    if (scene === "ports-error") {
      fail("internal", "Windows did not return the list of ports. Try again in a moment.");
    }
    return scene === "ports-empty" ? [] : mockPorts(runningCommands());
  },
  end_port_process: async ({ pid }) => {
    await wait(700);
    endMockProcess(Number(pid), fail);
  },
  unsubscribe_logs: ({ subscriptionId }) => unsubscribeLogs(Number(subscriptionId)),
};

export function installMockBackend() {
  mockWindows("main");
  mockIPC(
    async (name: string, payload?: InvokeArgs) => {
      const handler = handlers[name];
      if (!handler) return fail("internal", `The sample backend has no "${name}" command.`);
      // Copied, as real IPC would, so the UI cannot share objects with this file.
      return structuredClone(await handler((payload ?? {}) as Args));
    },
    { shouldMockEvents: true },
  );
}

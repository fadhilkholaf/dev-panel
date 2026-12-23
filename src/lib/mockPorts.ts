// Sample listening ports for mockBackend.ts. Development only.
import type { AppError, PortEntry } from "./types";

type Fail = (code: AppError["code"], message: string) => never;
type Owner = NonNullable<PortEntry["owner"]>;

const ANY = ["0.0.0.0", "::"];
const LOCAL = ["127.0.0.1"];
const NO_ACCESS =
  "This program belongs to another user or runs with more rights, so it cannot be stopped from here.";
const NODE = "C:\\Program Files\\nodejs\\node.exe";

/** PIDs with a special ending. */
const RESTARTED = 1234;
const REPLACED = 7010;
const PROTECTED = 6390;

let nextPid = 5678;

function entry(
  port: number,
  addresses: string[],
  pid: number,
  processName: string,
  path: string | null,
  blocked: PortEntry["blocked"] = null,
): PortEntry {
  return { port, addresses, pid, processName, path, identity: `${pid}-1`, owner: null, blocked };
}

let foreign: PortEntry[] = [
  entry(135, ANY, 1180, "svchost.exe", null, { reason: "no_access", message: NO_ACCESS }),
  entry(139, ["192.168.1.20"], 4, "System", null, {
    reason: "system",
    message: "This is part of Windows and cannot be stopped.",
  }),
  entry(445, ANY, 4, "System", null, {
    reason: "system",
    message: "This is part of Windows and cannot be stopped.",
  }),
  entry(1420, LOCAL, 15_020, "DevPanel.exe", "D:\\Apps\\DevPanel\\DevPanel.exe", {
    reason: "this_app",
    message: "This is the app you are using. Close its window to quit.",
  }),
  entry(3001, ANY, RESTARTED, "node.exe", NODE),
  entry(5432, ["127.0.0.1", "::1"], 3320, "postgres.exe", null, {
    reason: "no_access",
    message: NO_ACCESS,
  }),
  entry(6379, LOCAL, PROTECTED, "redis-server.exe", "C:\\Program Files\\Redis\\redis-server.exe"),
  entry(7000, LOCAL, REPLACED, "python.exe", "C:\\Python314\\python.exe"),
  entry(8080, ANY, 4321, "node.exe", NODE),
  entry(8081, ANY, 4321, "node.exe", NODE),
  entry(8888, LOCAL, 8800, "<img src=x onerror=alert(1)>.exe", "D:\\Tools\\<b>odd</b>\\tool.exe"),
  entry(9229, LOCAL, 4321, "node.exe", NODE),
  entry(
    27_017,
    LOCAL,
    21_944,
    "company-website-image-optimisation-and-search-indexing-service-development.exe",
    "D:\\Clients\\2026\\A folder name with spaces\\company-website\\frontend\\node_modules\\.cache\\optimiser\\bin\\win32-x64\\company-website-image-optimisation-and-search-indexing-service-development.exe",
  ),
  entry(49_700, ["::1"], 9120, "Code.exe", "C:\\Program Files\\Microsoft VS Code\\Code.exe"),
];

export interface MockCommandPorts {
  owner: Owner;
  pid: number;
}

const OWN_PORTS: Record<string, [port: number, addresses: string[]][]> = {
  c1: [
    [5173, ["127.0.0.1", "::1"]],
    [24_678, ["::1"]],
  ],
  c2: [[4000, ANY]],
  c6: [[4321, LOCAL]],
  c8: [[3000, ANY]],
};

/** `running` = the user's commands that run right now. */
export function mockPorts(running: MockCommandPorts[]): PortEntry[] {
  const own = running.flatMap(({ owner, pid }) =>
    (OWN_PORTS[owner.commandId] ?? []).map(([port, addresses]) => ({
      ...entry(port, addresses, pid, owner.commandId === "c2" ? "api.exe" : "node.exe", NODE),
      owner,
    })),
  );
  return [...foreign, ...own].sort((a, b) => a.port - b.port);
}

export function endMockProcess(pid: number, fail: Fail) {
  const target = foreign.find((item) => item.pid === pid);
  if (!target) return fail("not_found", "This program has already ended.");
  if (pid === PROTECTED) {
    fail("access_denied", "Windows did not allow it. The program may run with administrator rights.");
  }
  foreign = foreign.filter((item) => item.pid !== pid);
  if (pid === REPLACED) {
    foreign.push({ ...target, pid: 7044, identity: "7044-1", processName: "pythonw.exe" });
    fail("process_changed", "This program has ended, and its PID now belongs to another one. Nothing was stopped.");
  }
  if (target.port === 3001) {
    const pid = nextPid++;
    // A supervisor needs a moment to notice.
    setTimeout(() => foreign.push({ ...target, pid, identity: `${pid}-1` }), 1500);
  }
}

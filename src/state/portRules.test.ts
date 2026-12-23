import { describe, expect, test } from "bun:test";
import type { PortEntry } from "../lib/types";
import {
  addressHint,
  filterPorts,
  findRetaken,
  isStillHeld,
  otherPortsOf,
  type PortSort,
  processLabel,
  sortPorts,
} from "./portRules";

const entry = (port: number, pid: number, rest: Partial<PortEntry> = {}): PortEntry => ({
  port,
  pid,
  addresses: ["127.0.0.1"],
  processName: "node.exe",
  path: null,
  identity: `${pid}-1`,
  owner: null,
  blocked: null,
  ...rest,
});

const own = (projectName: string, commandName: string): Partial<PortEntry> => ({
  owner: { projectId: "p", projectName, commandId: "c", commandName },
});

const portsOf = (entries: readonly PortEntry[]) => entries.map((item) => item.port);

test("addressHint", () => {
  expect(addressHint(["0.0.0.0"])).toBe("All interfaces");
  expect(addressHint(["::"])).toBe("All interfaces");
  // One open address is enough to be reachable from outside.
  expect(addressHint(["127.0.0.1", "::"])).toBe("All interfaces");
  expect(addressHint(["127.0.0.1", "::1"])).toBe("This computer only");
  expect(addressHint(["127.0.0.2"])).toBe("This computer only");
  expect(addressHint(["192.168.1.20"])).toBeNull();
  expect(addressHint(["127.0.0.1", "192.168.1.20"])).toBeNull();
  expect(addressHint(["fe80::1"])).toBeNull();
  expect(addressHint([])).toBeNull();
});

describe("filterPorts", () => {
  const entries = [
    entry(3000, 41, own("Shop", "dev")),
    entry(5432, 3300, { processName: "Postgres.exe" }),
    entry(8080, 77),
  ];
  const find = (query: string, onlyMine = false) => portsOf(filterPorts(entries, query, onlyMine));

  test("matches port, process, PID and project", () => {
    expect(find("8080")).toEqual([8080]);
    expect(find("postgres")).toEqual([5432]);
    expect(find("77")).toEqual([8080]);
    expect(find("shop: DEV")).toEqual([3000]);
    // PID 3300 and port 3000.
    expect(find("300")).toEqual([3000, 5432]);
  });

  test("ignores spaces around the text and treats it as plain text", () => {
    expect(find("  node ")).toEqual([3000, 8080]);
    expect(find("")).toEqual([3000, 5432, 8080]);
    expect(find(".*")).toEqual([]);
  });

  test("can be limited to the user's projects", () => {
    expect(find("", true)).toEqual([3000]);
    expect(find("8080", true)).toEqual([]);
  });
});

describe("sortPorts", () => {
  const entries = [
    entry(8080, 2, { processName: "node.exe" }),
    entry(443, 5, { processName: "Caddy.exe" }),
    entry(9000, 3, { processName: "api10.exe", ...own("Shop", "api") }),
    entry(3000, 4, { processName: "api9.exe", ...own("Blog", "dev") }),
    entry(8080, 1, { processName: "node.exe" }),
  ];
  const sorted = (key: PortSort["key"], descending = false) =>
    sortPorts(entries, { key, descending });

  test("by port, as numbers", () => {
    expect(portsOf(sorted("port"))).toEqual([443, 3000, 8080, 8080, 9000]);
    expect(portsOf(sorted("port", true))).toEqual([9000, 8080, 8080, 3000, 443]);
  });

  test("by process, ignoring case and with numbers in order", () => {
    expect(portsOf(sorted("process"))).toEqual([3000, 9000, 443, 8080, 8080]);
  });

  test("ports without a project stay last in both directions", () => {
    expect(portsOf(sorted("project"))).toEqual([3000, 9000, 443, 8080, 8080]);
    expect(portsOf(sorted("project", true))).toEqual([9000, 3000, 443, 8080, 8080]);
  });

  test("equal entries keep one order, so rows do not swap on a refresh", () => {
    const pids = (list: PortEntry[]) => list.filter((e) => e.port === 8080).map((e) => e.pid);
    expect(pids(sorted("process"))).toEqual([1, 2]);
    expect(pids(sortPorts(entries.toReversed(), { key: "process", descending: true }))).toEqual([
      1, 2,
    ]);
  });
});

test("processLabel makes invisible and direction-changing characters visible", () => {
  expect(processLabel(entry(1, 1, { processName: "a\u202Eexe.txt" }))).toBe("a\uFFFDexe.txt");
  expect(processLabel(entry(1, 1, { processName: "" }))).toBe("Unknown program");
  expect(processLabel(entry(1, 1, { processName: "<b>x</b>.exe" }))).toBe("<b>x</b>.exe");
});

test("otherPortsOf lists each other port of the same process once", () => {
  const entries = [
    entry(9229, 7),
    entry(8080, 7),
    entry(8081, 7),
    entry(8081, 7, { addresses: ["::1"] }),
    entry(8082, 7, { identity: "reused PID" }),
    entry(8083, 8),
  ];
  expect(otherPortsOf(entries[1]!, entries)).toEqual([8081, 9229]);
});

describe("findRetaken", () => {
  const before = [entry(3000, 10), entry(4000, 11)];

  test("finds a new process on the port", () => {
    expect(findRetaken(3000, before, [entry(3000, 12)])?.pid).toBe(12);
    // Same PID, but another process.
    expect(findRetaken(3000, before, [entry(3000, 10, { identity: "x" })])?.identity).toBe("x");
  });

  test("ignores a free port, other ports and the process itself", () => {
    expect(findRetaken(3000, before, [])).toBeNull();
    expect(findRetaken(3000, before, [entry(4000, 12)])).toBeNull();
    expect(findRetaken(3000, before, before)).toBeNull();
  });

  test("ignores a process that already shared the port", () => {
    const shared = [...before, entry(3000, 20, { addresses: ["::1"] })];
    expect(findRetaken(3000, shared, [entry(3000, 20, { addresses: ["::1"] })])).toBeNull();
  });

  test("a port held by a child of the stopped process is not a restart", () => {
    const held = entry(3000, 10, { identity: null, blocked: { reason: "ended", message: "" } });
    expect(findRetaken(3000, before, [held])).toBeNull();
    expect(isStillHeld(before[0]!, [held])).toBe(true);
    expect(isStillHeld(before[0]!, [entry(3000, 12)])).toBe(false);
  });

  test("ignores the user's own commands", () => {
    expect(findRetaken(3000, before, [entry(3000, 12, own("Shop", "dev"))])).toBeNull();
  });
});

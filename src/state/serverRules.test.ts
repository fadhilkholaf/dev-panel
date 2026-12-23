import { describe, expect, test } from "bun:test";
import type { AppError, Server, ServiceState, ServiceStatus } from "../lib/types";
import {
  CHECK_EVERY_MS,
  hostProblem,
  isLoginProblem,
  isReachable,
  judgeAnswer,
  nextCheckIn,
  NO_CHECK,
  pickService,
  restartBlocker,
  restartEffect,
  restartProblem,
  restoreServer,
  type ServerCheck,
  serviceAfter,
  serviceDescription,
  serviceDetails,
  serviceKey,
  SETTLE_MS,
  summarizeServer,
} from "./serverRules";

const server = (...services: string[]): Server => ({ id: "s", name: "s", host: "h", services });

const status = (
  unit: string,
  state: ServiceState,
  rest: Partial<ServiceStatus> = {},
): ServiceStatus => ({
  unit,
  state,
  subState: "",
  description: "",
  since: null,
  mainPid: null,
  restarts: null,
  result: null,
  ...rest,
});

const error: AppError = { code: "unreachable", message: "No answer" };
const checkedAt = 1_000_000;
const good: ServerCheck = { ...NO_CHECK, statuses: [], checkedAt };

describe("nextCheckIn", () => {
  test("checks a server that was just opened, but not at once", () => {
    expect(nextCheckIn(server("a"), undefined, checkedAt)).toBe(SETTLE_MS);
    expect(nextCheckIn(server("a"), { ...good, checkedAt: null }, checkedAt)).toBe(SETTLE_MS);
  });

  test("counts from the last good answer, also when the server was closed in between", () => {
    expect(nextCheckIn(server("a"), good, checkedAt)).toBe(CHECK_EVERY_MS);
    expect(nextCheckIn(server("a"), good, checkedAt + 20_000)).toBe(CHECK_EVERY_MS - 20_000);
    expect(nextCheckIn(server("a"), good, checkedAt + 3_600_000)).toBe(SETTLE_MS);
    expect(nextCheckIn(server("a"), good, checkedAt - 3_600_000)).toBe(CHECK_EVERY_MS);
  });

  test("never connects by itself after a failure or without services", () => {
    const later = checkedAt + 3_600_000;
    expect(nextCheckIn(server("a"), { ...good, error }, later)).toBeNull();
    expect(nextCheckIn(server("a"), { ...NO_CHECK, error }, later)).toBeNull();
    expect(nextCheckIn(server(), undefined, later)).toBeNull();
    expect(nextCheckIn(undefined, undefined, later)).toBeNull();
  });
});

describe("judgeAnswer", () => {
  const asked = server("a", "b");
  const answered = { failed: false, restarted: false };
  const failed = { failed: true, restarted: false };

  test("uses an answer about the server as it still is", () => {
    expect(judgeAnswer(asked, { ...asked, name: "renamed" }, answered)).toBe("use");
    expect(judgeAnswer(asked, asked, failed)).toBe("use");
  });

  test("does not use one about something else", () => {
    expect(judgeAnswer(asked, undefined, answered)).toBe("ignore");
    expect(judgeAnswer(asked, { ...asked, host: "other" }, answered)).toBe("ask_again");
    expect(judgeAnswer(asked, { ...asked, host: "other" }, failed)).toBe("ask_again");
    expect(judgeAnswer(asked, server("a", "b", "c"), answered)).toBe("ask_again");
    expect(judgeAnswer(asked, server("b"), answered)).toBe("ask_again");
    expect(judgeAnswer(asked, asked, { failed: false, restarted: true })).toBe("ask_again");
  });

  test("a failure is never followed by another login on the same host", () => {
    expect(judgeAnswer(asked, server("a"), failed)).toBe("use");
    expect(judgeAnswer(asked, asked, { failed: true, restarted: true })).toBe("use");
  });
});

test("isReachable only after a recent good answer that was not followed by a failure", () => {
  const now = good.checkedAt!;
  expect(isReachable(undefined, now)).toBe(false);
  expect(isReachable(good, now + CHECK_EVERY_MS)).toBe(true);
  expect(isReachable(good, now + 3 * CHECK_EVERY_MS)).toBe(false);
  expect(isReachable({ ...good, error }, now)).toBe(false);
  expect(isReachable({ ...good, onRequest: true }, now)).toBe(false);
  expect(isReachable({ ...good, checkedAt: null }, now)).toBe(false);
  expect(isReachable(NO_CHECK, now)).toBe(false);
});

test("a restart that could not log in ends the automatic checks", () => {
  expect(nextCheckIn(server("a"), { ...good, onRequest: true }, good.checkedAt!)).toBeNull();
  expect(isLoginProblem("host_key_changed")).toBe(true);
  // The server was reached, or may have been.
  expect(isLoginProblem("remote")).toBe(false);
  expect(isLoginProblem("unconfirmed")).toBe(false);
});

describe("selection", () => {
  test("pickService prefers the remembered service, then the first", () => {
    expect(pickService(server("a", "b"), "b")).toBe("b");
    expect(pickService(server("a", "b"), "gone")).toBe("a");
    expect(pickService(server(), "a")).toBeNull();
  });

  test("restoreServer opens what was open last, or falls back", () => {
    const servers = [
      { ...server("a", "b"), id: "s1" },
      { ...server("c", "d"), id: "s2" },
      { ...server(), id: "s3" },
    ];
    expect(restoreServer(servers, "s2", "d")).toEqual({
      selectedServerId: "s2",
      selectedServices: { s2: "d" },
    });
    expect(restoreServer(servers, "s2", "gone").selectedServices).toEqual({ s2: "c" });
    expect(restoreServer(servers, "gone", "d")).toEqual({
      selectedServerId: "s1",
      selectedServices: { s1: "a" },
    });
    expect(restoreServer(servers, "s3", null)).toEqual({
      selectedServerId: "s3",
      selectedServices: {},
    });
    expect(restoreServer([], "s1", "a")).toEqual({ selectedServerId: null, selectedServices: {} });
  });

  test("serviceAfter takes the next service, then the previous one", () => {
    expect(serviceAfter(["a", "b", "c"], "b")).toBe("c");
    expect(serviceAfter(["a", "b"], "b")).toBe("a");
    expect(serviceAfter(["a"], "a")).toBeNull();
  });
});

describe("wording", () => {
  test("serviceDetails gives what the server said, as plain text", () => {
    const running = { subState: "running", mainPid: 12, restarts: 1, since: "Tue \u202E08:11" };
    expect(serviceDetails(status("a", "active", running))).toEqual([
      "running",
      "PID 12",
      "restarted once by systemd",
      "since Tue \uFFFD08:11",
    ]);
    const failed = { subState: "failed", result: "oom-kill", restarts: 5 };
    expect(serviceDetails(status("a", "failed", failed))).toEqual([
      "failed",
      "result: oom-kill",
      "restarted 5 times by systemd",
    ]);
    expect(serviceDetails(status("a", "active", { restarts: 0, since: " " }))).toEqual([]);
  });

  test("serviceDetails explains a service that cannot run", () => {
    expect(serviceDetails(status("a", "not_found", { subState: "dead" })).join()).toContain("spelling");
    expect(serviceDetails(status("a", "masked", { subState: "dead" })).join()).toContain("unmasked");
  });

  test("serviceDescription leaves out what only repeats the name", () => {
    expect(serviceDescription(status("a.service", "active", { description: "a.service" }))).toBeNull();
    expect(serviceDescription(status("a.service", "active"))).toBeNull();
    expect(serviceDescription(status("a", "active", { description: "Web\u0007" }))).toBe("Web\uFFFD");
  });

  test("summarizeServer says the most important thing", () => {
    const none = new Map();
    const both = server("a", "b");
    const check = (a: ServiceState, b: ServiceState): ServerCheck => ({
      ...good,
      statuses: [status("a", a), status("b", b)],
    });
    const text = (...args: Parameters<typeof summarizeServer>) => summarizeServer(...args).text;
    expect(text(server(), undefined, none)).toBe("No services");
    expect(text(both, undefined, none)).toBe("");
    expect(text(both, check("active", "inactive"), none)).toBe("1 of 2 active");
    expect(text(both, check("not_found", "failed"), none)).toBe("1 failed");
    expect(text(both, check("not_found", "active"), none)).toBe("1 not found");
    expect(text(both, { ...check("failed", "failed"), error }, none)).toBe("Not connected");
    const restarts = new Map([[serviceKey("s", "a"), { error: null }]]);
    expect(text(both, check("failed", "active"), restarts)).toBe("Restarting");
    expect(text(both, undefined, restarts.set(serviceKey("s", "b"), { error } as never))).toBe(
      "Restart problem",
    );
  });
});

describe("restart", () => {
  test("is possible unless it cannot work or is going on", () => {
    for (const state of ["active", "inactive", "failed", "activating", "unknown"] as const) {
      expect(restartBlocker(state, undefined)).toBeNull();
      expect(restartBlocker(state, { error })).toBeNull();
      expect(restartBlocker(state, { error: null })).toContain("already");
    }
    expect(restartBlocker(undefined, undefined)).toBeNull();
    expect(restartBlocker("not_found", undefined)).not.toBeNull();
    expect(restartBlocker("masked", undefined)).not.toBeNull();
  });

  test("says that it starts a service that is not running", () => {
    expect(restartEffect("active")).toContain("stops and starts again");
    expect(restartEffect("inactive")).toContain("starts it");
    expect(restartEffect("failed")).toContain("starts it");
    expect(restartEffect(undefined)).toContain("not known");
  });

  test("does not call an unconfirmed restart a failure", () => {
    expect(restartProblem("a", "remote")).toBe("Could not restart a");
    expect(restartProblem("a", "unconfirmed")).toContain("not known");
  });
});

test("hostProblem catches a user name and a port, and leaves the rest to the backend", () => {
  expect(hostProblem("deploy@web")).toContain("user name");
  expect(hostProblem("web:2222")).toContain("port");
  for (const host of ["", "web", "web.example.com", "203.0.113.20", "2001:db8::1", "::1"]) {
    expect(hostProblem(host)).toBeNull();
  }
});

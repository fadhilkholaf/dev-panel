// Pure decisions about servers and their services. No React, no IPC.
import { plainLine } from "../lib/plainText";
import type { AppError, Server, ServiceState, ServiceStatus } from "../lib/types";

export interface ServerCheck {
  /** From the last check that worked. Null if there was none. */
  statuses: readonly ServiceStatus[] | null;
  /** Epoch milliseconds of that check. Null when a new one is due, e.g. for an added service. */
  checkedAt: number | null;
  /** Why the last check failed. `statuses` may still hold older ones. */
  error: AppError | null;
  /** A restart could not log in since the last check, so connect only when the user asks. */
  onRequest: boolean;
}

export const NO_CHECK: ServerCheck = {
  statuses: null,
  checkedAt: null,
  error: null,
  onRequest: false,
};

/** `error` is null while the service is being restarted. */
export interface Restart {
  error: AppError | null;
}

export const serviceKey = (serverId: string, unit: string) => `${serverId} ${unit}`;
export const isRestarting = (restart: Restart | undefined) => restart?.error === null;

// ---- When to connect ----

export const CHECK_EVERY_MS = 30_000;
/** Lets someone click through the list without logging in to every server on the way. */
export const SETTLE_MS = 300;

/**
 * How long to wait before checking the open server by itself, or null to leave it. Never after a
 * failure: every attempt is a login on a real server, and repeated ones can get the user banned.
 */
export function nextCheckIn(
  server: Server | undefined,
  check: ServerCheck | undefined,
  now: number,
): number | null {
  if (!server || server.services.length === 0) return null;
  const { error, onRequest, checkedAt } = check ?? NO_CHECK;
  if (error !== null || onRequest) return null;
  if (checkedAt === null) return SETTLE_MS;
  // The clock can be set back while the app is open.
  const age = Math.max(0, now - checkedAt);
  return Math.max(SETTLE_MS, CHECK_EVERY_MS - age);
}

/**
 * What to do with an answer, given the server when it was asked and now. `restarted` = one of its
 * services was restarted in between.
 */
export function judgeAnswer(
  asked: Server,
  current: Server | undefined,
  { failed, restarted }: { failed: boolean; restarted: boolean },
): "use" | "ask_again" | "ignore" {
  if (!current) return "ignore";
  if (current.host !== asked.host) return "ask_again";
  // Whatever services it was asked for, the server cannot be reached. Asking again would be the
  // automatic retry that must not happen.
  if (failed) return "use";
  return !restarted && current.services.join() === asked.services.join() ? "use" : "ask_again";
}

/**
 * Whether opening a log may connect by itself. An answer from long ago does not count: the check
 * that is due anyway goes first, so that a server that is gone costs one failed login, not two.
 */
export function isReachable(check: ServerCheck | undefined, now: number): boolean {
  if (!check || check.checkedAt === null || check.error !== null || check.onRequest) return false;
  // Some room for a regular check that is on its way.
  return now - check.checkedAt < 2 * CHECK_EVERY_MS;
}

/** Problems that mean ssh never got to run anything, so another login would fail as well. */
export const isLoginProblem = (code: AppError["code"]) =>
  ["host_key_unknown", "host_key_changed", "ssh_auth", "unreachable", "ssh"].includes(code);

// ---- Selection ----

/** The service to show when a server opens: the last one viewed, else the first. */
export function pickService(server: Server, remembered: string | null | undefined): string | null {
  const { services } = server;
  return services.find((unit) => unit === remembered) ?? services[0] ?? null;
}

/** What to open at startup: the last server and service, or the first ones if they are gone. */
export function restoreServer(
  servers: readonly Server[],
  serverId: string | null,
  unit: string | null,
): { selectedServerId: string | null; selectedServices: Record<string, string> } {
  const server = servers.find((item) => item.id === serverId) ?? servers[0];
  if (!server) return { selectedServerId: null, selectedServices: {} };
  const service = pickService(server, unit);
  return {
    selectedServerId: server.id,
    selectedServices: service === null ? {} : { [server.id]: service },
  };
}

/** The service that takes over when `unit` is removed. */
export function serviceAfter(services: readonly string[], unit: string): string | null {
  const index = services.indexOf(unit);
  return services[index + 1] ?? services[index - 1] ?? null;
}

// ---- Wording ----

export const SERVICE_LABELS: Record<ServiceState, string> = {
  active: "Active",
  inactive: "Inactive",
  failed: "Failed",
  activating: "Starting",
  deactivating: "Stopping",
  reloading: "Reloading",
  not_found: "Not found",
  masked: "Masked",
  unknown: "Unknown",
};

/** What is worth knowing beyond the state, most important first. */
export function serviceDetails(status: ServiceStatus): string[] {
  if (status.state === "not_found") {
    return ["The server has no service with this name. Check the spelling."];
  }
  if (status.state === "masked") {
    return ["Blocked on the server (masked), so it cannot be started until it is unmasked there."];
  }
  const { subState, result, mainPid, restarts, since } = status;
  return [
    plainLine(subState),
    result === null ? "" : `result: ${plainLine(result)}`,
    mainPid === null ? "" : `PID ${mainPid}`,
    restarts === null || restarts === 0
      ? ""
      : `restarted ${restarts === 1 ? "once" : `${restarts} times`} by systemd`,
    since === null || plainLine(since) === "" ? "" : `since ${plainLine(since)}`,
  ].filter((part) => part !== "");
}

/** Null if there is none worth showing: systemd repeats the name if a service has none. */
export function serviceDescription(status: ServiceStatus): string | null {
  const text = plainLine(status.description);
  return text === "" || text === status.unit ? null : text;
}

/** The one thing to know about a server in the list. Empty until something is known. */
export function summarizeServer(
  server: Server,
  check: ServerCheck | undefined,
  restarts: ReadonlyMap<string, Restart>,
): { text: string; problem: boolean } {
  const { services, id } = server;
  if (services.length === 0) return { text: "No services", problem: false };
  if (check?.error) return { text: "Not connected", problem: true };
  const restartOf = (unit: string) => restarts.get(serviceKey(id, unit));
  if (services.some((unit) => restartOf(unit)?.error)) {
    return { text: "Restart problem", problem: true };
  }
  if (services.some((unit) => isRestarting(restartOf(unit)))) {
    return { text: "Restarting", problem: false };
  }
  if (!check?.statuses) return { text: "", problem: false };
  const count = (state: ServiceState) =>
    check.statuses?.filter((status) => status.state === state).length ?? 0;
  if (count("failed") > 0) return { text: `${count("failed")} failed`, problem: true };
  if (count("not_found") > 0) return { text: `${count("not_found")} not found`, problem: true };
  return { text: `${count("active")} of ${services.length} active`, problem: false };
}

// ---- Restart ----

/** Why a service cannot be restarted now, or null. */
export function restartBlocker(
  state: ServiceState | undefined,
  restart: Restart | undefined,
): string | null {
  if (isRestarting(restart)) return "This service is already restarting.";
  if (state === "not_found") return "The server has no service with this name.";
  if (state === "masked") return "This service is masked on the server, so it cannot be started.";
  return null;
}

/** What a restart does to a service in this state. `state` is undefined if it is not known. */
export function restartEffect(state: ServiceState | undefined): string {
  switch (state) {
    case "active":
    case "activating":
    case "reloading":
      return "It stops and starts again, so it is not available for a moment.";
    case "inactive":
      return "It is not running now. This starts it.";
    case "failed":
      return "It has failed and is not running now. This starts it again.";
    default:
      return "Its current state is not known. If it is running, it stops and starts again. If not, this starts it.";
  }
}

/** Does not claim a failure that nobody can be sure of. */
export const restartProblem = (unit: string, code: AppError["code"]) =>
  code === "unconfirmed"
    ? `It is not known whether ${unit} restarted`
    : `Could not restart ${unit}`;

// ---- Input ----

/** The mistakes that are easy to recognise. The backend checks the rest. */
export function hostProblem(host: string): string | null {
  if (host.includes("@")) {
    return "Leave out the user name. Set it for this host in your SSH config.";
  }
  if (/^[^:]+:\d+$/.test(host)) return "Leave out the port. Set it for this host in your SSH config.";
  return null;
}

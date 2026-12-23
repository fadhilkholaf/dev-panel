// Pure decisions about site checks. No React, no IPC.
import { plainLine } from "../lib/plainText";
import type { Site, SiteState, SiteStatus } from "../lib/types";

export type SiteStatuses = ReadonlyMap<string, SiteStatus>;

/** Ignores what is older than what is held. Returns `current` itself if nothing changed. */
export function mergeSiteStatuses(
  current: SiteStatuses,
  incoming: readonly SiteStatus[],
): SiteStatuses {
  let next: Map<string, SiteStatus> | null = null;
  for (const status of incoming) {
    const held = (next ?? current).get(status.siteId);
    if (held && held.revision >= status.revision) continue;
    next ??= new Map(current);
    next.set(status.siteId, status);
  }
  return next ?? current;
}

export const SITE_LABELS: Record<SiteState, string> = {
  checking: "Checking",
  up: "Up",
  down: "Down",
  offline: "Offline",
};

/** Only the time if it was today. */
export function formatMoment(ms: number, now: number): string {
  const moment = new Date(ms);
  return moment.toDateString() === new Date(now).toDateString()
    ? moment.toLocaleTimeString()
    : moment.toLocaleString();
}

/** What is known beyond the state, and when it was found out. */
export function siteDetails(status: SiteStatus | undefined, now: number): string {
  if (!status || status.checkedAt === null) return "";
  const { state, httpStatus, responseMs, since, checkedAt } = status;
  return [
    state === "down" && since !== null ? `down since ${formatMoment(since, now)}` : "",
    httpStatus === null ? "" : `HTTP ${httpStatus}`,
    responseMs === null ? "" : `${responseMs} ms`,
    `checked at ${formatMoment(checkedAt, now)}`,
  ]
    .filter((part) => part !== "")
    .join(" · ");
}

/** Why the last check failed, in words that fit the state. */
export function siteProblem(status: SiteStatus | undefined): string | null {
  if (!status || status.message === null) return null;
  if (status.state === "offline") return "This computer has no connection, so the site could not be checked.";
  const message = plainLine(status.message);
  return status.confirming ? `${message} Checking again to be sure.` : message;
}

/** The one thing to know about all sites. */
export function summarizeSites(
  sites: readonly Site[],
  statuses: SiteStatuses,
): { text: string; problem: boolean } {
  if (sites.length === 0) return { text: "No sites", problem: false };
  const count = (state: SiteState) =>
    sites.filter((site) => statuses.get(site.id)?.state === state).length;
  if (count("down") > 0) return { text: `${count("down")} down`, problem: true };
  if (count("offline") > 0) return { text: "Offline", problem: false };
  if (count("up") === 0) return { text: "Checking", problem: false };
  return { text: `${count("up")} of ${sites.length} up`, problem: false };
}

const INTERVALS = [30, 60, 300, 900, 1800, 3600];
const TIMEOUTS = [5, 10, 20, 30, 60];
export const DEFAULT_INTERVAL = 60;
export const DEFAULT_TIMEOUT = 10;

/** Also offers the current value if it is an unusual one from an edited settings file. */
const withCurrent = (choices: readonly number[], current: number) =>
  [...new Set([...choices, current])].sort((a, b) => a - b);

export const intervalChoices = (current: number) => withCurrent(INTERVALS, current);
export const timeoutChoices = (current: number) => withCurrent(TIMEOUTS, current);

/** "30 seconds", "1 minute", "1 hour". */
export function formatSeconds(seconds: number): string {
  const [amount, unit] =
    seconds % 3600 === 0
      ? [seconds / 3600, "hour"]
      : seconds % 60 === 0
        ? [seconds / 60, "minute"]
        : [seconds, "second"];
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
}

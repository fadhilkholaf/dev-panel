// Pure decisions about listening ports. No React, no IPC.
import { foldCase } from "../lib/logBuffer";
import { plainLine } from "../lib/plainText";
import type { PortEntry } from "../lib/types";

export type PortSortKey = "port" | "process" | "project";

export interface PortSort {
  key: PortSortKey;
  descending: boolean;
}

export const portKey = (entry: PortEntry) => `${entry.port} ${entry.pid} ${entry.identity ?? ""}`;

/** Program names are untrusted. */
export const processLabel = (entry: PortEntry): string =>
  plainLine(entry.processName) || "Unknown program";

export const ownerLabel = ({ owner }: PortEntry): string =>
  owner === null ? "" : `${owner.projectName}: ${owner.commandName}`;

const isAnyAddress = (address: string) => address === "0.0.0.0" || address === "::";
const isLoopback = (address: string) => /^(::ffff:)?127\./i.test(address) || address === "::1";

/** Who can connect, in words. Null when the addresses already say it best. */
export function addressHint(addresses: readonly string[]): string | null {
  if (addresses.some(isAnyAddress)) return "All interfaces";
  if (addresses.length > 0 && addresses.every(isLoopback)) return "This computer only";
  return null;
}

export function filterPorts(
  entries: readonly PortEntry[],
  query: string,
  onlyMine: boolean,
): PortEntry[] {
  const needle = foldCase(query.trim());
  return entries.filter((entry) => {
    if (onlyMine && entry.owner === null) return false;
    return [String(entry.port), String(entry.pid), processLabel(entry), ownerLabel(entry)].some(
      (text) => foldCase(text).includes(needle),
    );
  });
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/** Entries without a project come last in both directions. Ties are in port order. */
export function sortPorts(entries: readonly PortEntry[], sort: PortSort): PortEntry[] {
  const direction = sort.descending ? -1 : 1;
  const compare = (a: PortEntry, b: PortEntry): number => {
    switch (sort.key) {
      case "port":
        return direction * (a.port - b.port);
      case "process":
        return direction * collator.compare(processLabel(a), processLabel(b));
      case "project":
        if (a.owner === null || b.owner === null) {
          return Number(a.owner === null) - Number(b.owner === null);
        }
        return direction * collator.compare(ownerLabel(a), ownerLabel(b));
    }
  };
  return entries.toSorted((a, b) => compare(a, b) || a.port - b.port || a.pid - b.pid);
}

const isSameProcess = (a: PortEntry, b: PortEntry) => a.pid === b.pid && a.identity === b.identity;

/** The other ports that close when the process behind `entry` ends. */
export function otherPortsOf(entry: PortEntry, entries: readonly PortEntry[]): number[] {
  const ports = entries
    .filter((item) => item.port !== entry.port && isSameProcess(item, entry))
    .map((item) => item.port);
  return [...new Set(ports)].sort((a, b) => a - b);
}

/** Whether a port stayed in use after `stopped` ended, because a child of it has the socket too. */
export const isStillHeld = (stopped: PortEntry, after: readonly PortEntry[]) =>
  after.some(
    (entry) =>
      entry.port === stopped.port &&
      entry.pid === stopped.pid &&
      entry.blocked?.reason === "ended",
  );

/**
 * The process that took `port` over after a stop. `before` is the list from before the stop:
 * whoever already listened on the port then (on another address) did not take it over. Neither did
 * one of the user's own commands.
 */
export function findRetaken(
  port: number,
  before: readonly PortEntry[],
  after: readonly PortEntry[],
): PortEntry | null {
  const known = before.filter((entry) => entry.port === port);
  return (
    after.find(
      (entry) =>
        entry.port === port &&
        entry.owner === null &&
        entry.blocked?.reason !== "ended" &&
        !known.some((item) => isSameProcess(item, entry)),
    ) ?? null
  );
}

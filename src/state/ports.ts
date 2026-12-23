// The list of listening ports. It is loaded only while the Ports tab is open and the window visible.
import * as ipc from "../lib/ipc";
import { serialize } from "../lib/serialize";
import type { PortEntry } from "../lib/types";
import { openDialog, runCommand } from "./actions";
import { findRetaken, isStillHeld, otherPortsOf, processLabel } from "./portRules";
import { getStore, NO_PORTS, update } from "./store";

const REFRESH_MS = 5000;
/** How long a port is watched after a stop: a supervisor may take a moment to restart things. */
const RETAKEN_MS = 15_000;

let watching = false;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Goes up when an answer that is still on its way would be out of date. */
let epoch = 0;
let recentStops: { stopped: PortEntry; before: readonly PortEntry[]; until: number }[] = [];

const load = serialize(async () => {
  if (!watching) return;
  const asked = epoch;
  try {
    const entries = await ipc.listPorts();
    if (asked === epoch) showEntries(entries);
  } catch (error) {
    if (asked !== epoch) return;
    update({ ports: { ...getStore().ports, error: ipc.toAppError(error).message } });
  }
});

function showEntries(entries: PortEntry[]) {
  const now = Date.now();
  let { notices } = getStore().ports;
  recentStops = recentStops.filter(({ stopped, before, until }) => {
    // The list may not have been read for hours if the window was hidden.
    if (now > until + REFRESH_MS) return false;
    const { port } = stopped;
    const taker = findRetaken(port, before, entries);
    const text = taker
      ? `Port ${port} is in use again, now by ${processLabel(taker)} (PID ${taker.pid}). Something seems to restart it automatically.`
      : isStillHeld(stopped, entries)
        ? `Port ${port} is still in use. ${processLabel(stopped)} (PID ${stopped.pid}) ended, but a process it started still holds the port.`
        : null;
    if (text === null) return until > now;
    notices = [...notices.filter((notice) => notice.port !== port), { port, text }];
    return false;
  });
  update({ ports: { entries, error: null, notices } });
}

/** Never rejects: failures are part of the shown state. */
export async function refreshPorts(): Promise<void> {
  clearTimeout(timer);
  await load();
  clearTimeout(timer);
  if (watching) timer = setTimeout(() => void refreshPorts(), REFRESH_MS);
}

/** Keeps the list up to date until the returned function is called. */
export function watchPorts(): () => void {
  watching = true;
  void refreshPorts();
  return () => {
    watching = false;
    epoch += 1;
    clearTimeout(timer);
  };
}

/** An old list is of no use the next time the tab is opened. */
export function forgetPorts() {
  recentStops = [];
  update({ ports: NO_PORTS });
}

function refreshAfterStop() {
  epoch += 1;
  if (watching) void refreshPorts();
}

export async function stopOwnPort(commandId: string) {
  await runCommand("stop", commandId);
  refreshAfterStop();
}

/** The dialog keeps this entry, whatever the list shows later. */
export function askToEndProcess(entry: PortEntry) {
  const otherPorts = otherPortsOf(entry, getStore().ports.entries ?? []);
  openDialog({ kind: "end-process", entry, otherPorts });
}

/** Rejects on failure, so the dialog can show why. */
export async function endProcess(entry: PortEntry) {
  const before = getStore().ports.entries ?? [];
  dismissPortNotice(entry.port);
  try {
    await ipc.endPortProcess(entry);
  } catch (error) {
    if (isGone(ipc.toAppError(error).code)) refreshAfterStop();
    throw error;
  }
  recentStops = [
    ...recentStops.filter((stop) => stop.stopped.port !== entry.port),
    // The entry itself may have left the list while the dialog was open.
    { stopped: entry, before: [...before, entry], until: Date.now() + RETAKEN_MS },
  ];
  update({ announcement: `${processLabel(entry)} stopped` });
  refreshAfterStop();
}

/** The process that the user agreed to stop no longer exists. */
export const isGone = (code: string | null) => code === "not_found" || code === "process_changed";

export function dismissPortNotice(port: number) {
  const { ports } = getStore();
  update({ ports: { ...ports, notices: ports.notices.filter((notice) => notice.port !== port) } });
}

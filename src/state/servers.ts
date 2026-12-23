// The user's servers and what is known about their services. Every request that reaches a server is
// a login there, so all of them start here (or in useServiceLogs.ts) and as few as possible.
import * as ipc from "../lib/ipc";
import type { Server, ServerInput } from "../lib/types";
import { openDialog } from "./actions";
import { neighbourOf } from "./rules";
import {
  isLoginProblem,
  isRestarting,
  judgeAnswer,
  nextCheckIn,
  NO_CHECK,
  pickService,
  type Restart,
  restartBlocker,
  type ServerCheck,
  serviceAfter,
  serviceKey,
} from "./serverRules";
import { findServer, getStore, update } from "./store";

// ---- Selection ----

export function selectServer(serverId: string | null) {
  update({ selectedServerId: serverId, sitesOpen: false });
  const server = findServer(serverId);
  if (!server) return;
  const unit = pickService(server, getStore().selectedServices[server.id]);
  if (unit !== null) selectService(server.id, unit);
}

export function selectService(serverId: string, unit: string) {
  const { selectedServices } = getStore();
  if (selectedServices[serverId] === unit) return;
  update({ selectedServices: { ...selectedServices, [serverId]: unit } });
}

export function moveServiceSelection(step: 1 | -1) {
  const { selectedServerId, selectedServices, sitesOpen } = getStore();
  const server = findServer(selectedServerId);
  if (!server || sitesOpen) return;
  const index = server.services.indexOf(selectedServices[server.id] ?? "");
  const next = server.services[index + step];
  if (next !== undefined) selectService(server.id, next);
}

// ---- Status ----

/** The server that is open on screen. */
let watched: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const inFlight = new Map<string, Promise<void>>();
/** Servers on which a service was restarted after the request in flight was sent. */
const restartedSince = new Set<string>();

/** Keeps the statuses of one server up to date until the returned function is called. */
export function watchServer(serverId: string): () => void {
  watched = serverId;
  schedule();
  return () => {
    watched = null;
    clearTimeout(timer);
  };
}

function schedule() {
  clearTimeout(timer);
  // The end of a check schedules the next one.
  if (watched === null || inFlight.has(watched)) return;
  const serverId = watched;
  const delay = nextCheckIn(findServer(serverId), getStore().checks.get(serverId), Date.now());
  if (delay !== null) timer = setTimeout(() => void checkServer(serverId), delay);
}

/**
 * Asks the server for the statuses now, or joins the request that is already on its way. Never
 * rejects: failures are part of the shown state.
 */
export function checkServer(serverId: string): Promise<void> {
  const running = inFlight.get(serverId);
  if (running) return running;
  const request = ask(serverId).finally(() => {
    inFlight.delete(serverId);
    schedule();
  });
  inFlight.set(serverId, request);
  return request;
}

async function ask(serverId: string): Promise<void> {
  const asked = findServer(serverId);
  if (!asked || asked.services.length === 0) return;
  restartedSince.delete(serverId);
  const answer = await ipc.serverStatus(serverId).then(
    (statuses) => ({ statuses, checkedAt: Date.now(), error: null, onRequest: false }),
    (error: unknown) => ({ error: ipc.toAppError(error), onRequest: false }),
  );
  const verdict = judgeAnswer(asked, findServer(serverId), {
    failed: answer.error !== null,
    restarted: restartedSince.has(serverId),
  });
  if (verdict === "use") setCheck(serverId, answer);
  if (verdict === "ask_again") await ask(serverId);
}

function setCheck(serverId: string, patch: Partial<ServerCheck>) {
  const { checks } = getStore();
  const check = { ...(checks.get(serverId) ?? NO_CHECK), ...patch };
  update({ checks: new Map(checks).set(serverId, check) });
}

export async function refreshServer(server: Server) {
  await checkServer(server.id);
  if (getStore().checks.get(server.id)?.error === null) {
    update({ announcement: `Status of ${server.name} updated` });
  }
}

// ---- Restart ----

export function askToRestart(serverId: string, unit: string) {
  const { checks, restarts } = getStore();
  const status = checks.get(serverId)?.statuses?.find((item) => item.unit === unit);
  if (restartBlocker(status?.state, restarts.get(serviceKey(serverId, unit))) !== null) return;
  openDialog({ kind: "restart-service", serverId, unit });
}

/** Call it only after the user has confirmed. Never rejects: a problem is shown at the service. */
export async function restartService(server: Server, unit: string) {
  const key = serviceKey(server.id, unit);
  if (isRestarting(getStore().restarts.get(key))) return;
  setRestart(key, { error: null });
  try {
    await ipc.restartService(server.id, unit);
  } catch (cause) {
    const error = ipc.toAppError(cause);
    setRestart(key, { error });
    // The server was reached and may have changed something. After other problems, connecting
    // again is up to the user.
    if (error.code === "remote") await checkAfterRestart(server.id);
    if (isLoginProblem(error.code)) {
      setCheck(server.id, { onRequest: true });
      schedule();
    }
    return;
  }
  update({ announcement: `${unit} restarted on ${server.name}` });
  // Still shown as restarting, because the old state would look like the outcome.
  await checkAfterRestart(server.id);
  setRestart(key, null);
}

function checkAfterRestart(serverId: string) {
  restartedSince.add(serverId);
  return checkServer(serverId);
}

export const dismissRestartProblem = (serverId: string, unit: string) =>
  setRestart(serviceKey(serverId, unit), null);

function setRestart(key: string, restart: Restart | null) {
  const restarts = new Map(getStore().restarts);
  if (restart) restarts.set(key, restart);
  else restarts.delete(key);
  update({ restarts });
}

// ---- Changes to the list. They reject on failure, so the dialog can show why. ----

export async function saveServer(input: ServerInput) {
  const previous = findServer(input.id);
  const server = await ipc.saveServer(input);
  const { servers, checks, restarts } = getStore();
  if (!previous) {
    update({ servers: [...servers, server] });
    selectServer(server.id);
    return;
  }
  if (previous.host !== server.host) {
    // What is known is about another machine.
    const others = new Map(checks);
    others.delete(server.id);
    const keys = new Set(server.services.map((unit) => serviceKey(server.id, unit)));
    update({
      checks: others,
      restarts: new Map([...restarts].filter(([key]) => !keys.has(key))),
    });
  }
  replaceServer(server);
}

export async function removeServer(serverId: string) {
  await ipc.removeServer(serverId);
  const { servers, selectedServerId, selectedServices, checks, restarts } = getStore();
  const { [serverId]: _removed, ...otherSelections } = selectedServices;
  const next = neighbourOf(servers, serverId);
  const units = findServer(serverId)?.services ?? [];
  const keys = new Set(units.map((unit) => serviceKey(serverId, unit)));
  update({
    servers: servers.filter((server) => server.id !== serverId),
    selectedServices: otherSelections,
    checks: new Map([...checks].filter(([id]) => id !== serverId)),
    restarts: new Map([...restarts].filter(([key]) => !keys.has(key))),
  });
  if (selectedServerId === serverId) selectServer(next?.id ?? null);
}

export async function addService(serverId: string, unit: string) {
  const known = new Set(findServer(serverId)?.services);
  const server = await ipc.addService(serverId, unit);
  // After a failure the user decides when to connect again, so the error stays.
  setCheck(serverId, { checkedAt: null });
  replaceServer(server);
  const added = server.services.find((item) => !known.has(item));
  if (added !== undefined) selectService(serverId, added);
}

export async function removeService(serverId: string, unit: string) {
  const next = serviceAfter(findServer(serverId)?.services ?? [], unit);
  const server = await ipc.removeService(serverId, unit);
  const { selectedServices, checks } = getStore();
  if (selectedServices[serverId] === unit) {
    const { [serverId]: _removed, ...others } = selectedServices;
    update({ selectedServices: next === null ? others : { ...others, [serverId]: next } });
  }
  const statuses = checks.get(serverId)?.statuses?.filter((status) => status.unit !== unit) ?? null;
  setCheck(serverId, { statuses });
  setRestart(serviceKey(serverId, unit), null);
  replaceServer(server);
}

function replaceServer(server: Server) {
  update({ servers: getStore().servers.map((item) => (item.id === server.id ? server : item)) });
  if (watched === server.id) schedule();
}

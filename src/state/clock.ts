import { useState, useSyncExternalStore } from "react";

// One timer for every uptime on screen. It exists only while something is subscribed (a running
// command is shown) and the window is visible.
const listeners = new Set<() => void>();
let now = 0;
let timer: ReturnType<typeof setInterval> | null = null;

function tick() {
  now = Date.now();
  for (const listener of listeners) listener();
}

function adjustTimer() {
  const wanted = listeners.size > 0 && document.visibilityState === "visible";
  if (wanted && timer === null) {
    tick();
    timer = setInterval(tick, 1000);
  } else if (!wanted && timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) document.addEventListener("visibilitychange", adjustTimer);
  listeners.add(listener);
  adjustTimer();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) document.removeEventListener("visibilitychange", adjustTimer);
    adjustTimer();
  };
}

export function useNow(): number {
  // The shared value is stale until the first subscriber starts the timer.
  const [mountedAt] = useState(() => Date.now());
  return Math.max(mountedAt, useSyncExternalStore(subscribe, () => now));
}

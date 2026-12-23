import { useSyncExternalStore } from "react";

function subscribe(notify: () => void): () => void {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

const isVisible = () => document.visibilityState === "visible";

/** False while the window is minimised or hidden in the tray. */
export const usePageVisible = () => useSyncExternalStore(subscribe, isVisible);

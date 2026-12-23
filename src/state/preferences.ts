// Remembers settings and what was open. The store holds the values; this file only saves them.
import * as ipc from "../lib/ipc";
import { createSaveQueue } from "../lib/saveQueue";
import type { Preferences, Theme } from "../lib/types";
import { isSamePreferences, preferencesOf, type Settings, undoSettings } from "./rules";
import { getStore, subscribe, update } from "./store";

const SAVE_DELAY_MS = 500;

const current = () => preferencesOf(getStore());

const queue = createSaveQueue<Preferences>({
  read: current,
  save: ipc.savePreferences,
  isSame: isSamePreferences,
  delayMs: SAVE_DELAY_MS,
  onBackgroundError: (error) => {
    console.warn("Could not save the preferences:", ipc.toAppError(error).message);
  },
});

/** Saving starts only once the stored preferences are known, so they are never overwritten blindly. */
export const preferencesLoaded = queue.start;

function applyTheme(theme: Theme) {
  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
}

/** Call it once, before the first render. */
export function followPreferences() {
  let last = current();
  subscribe(() => {
    const next = current();
    if (isSamePreferences(last, next)) return;
    if (next.theme !== last.theme) applyTheme(next.theme);
    last = next;
    queue.schedule();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") queue.flush();
  });
}

/** Applies at once. If saving fails, goes back to the saved value and rejects. */
export async function changeSettings(patch: Partial<Settings>) {
  update(patch);
  try {
    await queue.saveNow();
  } catch (error) {
    const saved = queue.saved();
    const undo = saved && undoSettings(patch, getStore(), saved);
    // Replaced by a newer choice in the meantime, which reports its own outcome.
    if (!undo) return;
    update(undo);
    throw error;
  }
}

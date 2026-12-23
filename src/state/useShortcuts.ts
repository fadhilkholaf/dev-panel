import { useEffect } from "react";
import type { Tab } from "../lib/types";
import {
  moveCommandSelection,
  openDialog,
  runCommand,
  selectedCommandId,
  selectTab,
  startAddProject,
} from "./actions";
import type { CommandAction } from "./rules";
import { askToRestart, moveServiceSelection } from "./servers";
import { getStore } from "./store";

const act = (action: CommandAction) => () => {
  const commandId = selectedCommandId();
  if (commandId !== null) void runCommand(action, commandId);
};

function restartSelectedService() {
  const { selectedServerId, selectedServices, sitesOpen } = getStore();
  // Only what is on screen.
  if (selectedServerId === null || sitesOpen) return;
  const unit = selectedServices[selectedServerId];
  if (unit !== undefined) askToRestart(selectedServerId, unit);
}

interface Shortcut {
  /** What it does everywhere, or on some tabs only. */
  run: (() => void) | Partial<Record<Tab, () => void>>;
  /** Also works while the cursor is in a text field. */
  whileTyping?: boolean;
  /** Fires again while the keys are held down. */
  repeats?: boolean;
}

const SHORTCUTS: Record<string, Shortcut> = {
  "Ctrl+1": { run: () => selectTab("projects"), whileTyping: true },
  "Ctrl+2": { run: () => selectTab("ports"), whileTyping: true },
  "Ctrl+3": { run: () => selectTab("servers"), whileTyping: true },
  "Ctrl+,": { run: () => openDialog({ kind: "settings" }), whileTyping: true },
  "Ctrl+N": {
    run: {
      projects: () => void startAddProject(),
      servers: () =>
        openDialog(
          getStore().sitesOpen
            ? { kind: "site", siteId: null }
            : { kind: "server", serverId: null },
        ),
    },
    whileTyping: true,
  },
  "Ctrl+ENTER": { run: { projects: act("start") } },
  "Ctrl+.": { run: { projects: act("stop") } },
  "Ctrl+Shift+R": { run: { projects: act("restart"), servers: restartSelectedService } },
  "Alt+ARROWUP": {
    run: { projects: () => moveCommandSelection(-1), servers: () => moveServiceSelection(-1) },
    repeats: true,
  },
  "Alt+ARROWDOWN": {
    run: { projects: () => moveCommandSelection(1), servers: () => moveServiceSelection(1) },
    repeats: true,
  },
  F1: { run: () => openDialog({ kind: "shortcuts" }), whileTyping: true },
};

function chordOf(event: KeyboardEvent): string {
  // Some layouts need Shift for digits, so those go by the position of the key.
  const digit = /^Digit(\d)$/.exec(event.code)?.[1];
  const parts = [digit ?? event.key.toUpperCase()];
  if (event.shiftKey) parts.unshift("Shift");
  if (event.altKey) parts.unshift("Alt");
  if (event.ctrlKey) parts.unshift("Ctrl");
  return parts.join("+");
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches("input, textarea, select"));

const isReload = (event: KeyboardEvent) =>
  event.key === "F5" || (event.ctrlKey && !event.altKey && event.key.toLowerCase() === "r");

function handleKeyDown(event: KeyboardEvent) {
  // Reloading the WebView would throw away the shown logs and any half-filled dialog.
  if (import.meta.env.PROD && isReload(event)) event.preventDefault();
  else if (event.defaultPrevented) return;

  const shortcut = SHORTCUTS[chordOf(event)];
  if (!shortcut || event.isComposing || getStore().dialog) return;
  if (isTyping(event.target) && !shortcut.whileTyping) return;
  event.preventDefault();
  if (event.repeat && !shortcut.repeats) return;
  const { phase, tab } = getStore();
  const run = typeof shortcut.run === "function" ? shortcut.run : shortcut.run[tab];
  if (phase === "ready") run?.();
}

export function useShortcuts() {
  useEffect(() => {
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}

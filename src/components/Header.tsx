import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import type { Tab } from "../lib/types";
import { openDialog, selectTab } from "../state/actions";
import { useStore } from "../state/store";
import { Button } from "./Button";

const TABS = [
  { id: "projects", label: "Projects", shortcut: "Ctrl+1" },
  { id: "ports", label: "Ports", shortcut: "Ctrl+2" },
  { id: "servers", label: "Servers", shortcut: "Ctrl+3" },
] as const;

const NOT_LOADED = "Available once your projects have loaded";

export function Header() {
  const failed = useStore((s) => s.phase === "failed");
  const loaded = useStore((s) => s.phase === "ready");
  return (
    <header className="app-header">
      <h1>{__APP_NAME__}</h1>
      <Tabs />
      <Button variant="quiet" title="Keyboard shortcuts (F1)" onClick={() => openDialog({ kind: "shortcuts" })}>
        Shortcuts
      </Button>
      <Button
        variant="quiet"
        title={failed ? NOT_LOADED : "Settings (Ctrl+comma)"}
        unavailable={failed}
        // Saving before the stored settings are known would overwrite them.
        onClick={() => loaded && openDialog({ kind: "settings" })}
      >
        Settings
      </Button>
    </header>
  );
}

/** Unavailable tabs stay reachable with the arrow keys, so everyone can find out why. */
function Tabs() {
  const open = useStore((s) => s.tab);
  const failed = useStore((s) => s.phase === "failed");
  /** While moving through the tabs with the arrow keys. Null = the open one. */
  const [focused, setFocused] = useState<number | null>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = TABS.findIndex((tab) => tab.id === open);
  const reachable = focused ?? selected;

  const hintFor = (id: Tab) => (failed && id !== open ? NOT_LOADED : null);

  // Switching with a shortcut removes the view that had the focus, or leaves it on another tab.
  const previous = useRef(open);
  useLayoutEffect(() => {
    if (previous.current === open) return;
    previous.current = open;
    setFocused(null);
    const active = document.activeElement;
    if (active === document.body || active?.role === "tab") tabs.current[selected]?.focus();
  }, [open, selected]);

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.shiftKey) return;
    const from = tabs.current.findIndex((tab) => tab === document.activeElement);
    const target = {
      ArrowRight: (from + 1) % TABS.length,
      ArrowLeft: (from + TABS.length - 1) % TABS.length,
      Home: 0,
      End: TABS.length - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    setFocused(target);
    tabs.current[target]?.focus();
  };

  return (
    <div
      className="tabs"
      role="tablist"
      aria-label="Views"
      onKeyDown={handleKeyDown}
      // Tab always enters on the open view.
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
      }}
    >
      {TABS.map(({ id, label, shortcut }, index) => {
        const hint = hintFor(id);
        return (
          <button
            key={id}
            ref={(element) => {
              tabs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`tab-${id}`}
            className="tab"
            title={hint === null ? `${label} (${shortcut})` : undefined}
            aria-selected={id === open}
            aria-controls={`panel-${id}`}
            aria-disabled={hint !== null || undefined}
            aria-describedby={hint === null ? undefined : `hint-${id}`}
            tabIndex={index === reachable ? 0 : -1}
            onClick={() => {
              if (hint === null) selectTab(id);
            }}
          >
            {label}
            {hint !== null && (
              <span className="tab-hint" id={`hint-${id}`} aria-hidden="true">
                {hint}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

import { useState } from "react";
import { toAppError } from "../lib/ipc";
import type { Theme } from "../lib/types";
import { changeSettings } from "../state/preferences";
import type { Settings } from "../state/rules";
import { useStore } from "../state/store";
import { Modal } from "./Modal";

const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const theme = useStore((s) => s.theme);
  const closeToTray = useStore((s) => s.closeToTray);
  const [error, setError] = useState<string | null>(null);

  const change = async (patch: Partial<Settings>) => {
    setError(null);
    try {
      await changeSettings(patch);
    } catch (cause) {
      setError(`Could not save the settings. ${toAppError(cause).message}`);
    }
  };

  return (
    <Modal title="Settings" onClose={onClose} error={error}>
      <fieldset className="choices">
        <legend>Theme</legend>
        {THEMES.map(({ value, label }) => (
          <label key={value} className="check">
            <input
              type="radio"
              name="theme"
              value={value}
              checked={theme === value}
              data-autofocus={theme === value || undefined}
              onChange={() => void change({ theme: value })}
            />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <label className="check">
        <input
          type="checkbox"
          checked={closeToTray}
          aria-describedby="tray-hint"
          onChange={(event) => void change({ closeToTray: event.target.checked })}
        />
        <span>
          Keep running in the tray when I close the window
          <span className="hint check-hint" id="tray-hint">
            Your commands keep running. To quit, use the tray icon.
          </span>
        </span>
      </label>
    </Modal>
  );
}

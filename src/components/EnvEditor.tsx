import { useEffect, useId, useRef, useState } from "react";
import type { EnvVar } from "../lib/types";
import { Button, IconButton } from "./Button";
import { AddIcon, DeleteIcon } from "./icons";

export interface EnvRow extends EnvVar {
  /** Identifies the row while editing; not saved. */
  key: number;
}

let nextKey = 1;
export const toEnvRow = ({ name, value }: EnvVar): EnvRow => ({ key: nextKey++, name, value });

interface EnvEditorProps {
  rows: EnvRow[];
  onChange: (rows: EnvRow[]) => void;
  hasEnvFile: boolean;
}

export function EnvEditor({ rows, onChange, hasEnvFile }: EnvEditorProps) {
  const warningId = useId();
  const container = useRef<HTMLFieldSetElement>(null);
  const [focusLastRow, setFocusLastRow] = useState(false);

  useEffect(() => {
    if (!focusLastRow) return;
    const names = container.current?.querySelectorAll<HTMLInputElement>("input[data-env-name]");
    names?.item(names.length - 1)?.focus();
    setFocusLastRow(false);
  }, [focusLastRow]);

  const remove = (key: number) => {
    onChange(rows.filter((row) => row.key !== key));
    // The pressed button disappears with its row.
    container.current?.querySelector<HTMLElement>("[data-env-add]")?.focus();
  };

  return (
    <fieldset ref={container} className="env" aria-describedby={warningId}>
      <legend>Environment variables</legend>
      <p id={warningId} className="note note-warn">
        Values are saved as plain text on this computer. The project's own .env file is a better
        place for passwords and keys.
      </p>
      {hasEnvFile && (
        <p className="hint">This folder has a .env file. Its contents are never read or shown.</p>
      )}
      {rows.map((row, index) => (
        <EnvRowInputs
          key={row.key}
          row={row}
          position={index + 1}
          onChange={(changed) =>
            onChange(rows.map((item) => (item.key === row.key ? changed : item)))
          }
          onRemove={() => remove(row.key)}
        />
      ))}
      <Button
        icon={<AddIcon />}
        data-env-add
        onClick={() => {
          onChange([...rows, toEnvRow({ name: "", value: "" })]);
          setFocusLastRow(true);
        }}
      >
        Add variable
      </Button>
    </fieldset>
  );
}

interface EnvRowInputsProps {
  row: EnvRow;
  position: number;
  onChange: (row: EnvRow) => void;
  onRemove: () => void;
}

function EnvRowInputs({ row, position, onChange, onRemove }: EnvRowInputsProps) {
  const [revealed, setRevealed] = useState(false);
  const label = row.name.trim() || `variable ${position}`;
  return (
    <div className="env-row">
      <input
        data-env-name
        className="mono"
        placeholder="NAME"
        aria-label={`Name of variable ${position}`}
        value={row.name}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        onChange={(event) => onChange({ ...row, name: event.target.value })}
      />
      <input
        className="mono"
        type={revealed ? "text" : "password"}
        placeholder="Value"
        aria-label={`Value of ${label}`}
        value={row.value}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        onChange={(event) => onChange({ ...row, value: event.target.value })}
      />
      <Button
        variant="quiet"
        className="env-reveal"
        aria-label={`${revealed ? "Hide" : "Show"} value of ${label}`}
        onClick={() => setRevealed(!revealed)}
      >
        {revealed ? "Hide" : "Show"}
      </Button>
      <IconButton label={`Remove ${label}`} icon={<DeleteIcon />} onClick={onRemove} />
    </div>
  );
}

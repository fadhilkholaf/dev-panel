import { useId, useState } from "react";
import { pickFolder, toAppError } from "../lib/ipc";
import { toWorkdir } from "../state/rules";
import type { WorkdirResult } from "../state/useWorkdirCheck";
import { Button } from "./Button";

interface WorkdirFieldProps {
  value: string;
  projectPath: string;
  result: WorkdirResult | null;
  onChange: (value: string) => void;
}

export function WorkdirField({ value, projectPath, result, onChange }: WorkdirFieldProps) {
  const inputId = useId();
  const messageId = useId();
  const [browsing, setBrowsing] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);

  const browse = async () => {
    setBrowsing(true);
    setBrowseError(null);
    try {
      const picked = await pickFolder(projectPath);
      if (picked !== null) onChange(toWorkdir(picked, projectPath));
    } catch (error) {
      setBrowseError(`Could not open the folder picker: ${toAppError(error).message}`);
    } finally {
      setBrowsing(false);
    }
  };

  const invalid = result !== null && "error" in result;
  return (
    <div className="field">
      <label htmlFor={inputId}>Working folder</label>
      <div className="field-row">
        <input
          id={inputId}
          className="mono"
          value={value}
          placeholder="Project folder"
          spellCheck={false}
          autoComplete="off"
          aria-describedby={messageId}
          aria-invalid={invalid || undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        <Button unavailable={browsing} aria-label="Browse for working folder" onClick={() => void browse()}>
          Browse
        </Button>
      </div>
      <p id={messageId} className="hint field-message" aria-live="polite">
        {browseError ?? <WorkdirMessage result={result} />}
      </p>
    </div>
  );
}

function WorkdirMessage({ result }: { result: WorkdirResult | null }) {
  if (result === null) return null;
  if ("error" in result) return <span className="text-danger">{result.error}</span>;
  return `Runs in ${result.check.resolved}`;
}

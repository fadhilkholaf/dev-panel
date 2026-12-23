import { useEffect, useId, useState } from "react";
import { inspectFolder } from "../lib/ipc";
import type { CommandConfig, Project, ScriptSuggestion } from "../lib/types";
import { saveCommand } from "../state/actions";
import { hasShellOperators, isActive } from "../state/rules";
import { useCommandState } from "../state/store";
import { useSubmit } from "../state/useSubmit";
import { useWorkdirCheck } from "../state/useWorkdirCheck";
import { EnvEditor, toEnvRow } from "./EnvEditor";
import { Modal } from "./Modal";
import { WorkdirField } from "./WorkdirField";

interface CommandDialogProps {
  project: Project;
  /** Null adds a new command. */
  command: CommandConfig | null;
  onClose: () => void;
}

export function CommandDialog({ project, command, onClose }: CommandDialogProps) {
  const [name, setName] = useState(command?.name ?? "");
  const [commandLine, setCommandLine] = useState(command?.commandLine ?? "");
  const [cwd, setCwd] = useState(command?.cwd ?? "");
  const [useShell, setUseShell] = useState(command?.useShell ?? false);
  const [env, setEnv] = useState(() => (command?.env ?? []).map(toEnvRow));
  const active = isActive(useCommandState(command?.id ?? null));
  const workdir = useWorkdirCheck(project.id, cwd);
  const { busy, error, submit } = useSubmit();
  const shellHelpId = useId();

  const handleSubmit = () =>
    submit(async () => {
      await saveCommand(project.id, {
        id: command?.id ?? null,
        name: name.trim(),
        commandLine: commandLine.trim(),
        cwd: cwd.trim(),
        useShell,
        // Rows that were added but never filled in.
        env: env
          .filter((row) => row.name.trim() !== "" || row.value !== "")
          .map((row) => ({ name: row.name.trim(), value: row.value })),
      });
      onClose();
    });

  return (
    <Modal
      title={command ? `Edit ${command.name}` : "Add command"}
      size="large"
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel={command ? "Save changes" : "Add command"}
    >
      {active && (
        <p className="note">This command is active. Changes apply from its next start.</p>
      )}
      {command === null && (
        <Suggestions
          project={project}
          onPick={(item) => {
            setName(item.name);
            setCommandLine(item.commandLine);
          }}
        />
      )}
      <label className="field">
        <span>Name</span>
        <input
          data-autofocus
          value={name}
          required
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="field">
        <span>Command line</span>
        <input
          className="mono"
          value={commandLine}
          required
          placeholder="bun run dev"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setCommandLine(event.target.value)}
        />
      </label>
      <div className="field">
        <label className="check">
          <input
            type="checkbox"
            checked={useShell}
            aria-describedby={shellHelpId}
            onChange={(event) => setUseShell(event.target.checked)}
          />
          <span>Run through the Windows shell</span>
        </label>
        <p id={shellHelpId} className="hint">
          Needed for &amp;&amp;, pipes and redirects.
        </p>
        {!useShell && hasShellOperators(commandLine) && (
          <p className="note note-warn" role="status">
            This command line uses shell characters (&amp; | &lt; &gt;). Turn this on, or the
            command cannot be saved.
          </p>
        )}
      </div>
      <WorkdirField value={cwd} projectPath={project.path} result={workdir} onChange={setCwd} />
      <EnvEditor
        rows={env}
        onChange={setEnv}
        hasEnvFile={workdir !== null && "check" in workdir && workdir.check.hasEnvFile}
      />
    </Modal>
  );
}

interface SuggestionsProps {
  project: Project;
  onPick: (suggestion: ScriptSuggestion) => void;
}

/** A shortcut only, so a folder that cannot be read simply offers nothing. */
function Suggestions({ project, onPick }: SuggestionsProps) {
  const [items, setItems] = useState<ScriptSuggestion[]>([]);
  const headingId = useId();

  useEffect(() => {
    let active = true;
    inspectFolder(project.path).then(
      (inspection) => {
        if (active) setItems(inspection.suggestions);
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [project.path]);

  const used = new Set(project.commands.map((item) => item.commandLine));
  const unused = items.filter((item) => !used.has(item.commandLine));
  if (unused.length === 0) return null;
  return (
    <div className="field">
      <span id={headingId}>Fill in from package.json</span>
      <ul className="suggestions" aria-labelledby={headingId}>
        {unused.map((item, index) => (
          <li key={index}>
            <button
              type="button"
              className="btn suggestion truncate"
              title={`${item.commandLine}\n${item.script}`}
              onClick={() => onPick(item)}
            >
              {item.name}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

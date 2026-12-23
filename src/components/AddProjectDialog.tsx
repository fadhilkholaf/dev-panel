import { useState } from "react";
import type { FolderInspection, ScriptSuggestion } from "../lib/types";
import { addProject, selectProject, selectTab } from "../state/actions";
import { isLongRunningScript, samePath } from "../state/rules";
import { useStore } from "../state/store";
import { useSubmit } from "../state/useSubmit";
import { Modal } from "./Modal";

interface AddProjectDialogProps {
  inspection: FolderInspection;
  onClose: () => void;
}

export function AddProjectDialog({ inspection, onClose }: AddProjectDialogProps) {
  return inspection.alreadyAdded ? (
    <AlreadyAdded path={inspection.path} onClose={onClose} />
  ) : (
    <AddProjectForm inspection={inspection} onClose={onClose} />
  );
}

function AlreadyAdded({ path, onClose }: { path: string; onClose: () => void }) {
  const existing = useStore((s) => s.projects.find((project) => samePath(project.path, path)));
  const goToProject = existing && (() => {
    // The user may have switched tabs while the folder was being read.
    selectTab("projects");
    selectProject(existing.id);
    onClose();
  });
  return (
    <Modal title="Folder already added" onClose={onClose} onSubmit={goToProject} submitLabel="Go to project">
      <p>
        {existing
          ? `This folder is already in the list as "${existing.name}".`
          : "This folder is already in the list."}
      </p>
      <p className="path">{path}</p>
    </Modal>
  );
}

function AddProjectForm({ inspection, onClose }: AddProjectDialogProps) {
  const { path, suggestions, packageManager, warning } = inspection;
  const [name, setName] = useState(inspection.name);
  // By position: names come from an untrusted file.
  const [chosen, setChosen] = useState<ReadonlySet<number>>(
    () => new Set(suggestions.flatMap((item, i) => (isLongRunningScript(item.name) ? [i] : []))),
  );
  const { busy, error, submit } = useSubmit();

  const handleSubmit = () =>
    submit(async () => {
      const commands = suggestions
        .filter((_, index) => chosen.has(index))
        .map((item) => ({
          id: null,
          name: item.name,
          commandLine: item.commandLine,
          cwd: "",
          useShell: false,
          env: [],
        }));
      await addProject(path, name.trim(), commands);
      onClose();
    });

  return (
    <Modal
      title="Add project"
      size="large"
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel={busy ? "Adding project" : "Add project"}
    >
      <p className="path">{path}</p>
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
      {warning !== null && <p className="note note-warn">{warning}</p>}
      {suggestions.length > 0 ? (
        <ScriptPicker
          suggestions={suggestions}
          packageManager={packageManager}
          chosen={chosen}
          onChange={setChosen}
        />
      ) : (
        <p className="hint">
          {warning === null && "No package.json scripts were found in this folder. "}
          You can add commands by hand after adding the project.
        </p>
      )}
    </Modal>
  );
}

interface ScriptPickerProps {
  suggestions: ScriptSuggestion[];
  packageManager: string | null;
  chosen: ReadonlySet<number>;
  onChange: (chosen: ReadonlySet<number>) => void;
}

function ScriptPicker({ suggestions, packageManager, chosen, onChange }: ScriptPickerProps) {
  const all = chosen.size === suggestions.length;
  const toggle = (index: number) => {
    const next = new Set(chosen);
    if (!next.delete(index)) next.add(index);
    onChange(next);
  };
  return (
    <fieldset className="scripts">
      <legend>Commands from package.json</legend>
      <p className="hint">
        {packageManager !== null && `Package manager: ${packageManager}. `}
        Nothing starts automatically.
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={all}
          ref={(input) => {
            if (input) input.indeterminate = chosen.size > 0 && !all;
          }}
          onChange={() => onChange(new Set(all ? [] : suggestions.keys()))}
        />
        <span>Select all</span>
      </label>
      <ul className="script-list">
        {suggestions.map((item, index) => (
          <li key={index}>
            <label className="check">
              <input type="checkbox" checked={chosen.has(index)} onChange={() => toggle(index)} />
              <span className="script-text">
                <span className="truncate" title={item.name}>
                  {item.name}
                </span>
                <code className="truncate" title={item.commandLine}>
                  {item.commandLine}
                </code>
                <code className="script-body truncate" title={item.script}>
                  {item.script}
                </code>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

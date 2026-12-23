import { useState } from "react";
import { plural } from "../lib/format";
import type { CommandConfig, Project } from "../lib/types";
import { deleteCommand, removeProject, renameProject } from "../state/actions";
import { activeCount, isActive } from "../state/rules";
import { useCommandState, useStore } from "../state/store";
import { useSubmit } from "../state/useSubmit";
import { Modal } from "./Modal";

interface ProjectDialogProps {
  project: Project;
  onClose: () => void;
}

export function RenameProjectDialog({ project, onClose }: ProjectDialogProps) {
  const [name, setName] = useState(project.name);
  const { busy, error, submit } = useSubmit();
  const handleSubmit = () =>
    submit(async () => {
      await renameProject(project.id, name.trim());
      onClose();
    });
  return (
    <Modal
      title="Rename project"
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel="Rename"
    >
      <label className="field">
        <span>Name</span>
        <input
          data-autofocus
          value={name}
          required
          spellCheck={false}
          autoComplete="off"
          onFocus={(event) => event.target.select()}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <p className="hint">Only the name shown here changes. The folder keeps its name.</p>
    </Modal>
  );
}

export function RemoveProjectDialog({ project, onClose }: ProjectDialogProps) {
  const active = useStore((s) => activeCount(project, s.statuses));
  const { busy, error, submit } = useSubmit();
  const handleSubmit = () =>
    submit(async () => {
      await removeProject(project.id);
      onClose();
    });
  const saved = project.commands.length;
  return (
    <Modal
      title={`Remove ${project.name}?`}
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel="Remove project"
      submitVariant="danger"
      submitUnavailable={active > 0}
    >
      <p>
        The project {saved > 0 && `and its ${plural(saved, "saved command")} `}
        will be removed from {__APP_NAME__}. Files on disk are not touched.
      </p>
      <p className="path">{project.path}</p>
      {active > 0 && (
        <p className="note note-warn">
          {plural(active, "command is", "commands are")} still active. Stop{" "}
          {active === 1 ? "it" : "them"} first, then remove the project.
        </p>
      )}
    </Modal>
  );
}

export function DeleteCommandDialog({
  project,
  command,
  onClose,
}: ProjectDialogProps & { command: CommandConfig }) {
  const active = isActive(useCommandState(command.id));
  const { busy, error, submit } = useSubmit();
  const handleSubmit = () =>
    submit(async () => {
      await deleteCommand(project.id, command.id);
      onClose();
    });
  return (
    <Modal
      title={`Delete ${command.name}?`}
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel="Delete command"
      submitVariant="danger"
      submitUnavailable={active}
    >
      <p>The saved command and its output here will be deleted. Files on disk are not touched.</p>
      <p className="path">{command.commandLine}</p>
      {active && (
        <p className="note note-warn">This command is still active. Stop it first, then delete it.</p>
      )}
    </Modal>
  );
}

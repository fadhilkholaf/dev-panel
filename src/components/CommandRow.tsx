import { memo, useEffect, useRef } from "react";
import { formatExitCode } from "../lib/format";
import type { CommandConfig, CommandState, CommandStatus } from "../lib/types";
import { openDialog, runCommand, selectCommand } from "../state/actions";
import { canRun, type CommandAction, stateOf } from "../state/rules";
import { useStatus, useStore } from "../state/store";
import { Button, IconButton } from "./Button";
import { DeleteIcon, EditIcon, PlayIcon, RestartIcon, StateIcon, StopIcon } from "./icons";
import { Uptime } from "./Uptime";

const STATE_LABELS: Record<CommandState, string> = {
  stopped: "Stopped",
  starting: "Starting",
  running: "Running",
  stopping: "Stopping",
  crashed: "Crashed",
};

const ACTIONS = [
  { action: "start", label: "Start", icon: <PlayIcon /> },
  { action: "stop", label: "Stop", icon: <StopIcon /> },
  { action: "restart", label: "Restart", icon: <RestartIcon /> },
] satisfies { action: CommandAction; label: string; icon: React.ReactNode }[];

interface CommandRowProps {
  projectId: string;
  command: CommandConfig;
}

export const CommandRow = memo(function CommandRow({ projectId, command }: CommandRowProps) {
  const status = useStatus(command.id);
  const selected = useStore((s) => s.selectedCommands[projectId] === command.id);
  const state = stateOf(status);
  const row = useRef<HTMLLIElement>(null);

  // Also when a message appears, because it makes the row taller.
  const hasMessage = Boolean(status?.message);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView({ block: "nearest" });
  }, [selected, hasMessage]);

  return (
    <li ref={row} className="command-row" data-selected={selected || undefined}>
      <span className="command-state">
        <StateIcon state={state} />
        {STATE_LABELS[state]}
      </span>
      {/* Stretched over the whole row in CSS, so a click anywhere selects it. */}
      <button
        type="button"
        className="command-select"
        aria-current={selected || undefined}
        title={command.commandLine}
        onClick={() => selectCommand(projectId, command.id)}
      >
        <span className="command-name truncate">{command.name}</span>
        <span className="command-line truncate">{command.commandLine}</span>
      </button>
      <span className="command-meta">
        <RunDetail status={status} />
      </span>
      <span className="command-actions">
        <RunButtons projectId={projectId} command={command} state={state} />
        <IconButton
          label={`Edit ${command.name}`}
          icon={<EditIcon />}
          onClick={() => openDialog({ kind: "command", projectId, commandId: command.id })}
        />
        <IconButton
          label={`Delete ${command.name}`}
          icon={<DeleteIcon />}
          onClick={() => openDialog({ kind: "delete-command", projectId, commandId: command.id })}
        />
      </span>
      {status?.message && (
        <p className="command-message" data-state={state}>
          {status.message}
        </p>
      )}
    </li>
  );
});

function RunDetail({ status }: { status: CommandStatus | undefined }) {
  if (!status) return null;
  if (status.state === "running" && status.startedAt !== null) {
    return <Uptime startedAt={status.startedAt} />;
  }
  const ended = status.state === "stopped" || status.state === "crashed";
  if (!ended || status.exitCode === null) return null;
  return (
    <span className="numeric" title={`Exit code ${status.exitCode}`}>
      exit {formatExitCode(status.exitCode)}
    </span>
  );
}

function RunButtons({ projectId, command, state }: CommandRowProps & { state: CommandState }) {
  const pending = useStore((s) => s.pending.has(command.id));
  return ACTIONS.map(({ action, label, icon }) => (
    <Button
      key={action}
      icon={icon}
      className="btn-run"
      aria-label={`${label} ${command.name}`}
      title={label}
      unavailable={pending || !canRun(action, state)}
      onClick={() => {
        // The logs of what was just started are what one wants to see next.
        if (action !== "stop") selectCommand(projectId, command.id);
        void runCommand(action, command.id);
      }}
    >
      {label}
    </Button>
  ));
}

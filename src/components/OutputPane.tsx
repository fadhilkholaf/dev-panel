import { memo } from "react";
import type { Project } from "../lib/types";
import { useStore } from "../state/store";
import { CommandLogView } from "./CommandLogView";
import { EmptyState } from "./EmptyState";

// Subscribes to the selection only, and passes strings to a memoised view: status changes and
// uptime ticks must not re-render thousands of log lines.
const StableLogView = memo(CommandLogView);

export function OutputPane({ project }: { project: Project }) {
  const commandId = useStore((s) => s.selectedCommands[project.id]);
  const command = project.commands.find((item) => item.id === commandId);
  return (
    <div className="output-pane">
      {command ? (
        <StableLogView key={command.id} commandId={command.id} commandName={command.name} />
      ) : (
        <EmptyState title="No command selected">Select a command to see its output.</EmptyState>
      )}
    </div>
  );
}

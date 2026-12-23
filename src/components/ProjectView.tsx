import type { Project } from "../lib/types";
import { openDialog } from "../state/actions";
import { Button } from "./Button";
import { CommandRow } from "./CommandRow";
import { EmptyState } from "./EmptyState";
import { AddIcon } from "./icons";
import { OutputPane } from "./OutputPane";

export function ProjectView({ project }: { project: Project }) {
  const { id: projectId, commands } = project;
  const addCommand = (
    <Button
      icon={<AddIcon />}
      variant={commands.length === 0 ? "primary" : undefined}
      onClick={() => openDialog({ kind: "command", projectId, commandId: null })}
    >
      Add command
    </Button>
  );

  return (
    <main className="project-view">
      <div className="project-header">
        <div className="project-title">
          <h2 className="truncate" title={project.name} tabIndex={-1} data-focus-fallback>
            {project.name}
          </h2>
          <p className="project-path truncate" title={project.path}>
            {project.path}
          </p>
        </div>
        {commands.length > 0 && addCommand}
        <Button variant="quiet" onClick={() => openDialog({ kind: "rename-project", projectId })}>
          Rename
        </Button>
        <Button variant="quiet" onClick={() => openDialog({ kind: "remove-project", projectId })}>
          Remove
        </Button>
      </div>
      {commands.length === 0 ? (
        <EmptyState title="No commands yet" action={addCommand}>
          Add the commands you run for this project, such as its dev server.
        </EmptyState>
      ) : (
        <>
          <ul className="command-list" aria-label="Commands">
            {commands.map((command) => (
              <CommandRow key={command.id} projectId={projectId} command={command} />
            ))}
          </ul>
          <OutputPane project={project} />
        </>
      )}
    </main>
  );
}

import type { Project } from "../lib/types";
import { selectProject, startAddProject } from "../state/actions";
import { useStore, useSummary } from "../state/store";
import { Button } from "./Button";
import { AddIcon } from "./icons";

export function Sidebar() {
  const projects = useStore((s) => s.projects);
  return (
    <nav className="sidebar" aria-label="Projects">
      <ul className="project-list">
        {projects.map((project) => (
          <ProjectItem key={project.id} project={project} />
        ))}
      </ul>
      <AddProjectButton />
    </nav>
  );
}

function ProjectItem({ project }: { project: Project }) {
  const selected = useStore((s) => s.selectedProjectId === project.id);
  const summary = useSummary(project);
  return (
    <li>
      <button
        type="button"
        className="project-item"
        aria-current={selected || undefined}
        title={`${project.name}\n${project.path}`}
        onClick={() => selectProject(project.id)}
      >
        <span className="truncate">{project.name}</span>
        <span className="project-summary">{summary}</span>
      </button>
    </li>
  );
}

export function AddProjectButton({ primary = false }: { primary?: boolean }) {
  const picking = useStore((s) => s.pickingFolder);
  return (
    <Button
      icon={<AddIcon />}
      variant={primary ? "primary" : undefined}
      unavailable={picking}
      title="Add project (Ctrl+N)"
      onClick={() => void startAddProject()}
    >
      Add project
    </Button>
  );
}

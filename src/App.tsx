import { type ReactNode, useEffect, useState } from "react";
import { Banners } from "./components/Banners";
import { Button } from "./components/Button";
import { Dialogs } from "./components/Dialogs";
import { EmptyState } from "./components/EmptyState";
import { Header } from "./components/Header";
import { PortsView } from "./components/PortsView";
import { ProjectView } from "./components/ProjectView";
import { ServersView } from "./components/ServersView";
import { AddProjectButton, Sidebar } from "./components/Sidebar";
import type { Tab } from "./lib/types";
import { connect } from "./state/actions";
import { useProject, useStore } from "./state/store";
import { useShortcuts } from "./state/useShortcuts";

export function App() {
  const [attempt, setAttempt] = useState(0);
  useEffect(() => connect(), [attempt]);
  useShortcuts();
  const tab = useStore((s) => s.tab);

  return (
    <div className="app">
      <Header />
      <Banners />
      {/* Only the open view is mounted: a closed one must not subscribe to or load anything. */}
      <TabPanel id="projects" open={tab === "projects"}>
        <Content onRetry={() => setAttempt((count) => count + 1)} />
      </TabPanel>
      <TabPanel id="ports" open={tab === "ports"}>
        <PortsView />
      </TabPanel>
      <TabPanel id="servers" open={tab === "servers"}>
        <ServersView />
      </TabPanel>
      <Dialogs />
      <Announcer />
    </div>
  );
}

function TabPanel({ id, open, children }: { id: Tab; open: boolean; children: ReactNode }) {
  return (
    <div
      className="app-body"
      role="tabpanel"
      id={`panel-${id}`}
      aria-labelledby={`tab-${id}`}
      hidden={!open}
    >
      {open && children}
    </div>
  );
}

function Content({ onRetry }: { onRetry: () => void }): ReactNode {
  const phase = useStore((s) => s.phase);
  const loadError = useStore((s) => s.loadError);
  const project = useProject(useStore((s) => s.selectedProjectId));

  if (phase === "loading") {
    return (
      <p className="loading" role="status">
        Loading projects
      </p>
    );
  }
  if (phase === "failed") {
    return (
      <div className="load-error" role="alert">
        <EmptyState
          title="Could not load your projects"
          action={
            <Button variant="primary" onClick={onRetry}>
              Retry
            </Button>
          }
        >
          {loadError}
        </EmptyState>
      </div>
    );
  }
  if (!project) {
    return (
      <EmptyState title="No projects yet" action={<AddProjectButton primary />}>
        Add a project folder to start its commands and watch their output here.
      </EmptyState>
    );
  }
  return (
    <>
      <Sidebar />
      {/* Keyed so that scroll positions do not carry over to another project. */}
      <ProjectView key={project.id} project={project} />
    </>
  );
}

function Announcer() {
  const announcement = useStore((s) => s.announcement);
  return (
    <p className="visually-hidden" role="status">
      {announcement}
    </p>
  );
}

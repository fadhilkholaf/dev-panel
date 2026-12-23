import { useEffect } from "react";
import type { Server } from "../lib/types";
import { openDialog } from "../state/actions";
import { summarizeServer } from "../state/serverRules";
import { selectServer, watchServer } from "../state/servers";
import { summarizeSites } from "../state/siteRules";
import { openSites } from "../state/sites";
import { useCheck, useServer, useStore } from "../state/store";
import { usePageVisible } from "../state/usePageVisible";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { AddIcon } from "./icons";
import { ServerView } from "./ServerView";
import { SitesView } from "./SitesView";
import "./servers.css";

export function ServersView() {
  const servers = useStore((s) => s.servers);
  const server = useServer(useStore((s) => s.selectedServerId));
  const sitesOpen = useStore((s) => s.sitesOpen);
  const serverId = sitesOpen ? undefined : server?.id;
  const visible = usePageVisible();
  useEffect(
    () => (visible && serverId !== undefined ? watchServer(serverId) : undefined),
    [visible, serverId],
  );

  return (
    <>
      <nav className="sidebar" aria-label="Servers and sites">
        <SitesItem selected={sitesOpen} />
        <ul className="project-list">
          {servers.map((item) => (
            <ServerItem key={item.id} server={item} selected={item.id === serverId} />
          ))}
        </ul>
        {/* Not twice: without servers, their empty page has it too. */}
        {(servers.length > 0 || sitesOpen) && <AddServerButton />}
      </nav>
      {sitesOpen ? (
        <SitesView />
      ) : server ? (
        // Keyed so that scroll positions do not carry over to another server.
        <ServerView key={server.id} server={server} />
      ) : (
        <EmptyState title="No servers yet" action={<AddServerButton primary />}>
          Add a Linux server that you can already reach with ssh, without typing a password. Then pick
          the systemd services to watch and restart.
        </EmptyState>
      )}
    </>
  );
}

function SitesItem({ selected }: { selected: boolean }) {
  const sites = useStore((s) => s.sites);
  const { text, problem } = summarizeSites(sites, useStore((s) => s.siteStatuses));
  return (
    <div className="sites-item">
      <button
        type="button"
        className="project-item"
        aria-current={selected || undefined}
        onClick={openSites}
      >
        <span className="truncate">Site checks</span>
        <span className="project-summary">
          <span className={problem ? "text-danger" : undefined}>{text}</span>
        </span>
      </button>
    </div>
  );
}

function ServerItem({ server, selected }: { server: Server; selected: boolean }) {
  const { id, name, host } = server;
  const check = useCheck(id);
  const restarts = useStore((s) => s.restarts);
  const { text, problem } = summarizeServer(server, check, restarts);
  const checked = check?.checkedAt
    ? `\nLast checked ${new Date(check.checkedAt).toLocaleString()}`
    : "";
  return (
    <li>
      <button
        type="button"
        className="project-item"
        aria-current={selected || undefined}
        title={`${name}\n${host}${checked}`}
        onClick={() => selectServer(id)}
      >
        <span className="truncate">{name}</span>
        <span className="project-summary server-summary">
          <span className="truncate">{host}</span>
          <span className={problem ? "text-danger" : undefined}>{text}</span>
        </span>
      </button>
    </li>
  );
}

function AddServerButton({ primary = false }: { primary?: boolean }) {
  const sitesOpen = useStore((s) => s.sitesOpen);
  return (
    <Button
      icon={<AddIcon />}
      variant={primary ? "primary" : undefined}
      // While the sites are open, the shortcut adds a site.
      title={sitesOpen ? undefined : "Add server (Ctrl+N)"}
      onClick={() => openDialog({ kind: "server", serverId: null })}
    >
      Add server
    </Button>
  );
}

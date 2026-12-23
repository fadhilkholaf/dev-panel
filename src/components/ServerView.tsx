import { memo, useState } from "react";
import { restoreLostFocus } from "../lib/focus";
import type { Server } from "../lib/types";
import { openDialog } from "../state/actions";
import { isReachable, type ServerCheck } from "../state/serverRules";
import { refreshServer } from "../state/servers";
import { useCheck, useStore } from "../state/store";
import { Button } from "./Button";
import { EmptyState } from "./EmptyState";
import { AddIcon, RestartIcon } from "./icons";
import { RemoteError } from "./RemoteError";
import { ServiceLogView } from "./ServiceLogView";
import { ServiceRow } from "./ServiceRow";

// Gets strings and a boolean only: a status refresh must not re-render the log.
const StableLogView = memo(ServiceLogView);

export function ServerView({ server }: { server: Server }) {
  const { id: serverId, name, host, services } = server;
  const check = useCheck(serverId);
  const selected = useStore((s) => s.selectedServices[serverId]);
  const [refreshing, setRefreshing] = useState(false);
  const empty = services.length === 0;

  const refresh = async () => {
    setRefreshing(true);
    await refreshServer(server);
    setRefreshing(false);
    // Retry disappears once it has worked.
    restoreLostFocus();
  };

  const addService = (
    <Button
      icon={<AddIcon />}
      variant={empty ? "primary" : undefined}
      onClick={() => openDialog({ kind: "add-service", serverId })}
    >
      Add service
    </Button>
  );

  return (
    <main className="project-view">
      <div className="project-header">
        <div className="project-title">
          <h2 className="truncate" title={name} tabIndex={-1} data-focus-fallback>
            {name}
          </h2>
          <p className="project-path server-subtitle">
            <span className="truncate" title={host}>
              {host}
            </span>
            {!empty && <CheckInfo check={check} refreshing={refreshing} />}
          </p>
        </div>
        {!empty && addService}
        {!empty && (
          <Button icon={<RestartIcon />} unavailable={refreshing} onClick={() => void refresh()}>
            Refresh
          </Button>
        )}
        <Button variant="quiet" onClick={() => openDialog({ kind: "server", serverId })}>
          Edit
        </Button>
        <Button variant="quiet" onClick={() => openDialog({ kind: "remove-server", serverId })}>
          Remove
        </Button>
      </div>
      {empty ? (
        <EmptyState title="No services yet" action={addService}>
          Add the systemd services you want to see here, such as nginx. {__APP_NAME__} does not connect
          to this server before that.
        </EmptyState>
      ) : (
        <>
          {check?.error && (
            <RemoteError
              title={
                check.statuses === null
                  ? "Could not get the status"
                  : "Could not refresh, so the status below is out of date"
              }
              error={check.error}
              retrying={refreshing}
              onRetry={() => void refresh()}
            />
          )}
          <ul className="command-list server-services" aria-label="Services">
            {services.map((unit) => (
              <ServiceRow
                key={unit}
                serverId={serverId}
                unit={unit}
                status={check?.statuses?.find((status) => status.unit === unit)}
                waiting={!check?.error}
                selected={unit === selected}
              />
            ))}
          </ul>
          <div className="output-pane server-log">
            {selected !== undefined && (
              <StableLogView
                key={`${host} ${selected}`}
                serverId={serverId}
                host={host}
                unit={selected}
                mayConnect={isReachable(check, Date.now())}
              />
            )}
          </div>
        </>
      )}
    </main>
  );
}

function CheckInfo({ check, refreshing }: { check?: ServerCheck; refreshing: boolean }) {
  const { error, checkedAt } = check ?? { error: null, checkedAt: null };
  const time = checkedAt === null ? null : new Date(checkedAt).toLocaleTimeString();
  if (refreshing || (time === null && error === null)) return <span>Checking</span>;
  if (time === null) return <span>Not checked</span>;
  return <span className="numeric">{error ? `Out of date: ${time}` : `Checked ${time}`}</span>;
}

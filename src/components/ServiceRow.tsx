import { useEffect, useId, useRef } from "react";
import { restoreLostFocus } from "../lib/focus";
import type { ServiceStatus } from "../lib/types";
import { openDialog } from "../state/actions";
import {
  isRestarting,
  restartBlocker,
  restartProblem,
  SERVICE_LABELS,
  serviceDescription,
  serviceDetails,
  serviceKey,
} from "../state/serverRules";
import { askToRestart, checkServer, dismissRestartProblem, selectService } from "../state/servers";
import { useStore } from "../state/store";
import { Button, IconButton } from "./Button";
import { DeleteIcon, RestartIcon, ServiceIcon, StateIcon } from "./icons";
import { RemoteError } from "./RemoteError";

interface ServiceRowProps {
  serverId: string;
  unit: string;
  /** Undefined until the server has said something about this service. */
  status: ServiceStatus | undefined;
  /** An answer from the server is on its way or will be asked for. */
  waiting: boolean;
  selected: boolean;
}

export function ServiceRow({ serverId, unit, status, waiting, selected }: ServiceRowProps) {
  const restart = useStore((s) => s.restarts.get(serviceKey(serverId, unit)));
  const problem = restart?.error ?? null;
  const row = useRef<HTMLLIElement>(null);

  // Also when a problem appears, because it makes the row taller.
  useEffect(() => {
    if (selected) row.current?.scrollIntoView({ block: "nearest" });
  }, [selected, problem]);

  const description = status && serviceDescription(status);
  const details = status
    ? serviceDetails(status).join(" · ")
    : waiting
      ? ""
      : "Not checked yet";
  return (
    <li ref={row} className="command-row service-row" data-selected={selected || undefined}>
      <span className="command-state">
        <ServiceStateLabel
          status={status}
          waiting={waiting}
          restarting={isRestarting(restart)}
        />
      </span>
      {/* Stretched over the whole row in CSS, so a click anywhere selects it. */}
      <button
        type="button"
        className="command-select"
        aria-current={selected || undefined}
        title={[unit, description, details].filter(Boolean).join("\n")}
        onClick={() => selectService(serverId, unit)}
      >
        <span className="truncate">
          <span className="command-name">{unit}</span>
          {description && <span className="service-description">{description}</span>}
        </span>
        <span className="service-details truncate">{details}</span>
      </button>
      <span className="command-actions">
        <RestartButton
          unit={unit}
          reason={restartBlocker(status?.state, restart)}
          onClick={() => askToRestart(serverId, unit)}
        />
        <IconButton
          label={`Remove ${unit} from the list`}
          icon={<DeleteIcon />}
          onClick={() => openDialog({ kind: "remove-service", serverId, unit })}
        />
      </span>
      {problem && (
        <div className="service-problem">
          <RemoteError
            title={restartProblem(unit, problem.code)}
            error={problem}
            retryLabel="Check status"
            onRetry={
              problem.code === "unconfirmed" ? () => void checkServer(serverId) : undefined
            }
            onDismiss={() => {
              dismissRestartProblem(serverId, unit);
              restoreLostFocus();
            }}
          />
        </div>
      )}
    </li>
  );
}

function ServiceStateLabel(props: {
  status: ServiceStatus | undefined;
  waiting: boolean;
  restarting: boolean;
}) {
  if (props.restarting) {
    return (
      <>
        <StateIcon state="starting" />
        Restarting
      </>
    );
  }
  if (props.status === undefined && props.waiting) return <span className="hint">Checking</span>;
  const state = props.status?.state ?? "unknown";
  return (
    <>
      <ServiceIcon state={state} />
      {SERVICE_LABELS[state]}
    </>
  );
}

interface RestartButtonProps {
  unit: string;
  /** Why it cannot be restarted. */
  reason: string | null;
  onClick: () => void;
}

function RestartButton({ unit, reason, onClick }: RestartButtonProps) {
  const reasonId = useId();
  return (
    <>
      <Button
        icon={<RestartIcon />}
        className="btn-run"
        aria-label={`Restart ${unit}`}
        aria-describedby={reason === null ? undefined : reasonId}
        title={reason ?? "Restart"}
        unavailable={reason !== null}
        onClick={onClick}
      >
        Restart
      </Button>
      {reason !== null && (
        <span id={reasonId} hidden>
          {reason}
        </span>
      )}
    </>
  );
}

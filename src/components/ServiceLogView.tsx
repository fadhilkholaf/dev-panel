import { type ReactElement, useState } from "react";
import { restoreLostFocus } from "../lib/focus";
import { useServiceLogs } from "../state/useServiceLogs";
import { LogView } from "./LogView";
import { RemoteError } from "./RemoteError";

const STATE_LABELS = { connecting: "Connecting", live: "Live", done: "Loaded", failed: "Failed" };

const MODES = [
  { live: false, label: "Recent", title: "Load the last lines of the journal once" },
  { live: true, label: "Live", title: "Stay connected and show new lines as they are logged" },
];

interface ServiceLogViewProps {
  serverId: string;
  host: string;
  unit: string;
  mayConnect: boolean;
}

/** Mount it with a key made of the other props, except `mayConnect`. */
export function ServiceLogView(props: ServiceLogViewProps): ReactElement {
  const { serverId, host, unit, mayConnect } = props;
  const [paused, setPaused] = useState(false);
  const logs = useServiceLogs({ serverId, unit, paused, mayConnect });
  const { live, allowed } = logs;
  const { state, error } = logs.connection;

  const loading = allowed && state === "connecting";

  const connect = (wantLive: boolean) => {
    setPaused(false);
    logs.connect(wantLive);
  };

  const emptyText = () => {
    if (!allowed) return "The log loads once the server has answered.";
    if (logs.cleared) return live ? "Log cleared. New lines appear here." : "Log cleared.";
    switch (state) {
      case "connecting":
        return `Connecting to ${host}…`;
      case "live":
        return "Nothing logged yet. New lines appear here.";
      case "done":
        return "No lines. Either this service has not logged anything, or your user on the server is not allowed to read its journal.";
      case "failed":
        return "";
    }
  };

  return (
    <LogView
      name={unit}
      rows={logs.rows}
      loaded={!loading}
      onClear={logs.clear}
      paused={paused}
      canPause={paused || (live && state === "live")}
      pauseHint="Freeze the log. The service keeps running."
      onPausedChange={setPaused}
      hasTime={false}
      emptyText={emptyText()}
      tools={
        <>
          <div className="log-modes" role="group" aria-label="What to show">
            {MODES.map((mode) => (
              <button
                key={mode.label}
                type="button"
                className="log-button log-mode"
                title={mode.title}
                aria-pressed={mode.live === live}
                onClick={() => {
                  if (mode.live !== live) connect(mode.live);
                }}
              >
                {mode.label}
              </button>
            ))}
          </div>
          {!live && (
            <button
              type="button"
              className="log-button"
              title="Load the last lines again"
              aria-disabled={loading || undefined}
              onClick={() => {
                if (!loading) connect(false);
              }}
            >
              Reload
            </button>
          )}
          <span className="log-state" data-state={state} role="status">
            {allowed ? STATE_LABELS[state] : "Waiting"}
          </span>
          <span className="log-divider" />
        </>
      }
    >
      {error && (
        <RemoteError
          title={logs.wasLive ? "The log was interrupted" : "Could not load the log"}
          error={error}
          retryLabel="Reconnect"
          onRetry={() => {
            connect(live);
            // The button goes with the error.
            restoreLostFocus();
          }}
        />
      )}
    </LogView>
  );
}

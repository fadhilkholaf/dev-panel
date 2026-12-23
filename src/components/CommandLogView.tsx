import { type ReactElement, useState } from "react";
import { useLogs } from "../state/useLogs";
import { LogView } from "./LogView";

/** Mount with key={commandId}. */
export function CommandLogView(props: { commandId: string; commandName: string }): ReactElement {
  const { commandId, commandName } = props;
  const [paused, setPaused] = useState(false);
  const { rows, loaded, cleared, error, retry, clear } = useLogs(commandId, paused);

  const emptyText = () => {
    if (!loaded) return error ? "" : "Loading the log…";
    if (cleared) return "Log cleared. New output appears here.";
    return `No output yet. Start ${commandName} to see its logs here.`;
  };

  return (
    <LogView
      name={commandName}
      rows={rows}
      loaded={loaded}
      onClear={clear}
      paused={paused}
      canPause={loaded}
      pauseHint="Freeze the log. The command keeps running."
      onPausedChange={setPaused}
      hasTime
      emptyText={emptyText()}
    >
      {error && (
        <div className="log-banner log-banner-error" role="alert">
          <span>Could not load the log. {error.message}</span>
          <button type="button" className="log-button" onClick={retry}>
            Retry
          </button>
        </div>
      )}
    </LogView>
  );
}

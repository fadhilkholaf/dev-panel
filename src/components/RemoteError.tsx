import { useState } from "react";
import { plainLines } from "../lib/plainText";
import type { AppError } from "../lib/types";
import { Button, IconButton } from "./Button";
import { CloseIcon, WarningIcon } from "./icons";

/**
 * These mean that someone may be posing as the server, so they get their own heading. The key may
 * also be that of a jump host, or one that was revoked.
 */
const HOST_KEY_TITLES: Partial<Record<AppError["code"], string>> = {
  host_key_unknown: "Stopped: the host key is not known",
  host_key_changed: "Stopped: the host key is not trusted",
};

const ADVICE: Partial<Record<AppError["code"], string>> = {
  sudo_refused: `To allow it, add this rule on the server yourself, with visudo. ${__APP_NAME__} never changes the server's configuration.`,
  unconfirmed: "Check the status before you try again.",
};

interface RemoteErrorProps {
  /** What did not work. */
  title: string;
  error: AppError;
  retryLabel?: string;
  retrying?: boolean;
  onRetry?: () => void;
  onDismiss?: () => void;
}

/** A problem with a server. What ssh or the server said is untrusted and shown as plain text. */
export function RemoteError(props: RemoteErrorProps) {
  const { title, error, retryLabel = "Retry", retrying, onRetry, onDismiss } = props;
  const hostKeyTitle = HOST_KEY_TITLES[error.code];
  const advice = ADVICE[error.code];
  return (
    <div
      className="remote-error"
      role="alert"
      data-host-key={hostKeyTitle !== undefined || undefined}
    >
      <WarningIcon />
      <div className="remote-error-body">
        <p className="remote-error-title">{hostKeyTitle ?? title}</p>
        <p>{error.message}</p>
        {error.detail && <pre className="remote-text">{plainLines(error.detail)}</pre>}
        {advice && <p>{advice}</p>}
        {error.example && <Example text={plainLines(error.example)} />}
      </div>
      {onRetry && (
        // Trying again does not solve a host key problem, so it must not look like the way out.
        <Button variant={hostKeyTitle ? "quiet" : undefined} unavailable={retrying} onClick={onRetry}>
          {hostKeyTitle ? "Check again" : retryLabel}
        </Button>
      )}
      {onDismiss && <IconButton label="Dismiss" icon={<CloseIcon />} onClick={onDismiss} />}
    </div>
  );
}

function Example({ text }: { text: string }) {
  const [result, setResult] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("Copied");
    } catch {
      setResult("Could not copy. Select the text instead.");
    }
  };
  return (
    <div className="remote-example">
      <pre className="remote-text">{text}</pre>
      <Button onClick={() => void copy()}>Copy</Button>
      <span className="hint" role="status">
        {result}
      </span>
    </div>
  );
}

import type { PortEntry } from "../lib/types";
import { processLabel } from "../state/portRules";
import { endProcess, isGone } from "../state/ports";
import { useSubmit } from "../state/useSubmit";
import { Modal } from "./Modal";

interface EndProcessDialogProps {
  entry: PortEntry;
  /** Other ports of the same process. */
  otherPorts: readonly number[];
  onClose: () => void;
}

export function EndProcessDialog({ entry, otherPorts, onClose }: EndProcessDialogProps) {
  const { busy, error, errorCode, submit } = useSubmit();
  // Without onSubmit the dialog only offers Close. A process that is gone cannot be confirmed again.
  const gone = isGone(errorCode);
  const handleSubmit = () =>
    submit(async () => {
      await endProcess(entry);
      onClose();
    });
  return (
    <Modal
      title={`Stop ${processLabel(entry)} (PID ${entry.pid})?`}
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={gone ? undefined : () => void handleSubmit()}
      submitLabel={busy ? "Stopping" : "Stop process"}
      submitVariant="danger"
    >
      <p>
        It is listening on port {entry.port}. {__APP_NAME__} did not start it. It ends immediately,
        and unsaved work in it is lost.
      </p>
      <p className="path">{entry.path ?? "Windows does not show where this program is stored."}</p>
      {otherPorts.length > 0 && (
        <p className="note note-warn">
          It also listens on {otherPorts.length === 1 ? "port" : "ports"} {otherPorts.join(", ")},
          which {otherPorts.length === 1 ? "closes" : "close"} too.
        </p>
      )}
    </Modal>
  );
}

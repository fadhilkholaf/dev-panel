import { type ReactNode, useEffect, useId, useLayoutEffect, useRef } from "react";
import { restoreLostFocus } from "../lib/focus";
import { Button } from "./Button";

interface ModalProps {
  title: string;
  onClose: () => void;
  /** While true, Escape and Cancel do nothing, so the outcome of the request is not lost. */
  busy?: boolean;
  /** Runs on submit. Without it the dialog only has a Close button. */
  onSubmit?: () => void;
  submitLabel?: string;
  submitVariant?: "primary" | "danger";
  submitUnavailable?: boolean;
  error?: string | null;
  size?: "small" | "large";
  children: ReactNode;
}

/** Focus goes to the element marked `data-autofocus`, else to the first one the browser picks. */
export function Modal({
  title,
  onClose,
  busy = false,
  onSubmit,
  submitLabel,
  submitVariant = "primary",
  submitUnavailable = false,
  error = null,
  size = "small",
  children,
}: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      // Closing, rather than just removing it, makes the browser give focus back.
      dialog.close();
      // The button that opened the dialog may be gone, e.g. after deleting its command.
      restoreLostFocus();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={`modal modal-${size}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      // Browsers can close a dialog without asking (Escape twice). `open` is true again when this
      // only reports the close from StrictMode's extra effect run.
      onClose={() => {
        if (!ref.current?.open) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && !submitUnavailable) onSubmit?.();
        }}
      >
        <h2 id={titleId}>{title}</h2>
        <div className="modal-body">{children}</div>
        {error !== null && <FormError message={error} />}
        <div className="modal-actions">
          <Button onClick={onClose} unavailable={busy} data-autofocus={submitVariant === "danger" || undefined}>
            {onSubmit ? "Cancel" : "Close"}
          </Button>
          {onSubmit && (
            <Button type="submit" variant={submitVariant} unavailable={busy || submitUnavailable}>
              {submitLabel}
            </Button>
          )}
        </div>
      </form>
    </dialog>
  );
}

function FormError({ message }: { message: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => ref.current?.focus(), [message]);
  return (
    <p ref={ref} className="modal-error" role="alert" tabIndex={-1}>
      {message}
    </p>
  );
}

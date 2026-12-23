import { useRef, useState } from "react";
import { toAppError } from "../lib/ipc";
import type { AppError } from "../lib/types";

/** Runs one request at a time and keeps its error for display. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const running = useRef(false);

  const submit = async (task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (cause) {
      setError(toAppError(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return { busy, error: error?.message ?? null, errorCode: error?.code ?? null, submit };
}

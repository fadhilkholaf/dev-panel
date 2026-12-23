import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clearLogs, subscribeLogs } from "../lib/ipc";
import { foldCase, LogBuffer, LogRows, LogSearch } from "../lib/logBuffer";
import type { AppError, LogEvent } from "../lib/types";
import { usePageVisible } from "./usePageVisible";

export interface LogsState {
  rows: LogRows;
  /** False until the first snapshot has arrived. */
  loaded: boolean;
  /** The log is empty because it was cleared, not because nothing was printed. */
  cleared: boolean;
  error: AppError | null;
}

export interface Logs extends LogsState {
  retry: () => void;
  /** Rejects with an AppError. */
  clear: () => Promise<void>;
}

const INITIAL: LogsState = { rows: LogRows.EMPTY, loaded: false, cleared: false, error: null };

/**
 * One command's log. Nothing is subscribed while paused or while the window is
 * hidden; the snapshot that opens every subscription fills in what was missed.
 * Mount the caller with key={commandId}.
 */
export function useLogs(commandId: string, paused: boolean): Logs {
  const [state, setState] = useState(INITIAL);
  const [attempt, setAttempt] = useState(0);
  const [buffer] = useState(() => new LogBuffer());
  const visible = usePageVisible();
  const active = visible && !paused;

  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const publish = () => {
      frame = 0;
      const { rows } = buffer;
      setState((previous) => ({
        rows,
        loaded: true,
        cleared: previous.cleared && rows.length === 0,
        error: null,
      }));
    };
    const onEvent = (event: LogEvent) => {
      buffer.apply(event);
      if (event.type === "cleared") setState((previous) => ({ ...previous, cleared: true }));
      // Several batches can arrive within a frame; render them together.
      if (event.type === "snapshot") publish();
      else if (frame === 0) frame = requestAnimationFrame(publish);
    };
    const onError = (error: AppError) => setState((previous) => ({ ...previous, error }));

    const unsubscribe = subscribeLogs(commandId, onEvent, onError);
    return () => {
      unsubscribe();
      if (frame !== 0) {
        // Show what was already received, so pausing does not hide a batch.
        cancelAnimationFrame(frame);
        publish();
      }
    };
  }, [active, attempt, buffer, commandId]);

  const retry = useCallback(() => {
    setState((previous) => ({ ...previous, error: null }));
    setAttempt((previous) => previous + 1);
  }, []);

  const clear = useCallback(async () => {
    await clearLogs(commandId);
    if (activeRef.current) return;
    // Not subscribed, so no "cleared" event will come.
    buffer.apply({ type: "cleared" });
    const { rows } = buffer;
    setState((previous) => ({ ...previous, rows, cleared: true }));
  }, [buffer, commandId]);

  return { ...state, retry, clear };
}

export interface LogSearchResult {
  /** Folded query; empty if there is no search. */
  needle: string;
  /** Matching lines only. */
  matches: LogRows;
  /** False while a very large log is still being searched. */
  done: boolean;
}

export function useLogSearch(rows: LogRows, query: string): LogSearchResult {
  const needle = foldCase(query);
  const search = useMemo(() => (needle === "" ? null : new LogSearch(needle)), [needle]);
  const [step, setStep] = useState(0);

  // update() only does work that is still missing, so running it during render
  // is safe and saves a second render for every batch of output.
  const result = useMemo(
    () => search?.update(rows) ?? { matches: LogRows.EMPTY, done: true },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- step asks for the next slice
    [search, rows, step],
  );

  useEffect(() => {
    if (result.done) return;
    const timer = setTimeout(() => setStep((previous) => previous + 1), 0);
    return () => clearTimeout(timer);
  }, [result]);

  return { needle, ...result };
}

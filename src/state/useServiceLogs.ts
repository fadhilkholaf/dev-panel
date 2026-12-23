import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeServiceLogs } from "../lib/ipc";
import { LogBuffer, LogRows } from "../lib/logBuffer";
import type { AppError, LogEvent, ServiceLogEvent } from "../lib/types";
import { SETTLE_MS } from "./serverRules";
import { usePageVisible } from "./usePageVisible";

type Connection = Omit<Extract<ServiceLogEvent, { type: "state" }>, "type">;

const CONNECTING: Connection = { state: "connecting", error: null };

interface ServiceLogsState {
  rows: LogRows;
  /** The log is empty because it was cleared, not because nothing was logged. */
  cleared: boolean;
}

export interface ServiceLogs extends ServiceLogsState {
  connection: Connection;
  /** The current request got as far as following the log. */
  wasLive: boolean;
  /** False until it may connect: see `mayConnect`. */
  allowed: boolean;
  live: boolean;
  /** Connects again, at the user's request. */
  connect: (live: boolean) => void;
  clear: () => Promise<void>;
}

interface Options {
  serverId: string;
  unit: string;
  paused: boolean;
  /**
   * The server is known to answer. Until then this hook does not connect by itself, so that opening
   * a server that refuses the login causes one failed attempt, not two. Turning false later does not
   * end a connection.
   */
  mayConnect: boolean;
}

/**
 * A service's journal. Every connection is a login on the server. So it connects once per request
 * of the user, and again only if a live log was interrupted because the window was hidden. Mount
 * the caller with a key, so that another service starts afresh.
 */
export function useServiceLogs({ serverId, unit, paused, mayConnect }: Options): ServiceLogs {
  const [state, setState] = useState<ServiceLogsState>({ rows: LogRows.EMPTY, cleared: false });
  const [connection, setConnection] = useState(CONNECTING);
  const [wasLive, setWasLive] = useState(false);
  /** A new object for each time the user wants to connect. */
  const [request, setRequest] = useState({ live: false });
  /** The request that is done or has failed. It must not be sent again by itself. */
  const finished = useRef<typeof request | null>(null);
  const [allowed, setAllowed] = useState(mayConnect);
  if (mayConnect && !allowed) setAllowed(true);
  const [buffer] = useState(() => new LogBuffer());
  const visible = usePageVisible();

  // Pausing only freezes what is shown: ending the connection would cost a new login to resume.
  const pausedRef = useRef(paused);
  const publish = useCallback(() => {
    if (pausedRef.current) return;
    const { rows } = buffer;
    setState((previous) => ({ rows, cleared: previous.cleared && rows.length === 0 }));
  }, [buffer]);
  useEffect(() => {
    pausedRef.current = paused;
    publish();
  }, [paused, publish]);

  useEffect(() => {
    if (!visible || !allowed || finished.current === request) return;
    setConnection(CONNECTING);
    let frame = 0;
    let unsubscribe = () => {};
    let connected = false;
    /**
     * What arrived before the journal did: an empty snapshot and perhaps complaints from ssh. The
     * older lines stay on screen until there is something to replace them with. If the connection
     * fails, they stay for good; its `error` has the complaints.
     */
    let held: LogEvent[] | null = [];
    const release = () => {
      held?.forEach((event) => buffer.apply(event));
      held = null;
    };

    const onState = (next: Connection) => {
      if (next.state === "done" || next.state === "failed") finished.current = request;
      setConnection(next);
      if (next.state === "live") {
        connected = true;
        setWasLive(true);
        if (held?.some((event) => event.type === "lines")) release();
      }
      if (next.state === "done") release();
      if (held === null) publish();
    };
    const onEvent = (event: ServiceLogEvent) => {
      if (event.type === "state") return onState(event);
      if (held === null) {
        buffer.apply(event);
      } else {
        held.push(event);
        if (event.type !== "lines") return;
        if (!connected && !event.lines.some((line) => line.stream === "stdout")) return;
        release();
      }
      // Several batches can arrive within a frame; render them together.
      if (frame === 0) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          publish();
        });
      }
    };
    const onError = (error: AppError) => onState({ state: "failed", error });

    const timer = setTimeout(() => {
      unsubscribe = subscribeServiceLogs(serverId, unit, request.live, onEvent, onError);
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      unsubscribe();
      if (frame !== 0) {
        // Show what was already received.
        cancelAnimationFrame(frame);
        publish();
      }
    };
  }, [visible, allowed, request, buffer, publish, serverId, unit]);

  const connect = useCallback((live: boolean) => {
    setAllowed(true);
    // Now, not when the effect runs, so that an error and its button go in the same render.
    setConnection(CONNECTING);
    setWasLive(false);
    setRequest({ live });
  }, []);

  /** Only empties the view. The journal on the server stays as it is. */
  const clear = useCallback(async () => {
    buffer.apply({ type: "cleared" });
    setState({ rows: buffer.rows, cleared: true });
  }, [buffer]);

  return { ...state, connection, wasLive, allowed, live: request.live, connect, clear };
}

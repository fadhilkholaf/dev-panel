import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { restoreLostFocus } from "../lib/focus";
import { plural } from "../lib/format";
import type { PortEntry } from "../lib/types";
import { openCommand } from "../state/actions";
import {
  addressHint,
  filterPorts,
  ownerLabel,
  portKey,
  type PortSort,
  type PortSortKey,
  processLabel,
  sortPorts,
} from "../state/portRules";
import {
  askToEndProcess,
  dismissPortNotice,
  forgetPorts,
  refreshPorts,
  stopOwnPort,
  watchPorts,
} from "../state/ports";
import { canRun } from "../state/rules";
import { useCommandState, useStore } from "../state/store";
import { useFindShortcut } from "../state/useFindShortcut";
import { usePageVisible } from "../state/usePageVisible";
import { Button, IconButton } from "./Button";
import { EmptyState } from "./EmptyState";
import { CloseIcon, RestartIcon, SortIcon, StopIcon, WarningIcon } from "./icons";
import "./ports.css";

export function PortsView() {
  const visible = usePageVisible();
  useEffect(() => (visible ? watchPorts() : undefined), [visible]);
  useEffect(() => forgetPorts, []);

  const { entries, error, notices } = useStore((s) => s.ports);
  const [query, setQuery] = useState("");
  const [onlyMine, setOnlyMine] = useState(false);
  const [sort, setSort] = useState<PortSort>({ key: "port", descending: false });
  const [refreshing, setRefreshing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useFindShortcut(input);

  const shown = useMemo(
    () => sortPorts(filterPorts(entries ?? [], query, onlyMine), sort),
    [entries, query, onlyMine, sort],
  );
  const filtering = query.trim() !== "" || onlyMine;
  const count =
    entries === null
      ? ""
      : filtering
        ? `${shown.length} of ${plural(entries.length, "port")}`
        : plural(entries.length, "port");

  const refresh = async () => {
    setRefreshing(true);
    await refreshPorts();
    setRefreshing(false);
    // Retry disappears once it has worked.
    restoreLostFocus();
  };
  const clearFilter = () => {
    setQuery("");
    setOnlyMine(false);
    input.current?.focus();
  };

  return (
    <main className="ports-view" aria-label="Ports">
      <div className="ports-toolbar" role="group" aria-label="Port tools">
        <input
          ref={input}
          className="ports-filter"
          type="text"
          value={query}
          placeholder="Filter by port, process, PID or project"
          aria-label="Filter ports"
          title="Filter ports (Ctrl+F)"
          // The table takes this over while it is shown.
          data-focus-fallback={shown.length === 0 || undefined}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing) setQuery("");
          }}
        />
        <label className="check">
          <input
            type="checkbox"
            checked={onlyMine}
            onChange={(event) => setOnlyMine(event.target.checked)}
          />
          <span>Only my projects</span>
        </label>
        <span className="ports-count numeric">{count}</span>
        {/* Read out while filtering only, not each time a program opens a port. */}
        <span className="visually-hidden" role="status">
          {filtering && count}
        </span>
        <Button icon={<RestartIcon />} unavailable={refreshing} onClick={() => void refresh()}>
          Refresh
        </Button>
      </div>
      {notices.map(({ port, text }) => (
        <div key={port} className="banner banner-notice" role="status">
          <WarningIcon />
          <p>{text}</p>
          <IconButton
            label="Dismiss notice"
            icon={<CloseIcon />}
            onClick={() => {
              dismissPortNotice(port);
              restoreLostFocus();
            }}
          />
        </div>
      ))}
      {error !== null && entries !== null && (
        <div className="banner banner-error" role="alert">
          <WarningIcon />
          <p>Could not refresh the list, so it may be out of date. {error}</p>
          <Button unavailable={refreshing} onClick={() => void refresh()}>
            Retry
          </Button>
        </div>
      )}
      {entries === null && error === null && (
        <p className="loading" role="status">
          Loading ports
        </p>
      )}
      {entries === null && error !== null && (
        <div className="load-error" role="alert">
          <EmptyState
            title="Could not list the ports"
            action={
              <Button variant="primary" unavailable={refreshing} onClick={() => void refresh()}>
                Retry
              </Button>
            }
          >
            {error}
          </EmptyState>
        </div>
      )}
      {entries?.length === 0 && (
        <EmptyState title="Nothing is listening">
          No program on this computer is listening on a TCP port.
        </EmptyState>
      )}
      {entries !== null && entries.length > 0 && shown.length === 0 && (
        <EmptyState title="No matching ports" action={<Button onClick={clearFilter}>Clear filter</Button>}>
          {query.trim() === ""
            ? "None of your commands is listening on a port."
            : `Nothing matches "${query.trim()}"${onlyMine ? " in your projects" : ""}.`}
        </EmptyState>
      )}
      {shown.length > 0 && <PortsTable entries={shown} sort={sort} onSort={setSort} />}
    </main>
  );
}

const COLUMNS: { id: string; label: string; sortKey?: PortSortKey }[] = [
  { id: "port", label: "Port", sortKey: "port" },
  { id: "address", label: "Address" },
  { id: "process", label: "Process", sortKey: "process" },
  { id: "pid", label: "PID" },
  { id: "project", label: "Project", sortKey: "project" },
];

interface PortsTableProps {
  entries: readonly PortEntry[];
  sort: PortSort;
  onSort: (sort: PortSort) => void;
}

function PortsTable({ entries, sort, onSort }: PortsTableProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const focusedRow = useRef<string | null>(null);

  // The row that had the focus can leave the list, e.g. because its process was stopped.
  useLayoutEffect(() => {
    if (focusedRow.current === null || document.activeElement !== document.body) return;
    if (entries.some((entry) => portKey(entry) === focusedRow.current)) return;
    focusedRow.current = null;
    scroller.current?.focus();
  }, [entries]);

  // The whole table goes when its last row does.
  useLayoutEffect(() => {
    const table = scroller.current;
    return () => {
      if (table?.contains(document.activeElement)) restoreLostFocus();
    };
  }, []);

  return (
    <div
      ref={scroller}
      className="ports-scroller"
      role="region"
      aria-label="Listening ports"
      tabIndex={0}
      data-focus-fallback
      onFocus={(event) => {
        focusedRow.current = event.target.closest("tr")?.dataset.key ?? null;
      }}
    >
      <table className="ports-table" aria-label="Listening ports">
        <thead>
          <tr>
            {COLUMNS.map(({ id, label, sortKey }) => {
              const sorted = sortKey !== undefined && sort.key === sortKey;
              const direction = sort.descending ? "descending" : "ascending";
              return (
                <th
                  key={id}
                  scope="col"
                  className={`col-${id}`}
                  aria-sort={sorted ? direction : undefined}
                >
                  {sortKey === undefined ? (
                    label
                  ) : (
                    <button
                      type="button"
                      className="sort-button"
                      onClick={() =>
                        onSort({ key: sortKey, descending: sorted && !sort.descending })
                      }
                    >
                      {label}
                      {sorted && <SortIcon descending={sort.descending} />}
                    </button>
                  )}
                </th>
              );
            })}
            <th scope="col" className="col-action">
              <span className="visually-hidden">Stop</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <PortRow key={portKey(entry)} entry={entry} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PortRow({ entry }: { entry: PortEntry }) {
  const { port, addresses, pid, path, owner, blocked } = entry;
  const name = processLabel(entry);
  const addressText = addresses.join(", ");
  const hint = addressHint(addresses);
  return (
    <tr data-key={portKey(entry)} data-mine={owner !== null || undefined}>
      <th scope="row" className="numeric">
        {port}
      </th>
      <td>
        <span className="port-address">
          <span className="mono truncate" title={addressText}>
            {addressText}
          </span>
          {hint !== null && <span className="hint">{hint}</span>}
        </span>
      </td>
      <td className="truncate" title={path === null ? name : `${name}\n${path}`}>
        {name}
      </td>
      <td className="numeric">{pid}</td>
      <td>
        {owner !== null && (
          <button
            type="button"
            className="link"
            title={`${ownerLabel(entry)}\nShow this command`}
            onClick={() => {
              openCommand(owner.projectId, owner.commandId);
              // This button is gone by then, and with it the focus.
              setTimeout(() => {
                document.querySelector<HTMLElement>(".command-select[aria-current]")?.focus();
              });
            }}
          >
            <span className="truncate">{owner.projectName}</span>
            <span className="link-command truncate">: {owner.commandName}</span>
          </button>
        )}
      </td>
      <td className="port-action">
        {owner !== null ? (
          <OwnStopButton entry={entry} commandId={owner.commandId} />
        ) : (
          <StopButton
            entry={entry}
            reason={blocked?.message ?? null}
            onClick={() => askToEndProcess(entry)}
          />
        )}
      </td>
    </tr>
  );
}

/** One of the user's own commands: stopped like on the Projects tab, so without asking. */
function OwnStopButton({ entry, commandId }: { entry: PortEntry; commandId: string }) {
  const state = useCommandState(commandId);
  const pending = useStore((s) => s.pending.has(commandId));
  const stopping = pending || state === "stopping";
  const reason = stopping
    ? "This command is already stopping."
    : canRun("stop", state)
      ? null
      : "This command is not running.";
  return (
    <StopButton entry={entry} reason={reason} onClick={() => void stopOwnPort(commandId)} />
  );
}

interface StopButtonProps {
  entry: PortEntry;
  /** Why it cannot be stopped. */
  reason: string | null;
  onClick: () => void;
}

function StopButton({ entry, reason, onClick }: StopButtonProps) {
  const reasonId = useId();
  return (
    <>
      <Button
        icon={<StopIcon />}
        aria-label={`Stop ${processLabel(entry)} on port ${entry.port}`}
        aria-describedby={reason === null ? undefined : reasonId}
        title={reason ?? undefined}
        unavailable={reason !== null}
        onClick={onClick}
      >
        Stop
      </Button>
      {reason !== null && (
        <span id={reasonId} hidden>
          {reason}
        </span>
      )}
    </>
  );
}

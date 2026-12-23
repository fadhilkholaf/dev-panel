import { useEffect, useId, useState } from "react";
import { listSshHosts } from "../lib/ipc";
import type { Server } from "../lib/types";
import { hostProblem, isRestarting, restartEffect, serviceKey } from "../state/serverRules";
import { addService, removeServer, removeService, restartService, saveServer } from "../state/servers";
import { useCheck, useStore } from "../state/store";
import { useSubmit } from "../state/useSubmit";
import { Modal } from "./Modal";

interface ServerDialogProps {
  server: Server;
  onClose: () => void;
}

const WAIT_FOR_RESTART = "is still being restarted. Wait until that is done.";

/** A service of this server that is being restarted, if there is one. */
const useRestarting = (server: Server | null) =>
  useStore((s) =>
    server?.services.find((unit) => isRestarting(s.restarts.get(serviceKey(server.id, unit)))),
  );

/** `server` is null to add one. */
export function ServerDialog({ server, onClose }: { server: Server | null; onClose: () => void }) {
  const [host, setHost] = useState(server?.host ?? "");
  // A name that was taken from the host follows it when the host is changed.
  const [name, setName] = useState(server && server.name !== server.host ? server.name : "");
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const { busy, error, submit } = useSubmit();
  const listId = useId();
  const hintId = useId();
  const problem = hostProblem(host.trim());
  const restarting = useRestarting(server);
  // The outcome of the restart would appear at a service of the new host.
  const mustWait = restarting !== undefined && host.trim() !== server?.host;

  // Suggestions only, so nothing is said if they cannot be read.
  useEffect(() => {
    listSshHosts().then(setSuggestions, () => {});
  }, []);

  const handleSubmit = () =>
    submit(async () => {
      await saveServer({
        id: server?.id ?? null,
        name: name.trim() || host.trim(),
        host: host.trim(),
      });
      onClose();
    });

  return (
    <Modal
      title={server ? `Edit ${server.name}` : "Add server"}
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel={server ? "Save changes" : "Add server"}
      submitUnavailable={problem !== null || mustWait}
    >
      <div className="field">
        <label htmlFor={`${listId}-host`}>SSH host</label>
        <input
          id={`${listId}-host`}
          className="mono"
          data-autofocus
          value={host}
          required
          list={listId}
          placeholder="Host alias or name"
          spellCheck={false}
          autoComplete="off"
          aria-describedby={hintId}
          aria-invalid={problem !== null || undefined}
          onChange={(event) => setHost(event.target.value)}
        />
        <datalist id={listId}>
          {suggestions.map((alias) => (
            <option key={alias} value={alias} />
          ))}
        </datalist>
        <p id={hintId} className="hint" aria-live="polite">
          {problem === null ? (
            `Uses your SSH config, keys and agent. ${__APP_NAME__} never asks for a password.`
          ) : (
            <span className="text-danger">{problem}</span>
          )}
        </p>
      </div>
      <label className="field">
        <span>Name</span>
        <input
          value={name}
          placeholder={host.trim() || "Same as the host"}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <p className="hint">{__APP_NAME__} connects only to the server you have open.</p>
      {mustWait && (
        <p className="note note-warn">
          {restarting} {WAIT_FOR_RESTART}
        </p>
      )}
    </Modal>
  );
}

export function RemoveServerDialog({ server, onClose }: ServerDialogProps) {
  const restarting = useRestarting(server);
  const { busy, error, submit } = useSubmit();
  const handleSubmit = () =>
    submit(async () => {
      await removeServer(server.id);
      onClose();
    });
  return (
    <Modal
      title={`Remove ${server.name}?`}
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel="Remove server"
      submitVariant="danger"
      submitUnavailable={restarting !== undefined}
    >
      <p>It is only removed from this list. Nothing changes on the server.</p>
      <p className="path">{server.host}</p>
      {restarting !== undefined && (
        <p className="note note-warn">
          {restarting} {WAIT_FOR_RESTART}
        </p>
      )}
    </Modal>
  );
}

export function AddServiceDialog({ server, onClose }: ServerDialogProps) {
  const [unit, setUnit] = useState("");
  const { busy, error, submit } = useSubmit();
  const handleSubmit = () =>
    submit(async () => {
      await addService(server.id, unit.trim());
      onClose();
    });
  return (
    <Modal
      title={`Add service on ${server.name}`}
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel="Add service"
    >
      <label className="field">
        <span>Service name</span>
        <input
          className="mono"
          data-autofocus
          value={unit}
          required
          placeholder="nginx"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setUnit(event.target.value)}
        />
      </label>
      <p className="hint">
        The systemd name. You can leave out ".service". This only adds it to the list here.
      </p>
    </Modal>
  );
}

export function RemoveServiceDialog({
  server,
  unit,
  onClose,
}: ServerDialogProps & { unit: string }) {
  const restarting = useStore((s) => isRestarting(s.restarts.get(serviceKey(server.id, unit))));
  const { busy, error, submit } = useSubmit();
  const handleSubmit = () =>
    submit(async () => {
      await removeService(server.id, unit);
      onClose();
    });
  return (
    <Modal
      title={`Remove ${unit}?`}
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel="Remove from list"
      submitVariant="danger"
      submitUnavailable={restarting}
    >
      <p>
        It is only removed from this list. The service on {server.name} stays as it is and is not
        stopped.
      </p>
      {restarting && (
        <p className="note note-warn">
          {unit} {WAIT_FOR_RESTART}
        </p>
      )}
    </Modal>
  );
}

export function RestartServiceDialog({
  server,
  unit,
  onClose,
}: ServerDialogProps & { unit: string }) {
  const check = useCheck(server.id);
  // An older status says nothing about now.
  const state =
    check?.error === null ? check.statuses?.find((item) => item.unit === unit)?.state : undefined;
  return (
    <Modal
      title={`Restart ${unit} on ${server.name}?`}
      onClose={onClose}
      onSubmit={() => {
        onClose();
        void restartService(server, unit);
      }}
      submitLabel="Restart service"
      submitVariant="danger"
    >
      <dl className="facts">
        <dt>Service</dt>
        <dd className="path">{unit}</dd>
        <dt>Server</dt>
        <dd>{server.name}</dd>
        <dt>SSH host</dt>
        <dd className="path">{server.host}</dd>
      </dl>
      <p>{restartEffect(state)}</p>
    </Modal>
  );
}

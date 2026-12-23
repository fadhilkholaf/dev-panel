import { useId, useState } from "react";
import type { Site } from "../lib/types";
import {
  DEFAULT_INTERVAL,
  DEFAULT_TIMEOUT,
  formatSeconds,
  intervalChoices,
  timeoutChoices,
} from "../state/siteRules";
import { removeSite, saveSite } from "../state/sites";
import { useSubmit } from "../state/useSubmit";
import { Modal } from "./Modal";

/** `site` is null to add one. */
export function SiteDialog({ site, onClose }: { site: Site | null; onClose: () => void }) {
  const [url, setUrl] = useState(site?.url ?? "");
  const [name, setName] = useState(site?.name ?? "");
  const [intervalSecs, setInterval] = useState(site?.intervalSecs ?? DEFAULT_INTERVAL);
  const [timeoutSecs, setTimeout] = useState(site?.timeoutSecs ?? DEFAULT_TIMEOUT);
  const { busy, error, submit } = useSubmit();
  const hintId = useId();

  const handleSubmit = () =>
    submit(async () => {
      await saveSite({ id: site?.id ?? null, name: name.trim(), url: url.trim(), intervalSecs, timeoutSecs });
      onClose();
    });

  return (
    <Modal
      title={site ? `Edit ${site.name}` : "Add site"}
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel={site ? "Save changes" : "Add site"}
    >
      <label className="field">
        <span>Address</span>
        <input
          className="mono"
          data-autofocus
          value={url}
          required
          placeholder="https://example.com"
          spellCheck={false}
          autoComplete="off"
          aria-describedby={hintId}
          onChange={(event) => setUrl(event.target.value)}
        />
      </label>
      <p id={hintId} className="hint">
        Saved as plain text, so leave out passwords and tokens.
      </p>
      <label className="field">
        <span>Name</span>
        <input
          value={name}
          placeholder="Same as the host"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <div className="field-row">
        <SecondsField
          label="Check every"
          value={intervalSecs}
          choices={intervalChoices(site?.intervalSecs ?? DEFAULT_INTERVAL)}
          onChange={setInterval}
        />
        <SecondsField
          label="Give up after"
          value={timeoutSecs}
          choices={timeoutChoices(site?.timeoutSecs ?? DEFAULT_TIMEOUT)}
          onChange={setTimeout}
        />
      </div>
      <p className="hint">
        A site is down if two checks in a row get no answer in time or an error (HTTP 400 and above).
      </p>
    </Modal>
  );
}

interface SecondsFieldProps {
  label: string;
  value: number;
  choices: number[];
  onChange: (seconds: number) => void;
}

function SecondsField({ label, value, choices, onChange }: SecondsFieldProps) {
  return (
    <label className="field site-seconds">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(Number(event.target.value))}>
        {choices.map((seconds) => (
          <option key={seconds} value={seconds}>
            {formatSeconds(seconds)}
          </option>
        ))}
      </select>
    </label>
  );
}

export function RemoveSiteDialog({ site, onClose }: { site: Site; onClose: () => void }) {
  const { busy, error, submit } = useSubmit();
  const handleSubmit = () =>
    submit(async () => {
      await removeSite(site.id);
      onClose();
    });
  return (
    <Modal
      title={`Remove ${site.name}?`}
      onClose={onClose}
      busy={busy}
      error={error}
      onSubmit={() => void handleSubmit()}
      submitLabel="Remove site"
      submitVariant="danger"
    >
      <p>It is no longer checked. Nothing changes on the site itself.</p>
      <p className="path">{site.url}</p>
    </Modal>
  );
}

import { useState } from "react";
import { restoreLostFocus } from "../lib/focus";
import type { Site } from "../lib/types";
import { openDialog } from "../state/actions";
import { formatSeconds, SITE_LABELS, siteDetails, siteProblem } from "../state/siteRules";
import { checkSite } from "../state/sites";
import { useStore } from "../state/store";
import { Button, IconButton } from "./Button";
import { EmptyState } from "./EmptyState";
import { AddIcon, DeleteIcon, EditIcon, RestartIcon, SiteIcon } from "./icons";

export function SitesView() {
  const sites = useStore((s) => s.sites);
  const empty = sites.length === 0;
  const addSite = (
    <Button
      icon={<AddIcon />}
      variant={empty ? "primary" : undefined}
      title="Add site (Ctrl+N)"
      onClick={() => openDialog({ kind: "site", siteId: null })}
    >
      Add site
    </Button>
  );
  return (
    <main className="project-view">
      <div className="project-header">
        <div className="project-title">
          <h2 className="truncate" tabIndex={-1} data-focus-fallback>
            Site checks
          </h2>
          <p className="project-path">
            Checked while {__APP_NAME__} is open, also when it is in the tray
          </p>
        </div>
        {!empty && addSite}
      </div>
      {empty ? (
        <EmptyState title="No sites yet" action={addSite}>
          Add the address of a website. {__APP_NAME__} checks it regularly and notifies you when it
          goes down or recovers.
        </EmptyState>
      ) : (
        <ul className="command-list site-list" aria-label="Sites">
          {sites.map((site) => (
            <SiteRow key={site.id} site={site} />
          ))}
        </ul>
      )}
    </main>
  );
}

function SiteRow({ site }: { site: Site }) {
  const { id, name, url, intervalSecs } = site;
  const status = useStore((s) => s.siteStatuses.get(id));
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = status?.state ?? "checking";
  const problem = error ?? siteProblem(status);

  const check = async () => {
    setChecking(true);
    setError(null);
    setError(await checkSite(site));
    setChecking(false);
    restoreLostFocus();
  };

  return (
    <li className="command-row service-row">
      <span className="command-state">
        <SiteIcon state={state} />
        {SITE_LABELS[state]}
      </span>
      <div className="site-text">
        <span className="truncate" title={`${name}\n${url}`}>
          <span className="command-name">{name}</span>
          <span className="service-description">{url}</span>
        </span>
        <span className="service-details">
          {[siteDetails(status, Date.now()), `every ${formatSeconds(intervalSecs)}`]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {problem !== null && (
          <span className={state === "down" || error !== null ? "site-problem text-danger" : "site-problem"}>
            {problem}
          </span>
        )}
      </div>
      <span className="command-actions">
        <Button
          icon={<RestartIcon />}
          className="btn-run"
          aria-label={`Check ${name} now`}
          unavailable={checking}
          onClick={() => void check()}
        >
          {checking ? "Checking" : "Check now"}
        </Button>
        <IconButton
          label={`Edit ${name}`}
          icon={<EditIcon />}
          onClick={() => openDialog({ kind: "site", siteId: id })}
        />
        <IconButton
          label={`Remove ${name}`}
          icon={<DeleteIcon />}
          onClick={() => openDialog({ kind: "remove-site", siteId: id })}
        />
      </span>
    </li>
  );
}

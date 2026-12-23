// The user's sites. The backend checks them by itself and reports every result.
import { restoreLostFocus } from "../lib/focus";
import * as ipc from "../lib/ipc";
import type { Site, SiteInput, SiteStatus } from "../lib/types";
import { selectTab } from "./actions";
import { mergeSiteStatuses, SITE_LABELS, siteDetails, siteProblem } from "./siteRules";
import { getStore, update } from "./store";

export const openSites = () => update({ sitesOpen: true });

/** After a click on a notification. */
export function showSites() {
  openSites();
  selectTab("servers");
  // The server that was open is gone, perhaps with the focus in it.
  restoreLostFocus();
}

export function applySiteStatus(status: SiteStatus) {
  const { siteStatuses, sites } = getStore();
  const before = siteStatuses.get(status.siteId)?.since ?? null;
  const merged = mergeSiteStatuses(siteStatuses, [status]);
  if (merged === siteStatuses) return;
  update({ siteStatuses: merged });
  const site = sites.find((item) => item.id === status.siteId);
  if (!site || before === status.since) return;
  if (status.state === "down") update({ announcement: `${site.name} is down` });
  if (status.state === "up" && before !== null) update({ announcement: `${site.name} is up again` });
}

/** Returns why it could not be checked. A site that is down is a result like any other. */
export async function checkSite(site: Site): Promise<string | null> {
  try {
    const status = await ipc.checkSite(site.id);
    applySiteStatus(status);
    const parts = [SITE_LABELS[status.state], siteDetails(status, Date.now()), siteProblem(status)];
    update({ announcement: `${site.name}: ${parts.filter(Boolean).join(". ")}` });
    return null;
  } catch (error) {
    const { message } = ipc.toAppError(error);
    update({ announcement: message });
    return message;
  }
}

/** Rejects on failure, so the dialog can show why. */
export async function saveSite(input: SiteInput) {
  const site = await ipc.saveSite(input);
  const { sites } = getStore();
  update({
    sites:
      input.id === null ? [...sites, site] : sites.map((item) => (item.id === site.id ? site : item)),
  });
}

/** Rejects on failure, so the dialog can show why. */
export async function removeSite(siteId: string) {
  await ipc.removeSite(siteId);
  const { sites, siteStatuses } = getStore();
  update({
    sites: sites.filter((site) => site.id !== siteId),
    siteStatuses: new Map([...siteStatuses].filter(([id]) => id !== siteId)),
  });
}

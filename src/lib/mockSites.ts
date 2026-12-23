// Sample sites for mockBackend.ts.
import { emit } from "@tauri-apps/api/event";
import type { AppError, Site, SiteInput, SiteStatus } from "./types";

type Args = Record<string, unknown>;
type Fail = (code: AppError["code"], message: string) => never;

export function mockSites(scene: string | null, fail: Fail) {
  let revision = 0;
  const status = (siteId: string, patch: Partial<SiteStatus>): SiteStatus => ({
    siteId,
    state: "up",
    since: Date.now() - 7_200_000,
    confirming: false,
    checkedAt: Date.now() - 20_000,
    httpStatus: 200,
    responseMs: 84,
    message: null,
    revision: ++revision,
    ...patch,
  });
  const site = (id: string, name: string, url: string): Site => ({
    id,
    name,
    url,
    intervalSecs: 60,
    timeoutSecs: 10,
  });
  const none = scene === "empty" || scene === "servers-empty";
  let sites: Site[] = none
    ? []
    : [
        site("w1", "Shop", "https://shop.example.com/health"),
        site("w2", "Blog", "https://blog.example.com/"),
        site("w3", "Docs", `https://docs.example.com/${"a-long-path/".repeat(12)}`),
        site("w4", "API", "https://api.example.com/up"),
        site("w5", "Intranet", "http://intranet.example.com/"),
      ];
  const down = { state: "down", httpStatus: null, responseMs: null } as const;
  const statuses = new Map(
    none
      ? []
      : [
          status("w1", {}),
          status("w2", { ...down, message: "Could not connect: <b>The certificate has expired.</b>" }),
          status("w3", { httpStatus: 503, message: "It answered with the error 503 (Service Unavailable).", confirming: true }),
          status("w4", { state: "checking", since: null, checkedAt: null, httpStatus: null, responseMs: null }),
          status("w5", { ...down, state: "offline", message: "Its name could not be found." }),
        ].map((item) => [item.siteId, item]),
  );
  const report = async (next: SiteStatus) => {
    statuses.set(next.siteId, next);
    await emit("site-status", structuredClone(next));
  };
  const check = async (siteId: string) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    const isDown = statuses.get(siteId)?.state === "down";
    await report(status(siteId, isDown ? { ...down, message: "No answer within 10 seconds." } : { checkedAt: Date.now() }));
    return statuses.get(siteId);
  };

  const handlers: Record<string, (args: Args) => unknown> = {
    save_site: ({ site: raw }): Site => {
      const input = raw as SiteInput;
      if (!/^https?:\/\/[^@\s]+$/.test(input.url)) {
        fail("invalid_input", "That is not a web address. Example: https://example.com");
      }
      const id = input.id ?? crypto.randomUUID();
      const saved: Site = { ...input, id, name: input.name || new URL(input.url).hostname };
      sites = input.id === null ? [...sites, saved] : sites.map((item) => (item.id === id ? saved : item));
      void check(id);
      return saved;
    },
    remove_site: ({ siteId }) => {
      sites = sites.filter((item) => item.id !== siteId);
      statuses.delete(String(siteId));
    },
    check_site: ({ siteId }) => check(String(siteId)),
  };
  return { handlers, sites: () => sites, statuses: () => [...statuses.values()] };
}

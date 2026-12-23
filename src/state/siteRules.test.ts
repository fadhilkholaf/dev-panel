import { describe, expect, test } from "bun:test";
import type { Site, SiteStatus } from "../lib/types";
import {
  formatMoment,
  formatSeconds,
  intervalChoices,
  mergeSiteStatuses,
  siteDetails,
  siteProblem,
  summarizeSites,
} from "./siteRules";

const site = (id: string): Site => ({
  id,
  name: id,
  url: "https://example.com/",
  intervalSecs: 60,
  timeoutSecs: 10,
});

const status = (siteId: string, patch: Partial<SiteStatus> = {}): SiteStatus => ({
  siteId,
  state: "up",
  since: 1000,
  confirming: false,
  checkedAt: 2000,
  httpStatus: 200,
  responseMs: 85,
  message: null,
  revision: 1,
  ...patch,
});

const held = (...items: SiteStatus[]) => new Map(items.map((item) => [item.siteId, item]));

test("mergeSiteStatuses keeps the newest and the same object if nothing is new", () => {
  const current = held(status("a", { revision: 5 }));
  expect(mergeSiteStatuses(current, [status("a", { revision: 4, state: "down" })])).toBe(current);
  const next = mergeSiteStatuses(current, [status("a", { revision: 6, state: "down" }), status("b")]);
  expect(next.get("a")?.state).toBe("down");
  expect(next.size).toBe(2);
});

describe("wording", () => {
  test("details name the time and the answer", () => {
    expect(siteDetails(undefined, 0)).toBe("");
    expect(siteDetails(status("a", { state: "checking", checkedAt: null }), 0)).toBe("");
    expect(siteDetails(status("a"), 2000)).toBe(`HTTP 200 · 85 ms · checked at ${formatMoment(2000, 2000)}`);
    const down = status("a", { state: "down", httpStatus: null, responseMs: null, message: "x" });
    expect(siteDetails(down, 2000)).toStartWith("down since ");
  });

  test("the date is added on another day", () => {
    const day = 24 * 60 * 60 * 1000;
    expect(formatMoment(0, 10 * day)).toBe(new Date(0).toLocaleString());
  });

  test("a problem says whether it is certain, and never blames the site for a lost connection", () => {
    expect(siteProblem(status("a"))).toBeNull();
    expect(siteProblem(status("a", { message: "Refused.", confirming: true }))).toBe(
      "Refused. Checking again to be sure.",
    );
    expect(siteProblem(status("a", { state: "down", message: "Bad\u202E\u001b[31m" }))).not.toMatch(
      /[\u202E\u001b]/,
    );
    expect(siteProblem(status("a", { state: "offline", message: "Refused." }))).toContain("no connection");
  });

  test("summary puts problems first", () => {
    const sites = [site("a"), site("b")];
    expect(summarizeSites([], new Map()).text).toBe("No sites");
    expect(summarizeSites(sites, new Map()).text).toBe("Checking");
    expect(summarizeSites(sites, held(status("a"), status("b", { state: "down" })))).toEqual({
      text: "1 down",
      problem: true,
    });
    expect(summarizeSites(sites, held(status("a"), status("b"), status("gone", { state: "down" }))).text).toBe(
      "2 of 2 up",
    );
  });

  test("durations", () => {
    expect([30, 60, 90, 300, 3600, 7200].map(formatSeconds)).toEqual([
      "30 seconds",
      "1 minute",
      "90 seconds",
      "5 minutes",
      "1 hour",
      "2 hours",
    ]);
  });
});

test("an unusual saved interval stays selectable", () => {
  expect(intervalChoices(60)).toEqual([30, 60, 300, 900, 1800, 3600]);
  expect(intervalChoices(45)).toEqual([30, 45, 60, 300, 900, 1800, 3600]);
});

// Summary's signals over `tmb dashboard`: which items each key figure counts, what makes a state, and the same figures
// before and after a date, on made-up projects of deliveries in a row.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { InsightCost, InsightSignals, Signal, SignalKey } from "../../../src/dashboard/answers/index.ts";
import type { Row } from "../../../src/dashboard/web/api/index.ts";
import { readApi, renderSteps } from "./api-fixtures.ts";
import { type Delivery, DELIVERY_HOURS, GOOD_DELIVERY, writeDeliveries } from "./deliveries.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

setDefaultTimeout(30_000);

const NOW = Date.now();
const HOUR_MS = 3_600_000;
const dayOf = (place: number, count: number, hours = 0) => new Date(NOW - ((count - place) * DELIVERY_HOURS - hours) * HOUR_MS).toISOString().slice(0, 10);

const LONG = 200;
/** The first delivery of the change that lasts. */
const CHANGE = LONG - 50;
/** The first delivery that costs more: a pull request's windows are shorter than a task's. */
const COSTLIER_FROM = LONG - 26;
/** The first delivery of the change that only just came. */
const FLICKER = LONG - 6;
/** From here on the remote checks ran. */
const REMOTE_FROM = LONG - 20;
const NEWEST = LONG - 1;

const LONG_PROJECT = Array.from({ length: LONG }, (_, i): Delivery => {
  const isAfter = i >= CHANGE;
  return {
    checked: isAfter ? i % 2 === 0 : i % 10 !== 0,
    reviewed: i < FLICKER,
    remote: i < REMOTE_FROM ? null : i % 4 === 0 ? "failed" : "passed",
    reopened: !isAfter && i % 3 === 0,
    mergeHours: 1 + (i % 3) / 10,
    amount: i === NEWEST ? null : i >= COSTLIER_FROM ? 5 + (i % 3) / 10 : 2 + (i % 3) / 10,
  };
});

let scratch: string;
const dashboards: Record<"long" | "short", RunningDashboard> = {} as never;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-insights-signals-")));
  const projects = { long: LONG_PROJECT, short: Array.from({ length: 12 }, () => GOOD_DELIVERY) };
  for (const [name, deliveries] of Object.entries(projects)) writeDeliveries(path.join(scratch, name), NOW, deliveries);
  for (const name of ["long", "short"] as const) dashboards[name] = await spawnDashboard(path.join(scratch, name));
}, 120_000);

afterAll(() => {
  for (const dashboard of Object.values(dashboards)) dashboard.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function signals(project: keyof typeof dashboards, query = ""): Promise<InsightSignals & { by: Record<SignalKey, Signal> }> {
  const read = await readApi<InsightSignals>(new URL(`/api/insights/signals?tz_offset=0${query}`, dashboards[project].url));
  return { ...read, by: Object.fromEntries(read.signals.map((signal) => [signal.key, signal])) as Record<SignalKey, Signal> };
}

/** The place in the row of every delivery whose task or pull request `ids` names. */
async function placesOf(list: "tasks" | "pull-requests", ids: readonly string[]): Promise<number[]> {
  const rows = await readApi<Row[]>(new URL(`/api/${list}`, dashboards.long.url));
  const placeOf = new Map(rows.map((row) => [String(row["id"]), list === "tasks" ? Number(String(row["title"]).replace("Task ", "")) : Number(String(row["url"]).split("/").at(-1)) - 1]));
  return ids.map((id) => placeOf.get(id)!).sort((a, b) => a - b);
}
const places = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

describe("each signal's items", () => {
  test("a task counts once, at its first check run, the newest 50 against the 150 before", async () => {
    const { firstCheckPassed } = (await signals("long")).by;
    expect(firstCheckPassed.latest).toMatchObject({ value: 0.5, basis: 50 });
    expect(firstCheckPassed.usual).toMatchObject({ value: 0.9, basis: 150 });
    expect(await placesOf("tasks", firstCheckPassed.ids)).toEqual(places(CHANGE, LONG));
  });

  test("a pull request counts by its first review, the newest 20 against the 40 before", async () => {
    const { firstReviewPassed } = (await signals("long")).by;
    expect(firstReviewPassed.latest).toMatchObject({ value: 0.7, basis: 20 });
    expect(firstReviewPassed.usual).toMatchObject({ value: 1, basis: 40 });
    expect(await placesOf("pull-requests", firstReviewPassed.ids)).toEqual(places(LONG - 20, LONG));
  });

  test("a passed review counts only where remote checks ran on its commit, and fails by one that failed after it", async () => {
    const { remoteFailedAfterReview } = (await signals("long")).by;
    expect(remoteFailedAfterReview.latest).toMatchObject({ value: 0.25, basis: LONG - REMOTE_FROM });
    expect(await placesOf("pull-requests", remoteFailedAfterReview.ids)).toEqual(places(REMOTE_FROM, LONG));
  });

  test("a closed task counts as reopened when it ever went back to work", async () => {
    const { tasksReopened } = (await signals("long")).by;
    expect(tasksReopened.latest).toMatchObject({ value: 0, basis: 50 });
    expect(tasksReopened.usual).toMatchObject({ value: 1 / 3, basis: 150 });
  });

  test("a merged pull request counts by its median hours to merge, and by its amount only when every run has a price, as on its own card", async () => {
    const { timeToMerge, amountPerPullRequest } = (await signals("long")).by;
    expect(timeToMerge.latest).toMatchObject({ basis: 20 });
    expect(timeToMerge.latest.value! / HOUR_MS).toBeCloseTo(1.1, 3);
    expect(await placesOf("pull-requests", amountPerPullRequest.ids)).toEqual(places(NEWEST - 20, NEWEST));
    const { pullRequests } = await readApi<InsightCost>(new URL("/api/insights/cost?days=all&tz_offset=0", dashboards.long.url));
    const amounts = new Map(pullRequests.pullRequests.map(({ id, amount }) => [id, amount.totals[0]!.low]));
    const held = amountPerPullRequest.ids.map((id) => amounts.get(id)!).sort((a, b) => a - b);
    expect(amountPerPullRequest.latest).toMatchObject({ value: (held[9]! + held[10]!) / 2, basis: 20, tally: { runs: 20, priced: 20 } });
  });

  test("only the amount takes the run filters", async () => {
    const { by } = await signals("long", "&role=reviewer");
    expect(by.amountPerPullRequest.latest.basis).toBe(0);
    expect(by.firstCheckPassed.latest.basis).toBe(50);
  });
});

describe("the state", () => {
  test("a drop that lasts is worse and a rise that lasts better, each since the day it was first true", async () => {
    const { firstCheckPassed, tasksReopened, amountPerPullRequest } = (await signals("long")).by;
    expect([firstCheckPassed.state, tasksReopened.state, amountPerPullRequest.state]).toEqual(["worse", "better", "worse"]);
    for (const { since } of [firstCheckPassed, tasksReopened, amountPerPullRequest]) {
      expect(since! >= dayOf(CHANGE, LONG)).toBe(true);
      expect(since! < dayOf(NEWEST, LONG)).toBe(true);
    }
  });

  test("a drop of the last few items stands apart now and is still steady", async () => {
    const { firstReviewPassed } = (await signals("long")).by;
    expect(firstReviewPassed.latest.interval!.high).toBeLessThan(firstReviewPassed.usual.interval!.low);
    expect(firstReviewPassed).toMatchObject({ state: "steady", since: null });
  });

  test("too few items for two values say so, whatever they hold, and a reopening never recorded is not measured", async () => {
    expect((await signals("long")).by.remoteFailedAfterReview).toMatchObject({ state: "too_little", since: null, needed: 30 });
    const { signals: held, by } = await signals("short");
    expect(held.map(({ state }) => state)).toEqual(Array(6).fill("too_little"));
    expect(by.tasksReopened.latest).toEqual({ value: null, basis: 12, interval: null });
  });
});

describe("before and after a date", () => {
  const date = dayOf(CHANGE, LONG, DELIVERY_HOURS);

  test("the days from the date through today stand against as many right before, every item of both counted", async () => {
    const { split, by } = await signals("long", `&split=${date}`);
    const days = (Date.parse(split!.after.to) - Date.parse(split!.after.from)) / (24 * HOUR_MS) + 1;
    expect(split!.after).toEqual({ from: date, to: new Date(NOW).toISOString().slice(0, 10) });
    expect((Date.parse(split!.before.to) - Date.parse(split!.before.from)) / (24 * HOUR_MS) + 1).toBe(days);
    expect(Date.parse(date) - Date.parse(split!.before.to)).toBe(24 * HOUR_MS);
    expect(by.firstCheckPassed).toMatchObject({ state: "worse", since: null, needed: 10 });
    expect(by.firstCheckPassed.latest.basis).toBeGreaterThan(40);
    expect(by.firstCheckPassed.usual.basis).toBeGreaterThan(40);
    expect(by.remoteFailedAfterReview.state).toBe("too_little");
  });

  test("a range ends the days after, and a change that did not last counts in it", async () => {
    const [from, to] = [dayOf(CHANGE - 60, LONG), dayOf(CHANGE - 30, LONG)];
    const { split, by } = await signals("long", `&split=${from}..${to}`);
    expect(split!.after).toEqual({ from, to });
    expect(by.firstCheckPassed.state).toBe("steady");
    expect(by.firstCheckPassed.ids.length).toBe(by.firstCheckPassed.latest.basis);
  });

  test("a date that is none, or after today, is refused", async () => {
    for (const split of ["yesterday", "2026-13-01", "2999-01-01", `${date}T09`]) {
      const res = await fetch(new URL(`/api/insights/signals?tz_offset=0&split=${split}`, dashboards.long.url));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { message: string }).message).toContain("split");
    }
  });
});

describe("the page", () => {
  const HEADLINE = "[data-signals-headline]";
  const ROW = "[data-signal]";

  test("Summary opens with one sentence and a row per signal, each with a link to the work behind it", () => {
    const [summary] = renderSteps(dashboards.long.url, [{ hash: "#/insights/summary", texts: ["First check passed"], selectors: [HEADLINE, ROW, "[data-signal-work]", "[data-signals-waiting]"] }], [], { TZ: "UTC" });
    expect(summary!.found[HEADLINE]).toEqual(["Something is wrong. Costs more and works worse: tasks pass their first check less often than usual. Better than usual: tasks are reopened less often."]);
    expect(summary!.found[ROW]).toHaveLength(6);
    expect(summary!.found[ROW]![0]).toMatch(/Latest50%50 checked tasksUsual90%150 checked tasksWorseSince /);
    expect(summary!.found["[data-signal-work]"]).toEqual(["50 tasks", "20 pull requests", "20 pull requests", "50 tasks", "20 pull requests", "20 pull requests"]);
    expect(summary!.found["[data-signals-waiting]"]).toEqual(["Nothing waits on you, as of now"]);
  });

  test("the line above the card says what Summary compares, and on another section the period", () => {
    const LINE = "[data-period-line]";
    const [usual, split, flow] = renderSteps(
      dashboards.long.url,
      [
        { hash: "#/insights/summary?days=30", texts: ["First check passed"], selectors: [LINE] },
        { hash: `#/insights/summary?days=30&split=${dayOf(CHANGE, LONG)}`, texts: ["First check passed"], selectors: [LINE] },
        { hash: "#/insights/flow?days=30", texts: ["The last 30 days"], selectors: [LINE] },
      ],
      [],
      { TZ: "UTC" },
    );
    expect(usual!.found[LINE]![0]).toMatch(/^Summary compares your latest work with the work before it, whatever the period; every other chart shows the last 30 days, /);
    expect(split!.found[LINE]![0]).toMatch(/^Summary reads before and after .+; every other chart shows the last 30 days, /);
    expect(flow!.found[LINE]![0]).toMatch(/^The last 30 days, /);
  });

  test("the link opens the list on that work alone, with a way back to all of it", async () => {
    const { firstCheckPassed, firstReviewPassed } = (await signals("long")).by;
    const [tasks, pulls] = renderSteps(dashboards.long.url, [
      { hash: `#/tasks?ids=${firstCheckPassed.ids.slice(0, 3).join(".")}`, texts: ["behind a figure on Insights"], selectors: ["[data-named-rows]"] },
      { hash: `#/pulls?author=~any&ids=${firstReviewPassed.ids.slice(0, 1)}`, texts: ["behind a figure on Insights"], selectors: ["[data-named-rows]"] },
    ]);
    expect(tasks!.found["[data-named-rows]"]).toEqual(["Only the 3 tasks behind a figure on Insights.Show all"]);
    expect(tasks!.text).toContain(`Task ${CHANGE}`);
    expect(tasks!.text).not.toContain(`Task ${CHANGE - 1}`);
    expect(pulls!.found["[data-named-rows]"]).toEqual(["Only the 1 pull request behind a figure on Insights.Show all"]);
  });

  test("a date picked on the calendar reaches the address on Save, alone or as a range, and can be cleared", () => {
    const day = new Date(NOW - 3 * 24 * HOUR_MS).toISOString().slice(0, 10);
    const later = new Date(NOW - 24 * HOUR_MS).toISOString().slice(0, 10);
    const PERIOD_BUTTON = ".tmb-settings-menu-trigger[data-summary]:has(+ .tmb-settings-menu-trigger)";
    const open = [PERIOD_BUTTON, '[data-setting="split"] .tmb-settings-menu-sub-trigger'];
    const at = "#/insights/summary?days=30";
    const [alone, range, cleared] = renderSteps(
      dashboards.long.url,
      [
        { hash: at, texts: ["First check passed"], press: [...open, `[data-day="${day}"]`, "[data-calendar-save]"], selectors: [PERIOD_BUTTON] },
        { hash: at, texts: ["First check passed"], press: [...open, `[data-day="${day}"]`, `[data-day="${later}"]`, "[data-calendar-save]"], selectors: [HEADLINE] },
        { hash: `${at}&split=${day}`, texts: ["First check passed"], press: [PERIOD_BUTTON, "[data-split-clear]"], selectors: [HEADLINE] },
      ],
      [],
      { TZ: "UTC" },
    );
    expect(alone!.hash).toBe(`${at}&split=${day}`);
    expect(alone!.found[PERIOD_BUTTON]![0]).toContain("before and after");
    expect(range!.hash).toBe(`${at}&split=${day}..${later}`);
    expect(cleared!.hash).toBe(at);
  });
});

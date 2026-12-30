// The Insights page's mappings: each read's answer as the props its charts draw, the rows of each
// card's table, the not-measured note and the no-data state, the reads named with the period and filters, the period in words, the
// time zone offset and the repo, and the page's number formats.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComparedMeasure, InsightChecks, InsightCompare, InsightFlow, InsightHosts, InsightOutcomes, InsightQuality, InsightSummary, SummaryValue, InsightThroughput, InsightTime, InsightTokens, InsightTools, InsightWorkMix, DurationSpread, MeasureSummary, Spread, TimeBucket, TokenSpread } from "../../../src/dashboard/web/api/index.ts";
import { textOf } from "./html-text.ts";
import { unpriced } from "./usage-amounts.ts";

setDefaultTimeout(30_000);

// The web's .tsx is imported at run time, as the other dashboard tests do: the root typecheck has no JSX or DOM.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const INSIGHTS = path.join(WEB, "views", "insights");
const format = await import(path.join(INSIGHTS, "format.ts"));
const workMix = await import(path.join(INSIGHTS, "workMix.ts"));
const { LabelTiles } = await import(path.join(INSIGHTS, "WorkMixCards.tsx"));
const map = await import(path.join(INSIGHTS, "mappings.ts"));
const reads = await import(path.join(INSIGHTS, "reads.ts"));
const period = await import(path.join(INSIGHTS, "period.ts"));
const picking = await import(path.join(WEB, "ui", "rangePicking.ts"));
const filters = { ...(await import(path.join(INSIGHTS, "..", "..", "shared", "filters", "modelFilters.ts"))), ...(await import(path.join(INSIGHTS, "filters.ts"))) };
const { PeriodSummary } = await import(path.join(INSIGHTS, "PeriodMenu.tsx"));
const { DataTable } = await import(path.join(WEB, "shared", "DataTable.tsx"));
const { InsightCard } = await import(path.join(INSIGHTS, "InsightCard.tsx"));
const compare = await import(path.join(INSIGHTS, "compare.ts"));
const { seriesLooks } = await import(path.join(INSIGHTS, "..", "..", "ui", "charts", "series.ts"));
const flowMap = await import(path.join(INSIGHTS, "flow.ts"));
const summary = await import(path.join(INSIGHTS, "summary.ts"));
const { SummaryTiles } = await import(path.join(INSIGHTS, "SummaryCards.tsx"));
const prompts = await import(path.join(INSIGHTS, "prompts.ts"));
const models = await import(path.join(INSIGHTS, "models.ts"));
const hosts = await import(path.join(INSIGHTS, "hosts.ts"));
const rework = await import(path.join(INSIGHTS, "rework.ts"));
const { remoteFailures } = await import(path.join(INSIGHTS, "remoteFailures.ts"));
const { CountingHelp, EscapesToCi, RemoteFailureFigures, RemoteFailureRates } = await import(path.join(INSIGHTS, "RemoteFailuresCard.tsx"));
const { ChangeCell, columnsOf, ValueCell } = await import(path.join(INSIGHTS, "ComparePeriods.tsx"));
const ui = await import(path.join(WEB, "ui", "index.ts"));
const { BarList, StackedBar } = ui;
const { ChartTip, ShownTip } = await import(path.join(WEB, "ui", "charts", "parts.tsx"));
const { TooFewLine } = await import(path.join(INSIGHTS, "TooFewLine.tsx"));
const { OutlierRuns } = await import(path.join(INSIGHTS, "TimeCards.tsx"));
const { RefusalList, StoppedRunList } = await import(path.join(INSIGHTS, "QualityCards.tsx"));
const { WaitingList } = await import(path.join(INSIGHTS, "FlowCards.tsx"));
const sections = await import(path.join(INSIGHTS, "sections.ts"));
const { InsightSectionNav } = await import(path.join(INSIGHTS, "InsightSectionNav.tsx"));
const { seriesLook } = await import(path.join(WEB, "ui", "charts", "series.ts"));
const { STATUS } = await import(path.join(WEB, "shared", "status.ts"));

type Column = { series: { key: string; label?: string; kind?: string; word?: string; icon?: unknown; tone?: string; other?: boolean }[]; categories: { key: string; label: string; values: Record<string, number>; axis?: { text: string; note?: string }; basis?: string; notMeasured?: boolean }[] };
type Card = { label: string; table: { columns: string[]; rows: (string | number)[][] }; basis?: string; note?: string; subtitle?: string; empty: boolean; emptyText?: string; legend?: { series: { key: string }; value?: string }[] };
type Items = { items: { key: string; label: string; value: number; marker?: { label: string; value: number }; basis?: string; tip?: string }[] };
type Segments = { segments: { series: { key: string; kind?: string; word?: string; icon?: unknown; tone?: string; label?: string }; value: number }[] };

const COVERS = ["no amount", "0 of 1 run priced"];
const spread = (s: Partial<Spread>): Spread => ({ count: 0, p50: null, p95: null, max: null, buckets: [], notMeasured: 0, ...s });

const tokenSpread = (s: Partial<TokenSpread>): TokenSpread => ({ ...spread(s), sessions: 0, sessionsNotMeasured: 0, ...s });

const durations = (s: Partial<DurationSpread>): DurationSpread => ({ count: 0, p50: null, p90: null, fence: null, buckets: [], outliers: [], outlierCount: 0, notMeasured: 0, ...s });
const amountSpread = (runs: number, sessions = 0) => ({ ...tokenSpread({ notMeasured: runs + sessions, sessionsNotMeasured: sessions }), tally: unpriced(runs, sessions) });
const day = (date: string): TimeBucket => ({ from: date, to: date, partial: false });
const week = (from: string, to: string, partial = false): TimeBucket => ({ from, to, partial });
const byDay = { granularity: "day", minSample: 10 } as const;
const byWeek = { granularity: "week", minSample: 10 } as const;

describe("the number formats", () => {
  test.each([
    [42_000, "42 s"],
    [350, "350 ms"],
    [300_000, "5 min"],
    [320_000, "5 min 20 s"],
    [3_900_000, "1 h 5 min"],
    [7_200_000, "2 h"],
    [3_599_800, "1 h"],
  ])("a duration of %d ms reads %s", (ms, words) => expect(format.durationWords(ms)).toBe(words));

  test.each([
    [0, "0"],
    [340, "340"],
    [1_234, "1.2k"],
    [340_123, "340k"],
    [999_999, "1M"],
    [1_234_567, "1.2M"],
    [12_345_678, "12M"],
    [2_500_000_000, "2.5B"],
  ])("a count of %d reads %s", (n, short) => expect(format.shortCount(n)).toBe(short));

  test("the exact count groups its digits, and a day reads as a month and a day", () => {
    expect(format.exactCount(1_234_567)).toBe("1,234,567");
    expect(format.countWithExact(1_234_567)).toBe("1.2M (1,234,567)");
    expect(format.countWithExact(12)).toBe("12");
    expect(format.dayLabel("2026-12-21")).toBe("Dec 21");
    expect(format.percentWords(0.6)).toBe("60%");
  });

  test("a week reads by its first and last day, one the period cut short marked partial", () => {
    expect(format.bucketName(day("2026-12-21"))).toBe("Dec 21");
    expect(format.bucketName(week("2026-12-14", "2026-12-20"))).toBe("Dec 14 to Dec 20");
    expect(format.bucketName(week("2026-12-21", "2026-12-21", true))).toBe("Dec 21 (partial)");
    expect(format.bucketCell(week("2026-12-21", "2026-12-23", true))).toBe("2026-12-21 to 2026-12-23 (partial)");
  });

  test("what a figure rests on gains the few words only under the sample size", () => {
    const basis = { one: "measured run", many: "measured runs", few: "too few to compare" };
    expect(format.sampleWords(1, basis, 10)).toBe("1 measured run, too few to compare");
    expect(format.sampleWords(9, basis, 10)).toBe("9 measured runs, too few to compare");
    expect(format.sampleWords(10, basis, 10)).toBe("10 measured runs");
  });
});

describe("the sections", () => {
  type Section = { key: string; title: string; icon: unknown; cards: readonly string[] };
  const all = sections.INSIGHT_SECTIONS as readonly Section[];
  const at = (path?: string, param: string | null = null) => sections.openSection(path, sections.linkedCard(param)).key;

  test("eight, in order, each at its own address", () => {
    expect(all.map((s) => [s.key, s.title])).toEqual([["summary", "Summary"], ["work-mix", "Work mix"], ["models", "Models"], ["cost", "Cost"], ["hosts", "Hosts"], ["prompts", "Prompts"], ["quality", "Quality"], ["flow", "Flow"], ["explore", "Explore"]]);
    for (const { key } of all) expect(at(key)).toBe(key);
    expect(at()).toBe("summary");
    expect(at("nonsense")).toBe("summary");
  });

  test("every card stands on exactly one section", () => {
    const cards = all.flatMap((s) => s.cards);
    expect(new Set(cards).size).toBe(cards.length);
    expect(Object.fromEntries(all.map((s) => [s.key, s.cards]))).toEqual({
      summary: ["headline-measures", "compare-periods"],
      "work-mix": ["label-tokens", "type-tokens", "role-tokens", "issue-tokens", "area-by-type", "top-issues", "expensive-tasks"],
      models: ["model-share", "model-changes", "model-tokens", "model-durations", "model-averages", "output-tokens", "input-tokens", "cache-read-tokens", "cache-write-tokens", "task-tokens", "run-duration", "tool-calls-per-run", "output-tokens-per-run", "cache-hit-share", "calls-per-tool"],
      cost: ["cost-per-million", "task-tokens-amount", "usage-over-time", "amount-per-task", "amount-per-pull-request", "rework-amount", "role-amount"],
      hosts: ["host-share", "host-tokens", "host-durations", "host-pass-rate"],
      prompts: ["prompt-pass-rate", "prompt-tokens", "prompt-durations", "prompt-reviews"],
      quality: ["first-checks", "rework-rates", "remote-failures", "reopen-causes", "task-runs", "rerun-tasks", "review-failures", "reviews-passed", "pass-rates", "review-attempts", "failing-checks", "run-outcomes", "stop-causes", "stopped-runs", "gate-refusals"],
      flow: ["closed-tasks", "backlog", "status-today", "burn-up", "closes-per-day", "run-hours", "slowest-checks", "lead-time", "waiting"],
      explore: ["pivot", "change-impact"],
    });
  });

  test.each([
    ["tokens", "models"],
    ["time", "models"],
    ["throughput", "flow"],
    ["tools", "models"],
    ["outcomes", "quality"],
    ["quality", "quality"],
    ["flow", "flow"],
    ["checks", "flow"],
  ])("an old link to the section %s opens %s, the section that holds its card", (old, section) => {
    expect(at(undefined, old)).toBe(section);
    expect(all.find((s) => s.key === section)!.cards).toContain(sections.linkedCard(old));
  });

  test("a card's own key opens its section; a name of neither, or of Object's own, opens Summary; the path's section wins over the link's", () => {
    expect(at(undefined, "issue-tokens")).toBe("work-mix");
    expect(at(undefined, "nonsense")).toBe("summary");
    expect(at(undefined, "constructor")).toBe("summary");
    expect(at("models", "checks")).toBe("models");
  });

  test.each(["SideDock", "SideTabRow"])("%s links every section in order, each with its own icon and its name, the current one marked for a screen reader", (nav) => {
    const tabs = all.map((s) => [s.key, s.title, s.icon]);
    const markup = renderToStaticMarkup(createElement(ui[nav], { label: "Insights sections", tabs, active: "quality", hrefOf: (key: string) => `#/insights/${key}` }));
    const links = [...markup.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)].map(([, attrs, inner]) => ({ href: /href="([^"]*)"/.exec(attrs!)![1], current: attrs!.includes('aria-current="page"'), name: textOf(inner!), icon: /<path[^>]*\bd="([^"]*)"/.exec(inner!)?.[1] }));
    expect(markup).toMatch(/<nav[^>]*aria-label="Insights sections"/);
    expect(links.map((l) => l.href)).toEqual(all.map((s) => `#/insights/${s.key}`));
    expect(links.map((l) => l.name)).toEqual(all.map((s) => s.title));
    expect(links.filter((l) => l.current).map((l) => l.name)).toEqual(["Quality"]);
    expect(links.every((l) => l.icon !== undefined)).toBe(true);
    expect(new Set(links.map((l) => l.icon)).size).toBe(all.length);
  });

  test("the page's section navigation is the dock on a wide screen", () => {
    const markup = renderToStaticMarkup(createElement(InsightSectionNav, { current: "quality" }));
    expect(markup).toMatch(/<nav[^>]*aria-label="Insights sections"[^>]*class="[^"]*tmb-side-dock/);
    expect(markup).toMatch(/href="#\/insights\/quality" aria-current="page"/);
  });
});

describe("the reads", () => {
  const none = { role: [], model: [], effort: [] };
  test("each read names the period, the time zone offset, the filters and the chosen repo", () => {
    expect(reads.insightRead("tokens", { period: { preset: "7" }, filters: none, by: null }, -480, null)).toBe("insights/tokens?days=7&tz_offset=-480");
    expect(reads.insightRead("checks", { period: { preset: "all" }, filters: none, by: null }, 60, "tmb")).toBe("insights/checks?days=all&tz_offset=60&repo=tmb");
    expect(reads.insightRead("time", { period: { preset: "custom", from: "2026-12-01", to: "2026-12-14" }, filters: { role: ["worker", "~none"], model_id: ["opus"], effort: [] }, by: null }, 0, null)).toBe(
      "insights/time?from=2026-12-01&to=2026-12-14&tz_offset=0&role=worker&role=%7Enone&model_id=opus",
    );
  });
});

test("the label group chosen reaches the work mix read alone, and the default names none", () => {
  const scope = { period: { preset: "30" }, filters: { role: [], model: [], effort: [] }, by: "day", labelGroup: "theme" };
  expect(reads.insightRead("work-mix", scope, 0, null)).toBe("insights/work-mix?days=30&tz_offset=0&label_group=theme");
  expect(reads.insightRead("work-mix", { ...scope, labelGroup: null }, 0, "tmb")).toBe("insights/work-mix?days=30&tz_offset=0&repo=tmb");
  expect(reads.insightRead("tools", scope, 0, null)).not.toContain("label_group");
});

test("the milestone chosen reaches the flow read alone, and the default names none", () => {
  const scope = { period: { preset: "30" }, filters: { role: [], model: [], effort: [] }, by: null, milestone: "M1" };
  expect(reads.insightRead("flow", scope, 0, null)).toBe("insights/flow?days=30&tz_offset=0&milestone=M1");
  expect(reads.insightRead("flow", { ...scope, milestone: null }, 0, null)).toBe("insights/flow?days=30&tz_offset=0");
  expect(reads.insightRead("summary", scope, 0, null)).not.toContain("milestone");
});

test("the periods compared reach the models and summary reads alone, and Single Period names none", () => {
  const scope = { period: { preset: "30" }, filters: { role: [], model: [], effort: ["high"] }, by: null, compared: [{ preset: "custom", from: "2026-11-01", to: "2026-11-30" }, { preset: "30" }] };
  expect(reads.insightRead("models", scope, 0, "tmb")).toBe("insights/models?days=30&tz_offset=0&effort=high&p1_from=2026-11-01&p1_to=2026-11-30&repo=tmb");
  expect(reads.insightRead("models", { ...scope, compared: [] }, 0, null)).toBe("insights/models?days=30&tz_offset=0&effort=high");
  expect(reads.insightRead("summary", { ...scope, by: "day" }, 0, null)).toBe("insights/summary?days=30&tz_offset=0&effort=high&by=day&p1_from=2026-11-01&p1_to=2026-11-30");
  expect(reads.insightRead("time", scope, 0, null)).not.toContain("p1_");
  expect(reads.insightRead("models", { ...scope, compared: [...scope.compared, { preset: "7" }] }, 0, null)).toBe("insights/models?days=30&tz_offset=0&effort=high&p1_from=2026-11-01&p1_to=2026-11-30&p3_days=7");
});

describe("Week, Day or Hour", () => {
  const scope = (by: string | null) => ({ period: { preset: "30" }, filters: { role: [], model: [], effort: [] }, by });

  test("the address names it under by; anything else leaves it to the period's length", () => {
    expect(reads.granularityOf(new URLSearchParams("by=week"))).toBe("week");
    expect(reads.granularityOf(new URLSearchParams("by=day"))).toBe("day");
    expect(reads.granularityOf(new URLSearchParams(""))).toBeNull();
    expect(reads.granularityOf(new URLSearchParams("by=month"))).toBeNull();
  });

  test("hours are offered beside days and weeks for a period of three days or fewer, and one named for a longer period is left to its length", () => {
    const today = "2026-12-21";
    const days = (from: string) => ({ preset: "custom", from, to: today });
    const offered = (chosen: object, compared: object[] = []) => reads.granularityChoices({ period: chosen, compared, today }).map((c: { label: string }) => c.label);
    expect(offered(days("2026-12-20"))).toEqual(["Week", "Day", "Hour"]);
    expect(offered(days("2026-12-19"))).toEqual(["Week", "Day", "Hour"]);
    for (const longer of [days("2026-12-18"), { preset: "7" }, { preset: "all" }]) expect(offered(longer)).toEqual(["Week", "Day"]);
    expect(offered(days("2026-12-20"), [days("2026-12-01"), days("2026-12-20")])).toEqual(["Week", "Day"]);
    const hour = new URLSearchParams("by=hour");
    expect(reads.granularityOf(hour, reads.granularityChoices({ period: days("2026-12-20"), compared: [], today }))).toBe("hour");
    expect(reads.granularityOf(hour, reads.granularityChoices({ period: { preset: "7" }, compared: [], today }))).toBeNull();
  });

  test("an hour is named with its day, by the clock under its column, and the day at the first hour of each", () => {
    const hour = (place: string) => ({ from: place, to: place, partial: false });
    expect(format.bucketName(hour("2026-12-21T09"))).toBe("Dec 21, 09:00 to 10:00");
    expect(format.bucketCell(hour("2026-12-21T09"))).toBe("2026-12-21 09:00");
    expect(format.bucketAxis(hour("2026-12-21T09"))).toEqual({ text: "09:00" });
    expect(format.bucketAxis(hour("2026-12-21T00"))).toEqual({ text: "00:00", note: "Dec 21" });
    expect(format.bucketPhrase(hour("2026-12-21T23"), "hour")).toBe("on Dec 21, 23:00 to 24:00");
  });

  test("the reads over time take the one chosen, the others and an unchosen one name none", () => {
    for (const name of ["tokens", "throughput", "outcomes"]) expect(reads.insightRead(name, scope("day"), 0, null)).toBe(`insights/${name}?days=30&tz_offset=0&by=day`);
    expect(reads.insightRead("time", scope("day"), 0, null)).toBe("insights/time?days=30&tz_offset=0");
    expect(reads.insightRead("tokens", scope(null), 0, null)).toBe("insights/tokens?days=30&tz_offset=0");
  });
});

describe("the period", () => {
  const today = "2026-12-21";
  const at = (query: string) => period.periodOf(new URLSearchParams(query), today);

  test("the calendar's ranges by group, in their order: weeks from Monday, this week and month ending today", () => {
    type Range = { group: string | null; label: string; span: { from: string; to: string } };
    expect(period.presetRanges("2026-12-23", "2026-12-08").map(({ group, label, span }: Range) => [group, label, span.from, span.to])).toEqual([
      ["Days", "Last 7 days", "2026-12-17", "2026-12-23"],
      ["Days", "Last 14 days", "2026-12-10", "2026-12-23"],
      ["Days", "Last 30 days", "2026-11-24", "2026-12-23"],
      ["Days", "Last 90 days", "2026-09-25", "2026-12-23"],
      ["Week", "This week", "2026-12-21", "2026-12-23"],
      ["Week", "Last week", "2026-12-14", "2026-12-20"],
      ["Week", "Two weeks ago", "2026-12-07", "2026-12-13"],
      ["Month", "This month", "2026-12-01", "2026-12-23"],
      ["Month", "Last month", "2026-11-01", "2026-11-30"],
      [null, "All time", "2026-12-08", "2026-12-23"],
    ]);
    const onNewYear = period.presetRanges("2027-01-01", null);
    const spans = (group: string) => onNewYear.filter((r: Range) => r.group === group).map((r: Range) => r.span);
    expect(spans("Week")).toEqual([{ from: "2026-12-28", to: "2027-01-01" }, { from: "2026-12-21", to: "2026-12-27" }, { from: "2026-12-14", to: "2026-12-20" }]);
    expect(spans("Month")).toEqual([{ from: "2027-01-01", to: "2027-01-01" }, { from: "2026-12-01", to: "2026-12-31" }]);
    expect(onNewYear.at(-1)).toMatchObject({ key: "all", span: { from: null, to: "2027-01-01" } });
  });

  type Picked = { preset: string } | { from: string; to: string; quarter?: true };
  const savedAddress = (picked: Picked, on: string) => new URLSearchParams(Object.entries(period.savedChanges([period.periodOfPick(picked, on)])).filter((entry): entry is [string, string] => entry[1] !== null));
  /** The button's words on `on` for a period saved from `picked` on `savedOn`. */
  const buttonOn = (picked: Picked, savedOn: string, on: string) => {
    const pick = picking.presetGroupPick(period.pickedOf(period.periodOf(savedAddress(picked, savedOn), on)), period.presetRanges(on, null), on);
    return pick && `${pick.group}: ${pick.label}`;
  };
  const daysOn = (query: URLSearchParams, on: string) => period.periodSpan(period.periodOf(query, on), on);

  test("7, 30, 90 days and All time stay presets, and dates stay dates", () => {
    for (const preset of ["7", "30", "90", "all"]) expect(period.periodOfPick(period.pickedOf({ preset }), today)).toEqual({ preset });
    const custom = { preset: "custom", from: "2026-12-01", to: "2026-12-14" };
    expect(period.periodOfPick(period.pickedOf(custom), today)).toEqual(custom);
    expect(savedAddress({ from: "2026-12-01", to: "2026-12-14" }, today).toString()).toBe("from=2026-12-01&to=2026-12-14");
  });

  test("a saved Last 14 days covers the last 14 days of whichever day it is read on, and the reads take its dates", () => {
    const address = savedAddress({ preset: "14" }, today);
    expect(address.toString()).toBe("days=14");
    expect(daysOn(address, today)).toEqual({ from: "2026-12-08", to: "2026-12-21" });
    expect(daysOn(address, "2027-01-05")).toEqual({ from: "2026-12-23", to: "2027-01-05" });
    expect(reads.insightRead("time", { period: period.periodOf(address, "2027-01-05"), filters: { role: [], model: [], effort: [] }, by: null }, 0, null)).toBe("insights/time?from=2026-12-23&to=2027-01-05&tz_offset=0");
  });

  test("every preset of every group is named by its button when reopened, that day and on a later one", () => {
    for (const { group, key, label } of period.presetRanges(today, null)) {
      for (const on of [today, "2027-02-10"]) expect(buttonOn({ preset: key }, today, on)).toBe(group && `${group}: ${label}`);
    }
    const q4 = { from: "2026-10-01", to: today, quarter: true } as const;
    for (const on of [today, "2026-12-30", "2027-02-10"]) expect(buttonOn(q4, today, on)).toBe("Quarter: Q4 2026");
    expect(savedAddress(q4, today).toString()).toBe("days=2026-q4");
    expect(daysOn(savedAddress(q4, today), "2027-02-10")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
  });

  test("in a quarter's first month This month and the quarter cover the same days, and the one chosen is the one reopened", () => {
    const october = "2026-10-20";
    const quarter = { from: "2026-10-01", to: october, quarter: true } as const;
    expect(daysOn(savedAddress({ preset: "this-month" }, october), october)).toEqual(daysOn(savedAddress(quarter, october), october));
    expect(buttonOn({ preset: "this-month" }, october, october)).toBe("Month: This month");
    expect(buttonOn(quarter, october, october)).toBe("Quarter: Q4 2026");
  });

  test("a quarter saved as dates before keeps its days and its button", () => {
    const old = new URLSearchParams("from=2026-07-01&to=2026-09-30");
    expect(daysOn(old, today)).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    expect(picking.presetGroupPick(period.pickedOf(period.periodOf(old, today)), [], today)).toEqual({ group: "Quarter", label: "Q3 2026" });
  });

  test("presets of several periods come back from the address each under its own name", () => {
    const picks: Picked[] = [{ preset: "last-week" }, { preset: "14" }, { preset: "this-month" }, { from: "2026-07-01", to: "2026-09-30", quarter: true }];
    const address = new URLSearchParams(Object.entries(period.savedChanges(picks.map((picked) => period.periodOfPick(picked, today)))).filter((entry): entry is [string, string] => entry[1] !== null));
    expect(Object.fromEntries(address)).toEqual({ compare: "1", p1_days: "last-week", days: "14", p3_days: "this-month", p4_days: "2026-q3" });
    expect(period.comparedPeriods(address, today).map(period.pickedOf)).toEqual(picks);
  });

  test("an address with days=7, 30 or 90 keeps that range, all is All Time, and anything else is the last 30 days", () => {
    expect(at("days=7")).toEqual({ preset: "7" });
    expect(at("days=30")).toEqual({ preset: "30" });
    expect(at("days=90")).toEqual({ preset: "90" });
    expect(at("days=all")).toEqual({ preset: "all" });
    expect(at("")).toEqual({ preset: "30" });
    for (const other of ["15", "custom", "next-week", "2026-q5", "2027-q1"]) expect(at(`days=${other}`)).toEqual({ preset: "30" });
  });

  test("an address with a good From and To is that custom period; a refused pair falls back", () => {
    expect(at("from=2026-12-01&to=2026-12-14")).toEqual({ preset: "custom", from: "2026-12-01", to: "2026-12-14" });
    expect(at("from=2026-12-14&to=2026-12-01&days=7")).toEqual({ preset: "7" });
    expect(at("from=2026-12-01&to=2026-12-30")).toEqual({ preset: "30" });
    expect(at("from=2026-12-01")).toEqual({ preset: "30" });
  });

  test("a From after its To, a date after today and a date not whole are refused in words", () => {
    expect(period.datesRefusal("2026-12-14", "2026-12-01", today)).toBe("From, 14 Dec 2026, is after To, 1 Dec 2026. Choose a From on or before To.");
    expect(period.datesRefusal("2026-12-01", "2026-12-22", today)).toBe("To, 22 Dec 2026, is in the future. Choose today, 21 Dec 2026, or earlier.");
    expect(period.datesRefusal("", "2026-12-14", today)).toBe("From is not a full date. Enter a day, month and year.");
    expect(period.datesRefusal("2026-12-01", "2026-02-30", today)).toBe("To is not a full date. Enter a day, month and year.");
    expect(period.datesRefusal("2026-12-21", "2026-12-21", today)).toBeNull();
  });

  test("the period is named in words, the year once when both days share it", () => {
    expect(period.periodWords({ preset: "custom", from: "2026-12-01", to: "2026-12-14" }, today)).toBe("1 Dec to 14 Dec 2026");
    expect(period.periodWords({ preset: "custom", from: "2025-12-30", to: "2026-01-02" }, today)).toBe("30 Dec 2025 to 2 Jan 2026");
    expect(period.periodWords({ preset: "7" }, today)).toBe("The last 7 days, 15 Dec to 21 Dec 2026");
    expect(period.periodWords({ preset: "all" }, today)).toBe("All time, through 21 Dec 2026");
    expect(period.periodPhrase({ preset: "30" })).toBe("in the last 30 days");
    expect(period.periodPhrase({ preset: "all" })).toBe("over all time");
    expect(period.periodPhrase({ preset: "custom", from: "2026-12-01", to: "2026-12-14" })).toBe("from 1 Dec to 14 Dec 2026");
    expect(period.periodPhrase({ preset: "custom", from: "2026-12-14", to: "2026-12-14" })).toBe("on 14 Dec 2026");
  });

  test("choosing a period sets its own parameters and drops the others", () => {
    expect(period.periodChanges({ preset: "90" })).toEqual({ days: "90", from: null, to: null });
    expect(period.periodChanges({ preset: "custom", from: "2026-12-01", to: "2026-12-14" })).toEqual({ days: null, from: "2026-12-01", to: "2026-12-14" });
  });

  test("today is the browser's local day", () => {
    const now = new Date(2026, 11, 21, 23, 30);
    expect(period.localToday(now)).toBe("2026-12-21");
  });
});

describe("the filters", () => {
  test("a button that opens a panel ends in the arrow the filter buttons beside it have", async () => {
    const { MeasureMenu } = await import(path.join(WEB, "views", "insights", "MeasureMenu.tsx"));
    const { FilterMenu } = await import(path.join(WEB, "shared", "index.ts"));
    const arrowOf = (html: string) => /<svg[^>]*data-menu-arrow.*?<path d="([^"]*)"/.exec(html)?.[1];
    const measure = arrowOf(renderToStaticMarkup(createElement(MeasureMenu, { measure: "tokens" })));
    expect(measure).toBeDefined();
    expect(arrowOf(renderToStaticMarkup(createElement(FilterMenu, { field: filters.ROLE_FIELD, options: [], chosen: [], onChange: () => {} })))).toBe(measure);
  });

  test("the address's role, vendor, family, model, model ID, effort and billing are the filters, each value a parameter of the reads", () => {
    const chosen = filters.filtersOf(new URLSearchParams("role=worker&role=reviewer&vendor=Anthropic&family=unknown&model=Opus&model_id=~none&effort=high&billing=OpenRouter+API"));
    expect(chosen).toEqual({ role: ["worker", "reviewer"], vendor: ["Anthropic"], family: ["unknown"], model: ["Opus"], model_id: ["~none"], effort: ["high"], billing: ["OpenRouter API"], intent: [] });
    expect(filters.activeFilterCount(chosen)).toBe(8);
    expect(new URLSearchParams(filters.filterParams(chosen)).toString()).toBe("role=worker&role=reviewer&vendor=Anthropic&family=unknown&model=Opus&model_id=%7Enone&effort=high&billing=OpenRouter+API");
    expect(filters.filterWords(chosen)).toEqual(["Role: worker", "Role: reviewer", "Vendor: Anthropic", "Family: Unknown", "Model: Opus", "Model ID: No model recorded", "Effort: high", "Billing: OpenRouter API"]);
    expect(filters.clearFilterChanges()).toEqual({ role: null, vendor: null, family: null, model: null, model_id: null, effort: null, billing: null, intent: null });
  });

  test("a menu's options are the read's values with their runs and main sessions counted, null as the no-value option, whose tooltip says sessions with no token use are counted", () => {
    const field = filters.FILTER_FIELDS.find((f: { key: string }) => f.key === "model");
    const options = filters.optionsOf(field, { role: [], model: [{ value: "opus", runs: 3, sessions: 2 }, { value: null, runs: 1, sessions: 0 }], effort: [] });
    expect(options).toEqual([
      { value: "opus", name: "opus", count: 5 },
      { value: "~none", name: "No model recorded", count: 1, title: "1 run whose record names no model. Sessions with no token use are counted here." },
    ]);
    const title = (runs: number, sessions: number) => filters.optionsOf(field, { model: [{ value: null, runs, sessions }] })[0].title;
    expect(title(2, 30)).toBe("2 runs and 30 main sessions whose record names no model. Sessions with no token use are counted here.");
    expect(title(0, 1)).toBe("1 main session whose record names no model. Sessions with no token use are counted here.");
  });

  test("every Model setting's value reads its plain name, and only a role that no run has says it is a main session's", () => {
    const held = [{ value: "Anthropic", runs: 0, sessions: 208 }];
    const names = filters.FILTER_FIELDS.map((field: { key: string }) => [field.key, filters.optionsOf(field, { role: held, vendor: held, family: held, model: held, model_id: held, effort: held })[0]]);
    const plain = { value: "Anthropic", name: "Anthropic", count: 208 };
    expect(Object.fromEntries(names)).toEqual({ role: { ...plain, name: "Anthropic (main session)" }, vendor: plain, family: plain, model: plain, model_id: plain, effort: plain });
    const role = filters.FILTER_FIELDS.find((field: { key: string }) => field.key === "role");
    const nameOf = (runs: number, sessions: number) => filters.optionsOf(role, { role: [{ value: "planner", runs, sessions }] })[0].name;
    expect([nameOf(200, 1), nameOf(1, 8), nameOf(3, 0), nameOf(0, 1)]).toEqual(["planner", "planner", "planner", "planner (main session)"]);
  });

  test("each menu lists its options A to Z, case ignored and numbers in natural order, with the missing value last", () => {
    const given: Record<string, (string | null)[]> = {
      role: ["worker", null, "Reviewer", "planner"],
      vendor: [null, "OpenAI", "Anthropic"],
      family: ["GPT", null, "Claude", "unknown"],
      model: ["Sonnet", "unknown", null, "Opus"],
      model_id: ["opus", "gpt-6.10-sol", null, "gpt-6.2-sol", "Haiku", "gpt-6.1-sol", "zeta"],
      effort: ["medium", "high", null, "low"],
      billing: ["Subscription", "Local", "OpenRouter API"],
      intent: [null],
    };
    const read = Object.fromEntries(Object.entries(given).map(([key, values]) => [key, values.map((value, i) => ({ value, runs: 9 - i, sessions: 0 }))]));
    const names = filters.FILTER_FIELDS.map((field: { key: string }) => filters.optionsOf(field, read).map((o: { name: string }) => o.name));
    expect(names).toEqual([
      ["planner", "Reviewer", "worker", "No role"],
      ["Anthropic", "OpenAI", "Not recorded"],
      ["Claude", "GPT", "Unknown", "No model recorded"],
      ["Opus", "Sonnet", "Unknown", "No model recorded"],
      ["gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.10-sol", "Haiku", "opus", "zeta", "No model recorded"],
      ["high", "low", "medium", "No effort"],
      ["Local", "OpenRouter API", "Subscription"],
      ["No intent"],
    ]);
  });

  test("the Model button says each setting's choice in words, a count when several, and All models when none", () => {
    const words = (over: object) => filters.modelSummary({ ...filters.NO_FILTERS, ...over });
    expect(words({ role: ["worker"] })).toBe("All models");
    expect(words({ vendor: ["Anthropic"], family: ["Claude"], model: ["Opus"], model_id: ["claude-opus-5-6"], effort: ["medium"] })).toBe("Anthropic · Claude · Opus · claude-opus-5-6 · medium");
    expect(words({ family: ["Claude", "GPT"], model_id: ["opus", "gpt-6"], effort: ["~none"] })).toBe("2 families · 2 model IDs · No effort");
    expect(words({ vendor: ["~none"], family: ["unknown"], model: ["unknown"] })).toBe("Vendor not recorded · Unknown family · Unknown model");
  });

  test("a chosen value the read no longer offers is dropped, the others kept, and nothing changes when all are offered", () => {
    const options = { role: [], vendor: [{ value: "OpenAI", runs: 1, sessions: 0 }], family: [{ value: "GPT", runs: 1, sessions: 0 }], model: [{ value: "Sol", runs: 1, sessions: 0 }], model_id: [], effort: [{ value: null, runs: 1, sessions: 0 }] };
    const chosen = { role: ["worker"], vendor: ["OpenAI"], family: ["Claude", "GPT"], model: ["Opus", "Sol"], model_id: ["claude-opus-5-5"], effort: ["~none"] };
    expect(filters.excludedChanges(chosen, options)).toEqual({ family: ["GPT"], model: ["Sol"], model_id: [] });
    expect(filters.excludedChanges({ ...chosen, family: ["GPT"], model: ["Sol"], model_id: [] }, options)).toBeNull();
  });
});

const SLOTS: Record<string, number> = { "planner opus": 0, haiku: 1, opus: 2 };
const tokens = (model: string, input: number, output: number, runs = 1, slot = SLOTS[model] ?? 0) => ({ model, input, output, cacheRead: 5000, cacheWrite: 1, runs, slot, amount: unpriced(runs) });
const mainTokens = (role: string, model: string, input: number, output: number, sessions = 1) => ({ role, model, input, output, cacheRead: 5000, cacheWrite: 1, sessions, amount: unpriced(0, sessions), slot: SLOTS[`${role} ${model}`] ?? 0 });
type TokenBuckets = InsightTokens["buckets"];
type GivenBucket = Omit<TokenBuckets[number], "sessions" | "sessionsNotMeasured" | "mainModels" | "roles" | "amount" | "toolUses"> & Partial<TokenBuckets[number]>;
/** A tokens read of these buckets, its counts summed over them; a bucket that names no session counts none. */
const tokensRead = (given: GivenBucket[], over: { granularity: "day" | "week"; minSample: number } = byDay, sessionsLeftOut: InsightTokens["sessionsLeftOut"] = []): InsightTokens => {
  const buckets = given.map((b) => ({ sessions: 0, sessionsNotMeasured: 0, mainModels: [], roles: [], toolUses: { calls: 0, runs: 0, notMeasured: 0 }, amount: unpriced(b.runs + b.notMeasured, (b.sessions ?? 0) + (b.sessionsNotMeasured ?? 0)), ...b }));
  const total = (key: "runs" | "notMeasured" | "sessions" | "sessionsNotMeasured") => buckets.reduce((n, b) => n + b[key], 0);
  return { ...over, buckets, amount: unpriced(total("runs") + total("notMeasured"), total("sessions") + total("sessionsNotMeasured")), roles: [], sessionsLeftOut, runs: total("runs"), notMeasured: total("notMeasured"), sessions: total("sessions"), sessionsNotMeasured: total("sessionsNotMeasured") };
};

describe("tokens over time", () => {
  const read = tokensRead([
    { ...day("2026-12-20"), runs: 2, notMeasured: 1, models: [tokens("opus", 100, 50, 2), tokens("haiku", 10, 1)] },
    { ...day("2026-12-21"), runs: 0, notMeasured: 2, models: [] },
  ]);

  test("the lead card is output tokens, one stacked series per source and model, with the other kinds' totals beside it", () => {
    const m: Column & Card & { others: { title: string; value: string }[] } = map.tokensChart(read, { preset: "30" });
    expect(m.series.map((x) => x.label)).toEqual(["Runs · opus", "Runs · haiku"]);
    expect(m.categories[0]!.values).toEqual({ "run:opus": 50, "run:haiku": 1 });
    expect(m.label).toContain("51 output tokens in the last 30 days, most on Dec 20");
    expect(m.legend!.map((l) => l.value)).toEqual(["50", "1"]);
    expect(m.others).toEqual([
      { title: "Input tokens", value: "110" },
      { title: "Cache read tokens", value: "10k" },
      { title: "Cache write tokens", value: "2" },
    ]);
    expect(m.table.columns).toEqual(["Day", "Source", "Model ID", "Runs", "Main sessions", "Output tokens", "Input tokens", "Cache read tokens", "Cache write tokens", "Total tokens", "Amount", "Amount covers"]);
    expect(m.table.rows[0]).toEqual(["2026-12-20", "Runs", "opus", 2, 0, 50, 100, 5000, 1, 5151, "no amount", "0 of 2 runs priced"]);
  });

  test("the Tokens card draws total tokens, the cache read share or tool uses in place of output tokens, the choice kept in the address", () => {
    const figures = map.TOKENS_FIGURE_CHOICES as { value: string; label: string }[];
    expect(figures.map(({ label }) => label)).toEqual(["Output tokens", "Total tokens", "Cache read share", "Tool uses"]);
    for (const { value } of figures) {
      const change = map.tokensFigureChange(value) as Record<string, string | null>;
      expect(map.tokensFigureOf(new URLSearchParams(Object.entries(change).filter((held): held is [string, string] => held[1] !== null)))).toBe(value);
    }
    expect(map.tokensFigureChange("output")).toEqual({ tokens_of: null });
    expect(map.tokensFigureOf(new URLSearchParams("tokens_of=nonsense"))).toBe("output");
  });

  test("total tokens add the four kinds, stacked as output tokens are", () => {
    const m: Column & Card = map.tokensFigureChart(read, { preset: "30" }, "total", "tokens");
    expect(m.categories[0]!.values).toEqual({ "run:opus": 5151, "run:haiku": 5012 });
    expect(m.label).toContain("10k total tokens in the last 30 days");
  });

  test("the cache read share is of the bucket's prompt tokens, and a bucket with none measured has no column, never 0%", () => {
    const m: Column & Card & { series: unknown[] } = map.tokensFigureChart(read, { preset: "30" }, "cacheShare", "tokens");
    expect(m.series).toHaveLength(1);
    expect(m.categories[0]!.values).toEqual({ cache_share: 10_000 / 10_112 });
    expect(m.categories[1]).toMatchObject({ values: {}, notMeasured: true });
    expect(m.label).toBe("Cache read share in the last 30 days: 99%, most on Dec 20 with 99%.");
    expect(m.table.rows).toEqual([["2026-12-20", "99%", 10_000, 10_112, 2, 0], ["2026-12-21", "not measured", 0, 0, 0, 0]]);
  });

  test("tool uses count the runs' calls, telling a run with none from one not measured, and say that main sessions are left out", () => {
    const uses = tokensRead([
      { ...day("2026-12-20"), runs: 2, notMeasured: 0, models: [], toolUses: { calls: 14, runs: 2, notMeasured: 1 } },
      { ...day("2026-12-21"), runs: 1, notMeasured: 0, models: [], toolUses: { calls: 0, runs: 0, notMeasured: 1 } },
      { ...day("2026-12-22"), runs: 1, notMeasured: 0, models: [], toolUses: { calls: 0, runs: 1, notMeasured: 0 } },
    ]);
    const m: Column & Card & { remarks: string[] } = map.tokensFigureChart(uses, { preset: "30" }, "toolUses", "tokens");
    expect(m.categories.map((c) => c.values)).toEqual([{ tool_uses: 14 }, {}, { tool_uses: 0 }]);
    expect(m.table.rows).toEqual([["2026-12-20", 14, 2, 1], ["2026-12-21", "not measured", 0, 1], ["2026-12-22", 0, 1, 0]]);
    expect(m.note).toContain("2 runs");
    expect(m.remarks.join(" ")).toContain("Main sessions are left out");
  });

  test("an amount covers every figure, so each choice draws the same amount", () => {
    const drawn = ({ label, categories, table }: Column & Card) => ({ label, categories, table });
    expect(drawn(map.tokensFigureChart(read, { preset: "30" }, "toolUses", "amount"))).toEqual(drawn(map.tokensChart(read, { preset: "30" }, "output", "amount")));
  });

  test("input, cache read and cache write tokens are each a chart of their own, a model keeping its place on every one", () => {
    const flipped = tokensRead([{ ...day("2026-12-20"), runs: 2, notMeasured: 0, models: [tokens("haiku", 900, 1), tokens("opus", 100, 50)] }]);
    for (const [measure, title, values] of [["input", "Input tokens", [100, 900]], ["cacheRead", "Cache read tokens", [5000, 5000]], ["cacheWrite", "Cache write tokens", [1, 1]]] as const) {
      const m: Column & Card = map.tokensChart(flipped, { preset: "30" }, measure);
      expect(m.series.map((x) => x.label)).toEqual(["Runs · opus", "Runs · haiku"]);
      expect(Object.values(m.categories[0]!.values).sort()).toEqual([...values].sort());
      expect(m.table.columns).toEqual(["Day", "Source", "Model ID", "Runs", "Main sessions", title, "Amount", "Amount covers"]);
    }
  });

  test("runs not measured are counted on the card, and a bucket of only such runs draws no column and reads not measured", () => {
    const m: Column & Card = map.tokensChart(read, { preset: "30" });
    expect(m.basis).toBe("2 measured runs, too few to compare");
    expect(m.note).toBe("3 runs not measured");
    expect(m.categories.map((c) => c.notMeasured ?? false)).toEqual([false, true]);
    expect(m.table.rows.at(-1)).toEqual(["2026-12-21", "not measured", "not measured", 2, 0, ...Array(7).fill("not measured")]);
    const markup = renderToStaticMarkup(createElement(ui.ColumnChart, { label: m.label, series: m.series, categories: m.categories }));
    expect(markup).toMatch(/data-category="2026-12-21" data-not-measured=""><text/);
    expect(markup).toContain('aria-label="Dec 20, Runs · opus: 50, column on 2 measured runs, too few to compare, no amount, 0 of 2 runs priced"');
    expect(ui.toCsv(m.table)).toContain("2026-12-21,not measured,not measured,2,0,not measured");
  });

  test("by the week, a column names its days and a cut week is marked partial under it, in its tooltip and in the table", () => {
    const weeks = tokensRead([{ ...week("2026-12-14", "2026-12-20"), runs: 12, notMeasured: 0, models: [tokens("opus", 1, 50, 12)] }, { ...week("2026-12-21", "2026-12-22", true), runs: 1, notMeasured: 0, models: [tokens("opus", 1, 5)] }], byWeek);
    const m: Column & Card = map.tokensChart(weeks, { preset: "30" });
    expect(m.subtitle).toBe("Output tokens per week, stacked by source and model");
    expect(m.label).toContain("most in the week Dec 14 to Dec 20");
    expect(m.categories.map((c) => [c.label, c.axis])).toEqual([
      ["Dec 14 to Dec 20", { text: "Dec 14" }],
      ["Dec 21 to Dec 22 (partial)", { text: "Dec 21", note: "partial" }],
    ]);
    expect(m.table.columns[0]).toBe("Week");
    expect(m.table.rows[1]![0]).toBe("2026-12-21 to 2026-12-22 (partial)");
    expect(m.basis).toBe("13 measured runs");
    const markup = renderToStaticMarkup(createElement(ui.ColumnChart, { label: m.label, series: m.series, categories: m.categories }));
    expect(markup).toContain(">partial</text>");
  });

  test("main sessions are counted beside the runs, named apart in the basis, the column, the table and the not-measured note", () => {
    const m: Column & Card = map.tokensChart(
      tokensRead([
        { ...day("2026-12-20"), runs: 158, notMeasured: 12, sessions: 16, sessionsNotMeasured: 21, models: [tokens("opus", 100, 50, 158)], mainModels: [mainTokens("planner", "opus", 20, 3, 16)] },
        { ...day("2026-12-21"), runs: 0, notMeasured: 0, sessions: 0, sessionsNotMeasured: 1, models: [] },
      ]),
      { preset: "30" },
    );
    expect(m.basis).toBe("158 measured runs and 16 measured main sessions");
    expect(m.note).toBe("12 runs and 22 main sessions not measured");
    expect(m.categories[0]!.basis).toBe("column on 158 measured runs and 16 measured main sessions");
    expect(m.categories[1]!.notMeasured).toBe(true);
    expect(m.series.map((s) => s.label)).toEqual(["Runs · opus", "Main session · planner · opus"]);
    expect(m.categories[0]!.values).toEqual({ "run:opus": 50, "main:planner:opus": 3 });
    expect(m.table.rows.slice(0, 2)).toEqual([
      ["2026-12-20", "Runs", "opus", 158, 0, 50, 100, 5000, 1, 5151, "no amount", "0 of 158 runs priced"],
      ["2026-12-20", "Main session · planner", "opus", 0, 16, 3, 20, 5000, 1, 5024, "no amount", "0 of 16 main sessions priced"],
    ]);
    expect(m.table.rows.at(-1)!.slice(0, 6)).toEqual(["2026-12-21", "not measured", "not measured", 0, 1, "not measured"]);
  });

  test("with main sessions alone, the basis names only them, and few of them are too few to compare", () => {
    const m: Card = map.tokensChart(tokensRead([{ ...day("2026-12-20"), runs: 0, notMeasured: 0, sessions: 1, models: [], mainModels: [mainTokens("planner", "opus", 1, 5)] }]), { preset: "30" });
    expect(m.basis).toBe("1 measured main session, too few to compare");
    expect(m.note).toBeUndefined();
  });

  test("a read that left main sessions out says why in words, on a card with rows and on an empty one", () => {
    const card = (read: InsightTokens) =>
      textOf(
        renderToStaticMarkup(
          createElement(InsightCard, { title: "Output tokens", subtitle: "", q: { refetch: () => undefined, error: null, data: read }, scope: { period: { preset: "30" }, filters: { role: [], model: [], effort: [] }, today: "2026-12-21" }, model: (data: InsightTokens) => map.tokensChart(data, { preset: "30" }), children: () => null }),
        ),
        " ",
      );
    const rows = [{ ...day("2026-12-20"), runs: 1, notMeasured: 0, models: [tokens("opus", 1, 5)] }];
    expect(card(tokensRead(rows, byDay, ["repo"]))).toContain("Main sessions are not counted for one repo");
    expect(card(tokensRead([], byDay, ["repo"]))).toContain("Main sessions are not counted for one repo");
    expect(card(tokensRead(rows, byDay, ["effort"]))).toContain("Main sessions are left out while the effort filter is set");
    expect(card(tokensRead(rows))).not.toContain("Main sessions");
  });

  test("past the seven series with the most output tokens the rest are one other series, the same seven on every card, and the table names them all", () => {
    const MODELS = Array.from({ length: 10 }, (_, i) => `model-${i}`);
    const many = tokensRead([{ ...day("2026-12-21"), runs: 5, notMeasured: 0, models: MODELS.map((model, i) => tokens(model, i, 100 - i, 1, i)) }]);
    const m: Column & Card = map.tokensChart(many, { preset: "7" });
    const top = MODELS.slice(0, 7);
    expect(m.series.map((x) => x.label)).toEqual([...top.map((model) => `Runs · ${model}`), "other"]);
    expect(m.categories[0]!.values).toEqual({ ...Object.fromEntries(top.map((model, i) => [`run:${model}`, 100 - i])), other: 93 + 92 + 91 });
    expect(m.legend!.at(-1)).toMatchObject({ series: { key: "other" }, value: "276" });
    expect(m.table.rows.map((r) => r[2])).toEqual(MODELS);
    const input: Column & Card = map.tokensChart(many, { preset: "7" }, "input");
    expect(input.series).toEqual(m.series);
    expect(input.categories[0]!.values.other).toBe(7 + 8 + 9);
  });

  test("a model keeps its pattern and tint when the period or a filter leaves other models out or turns the ranking", () => {
    const lookOf = (read: InsightTokens, key: string) => seriesLook(map.tokensChart(read, { preset: "7" }).series.find((s: { key: string }) => s.key === key));
    const of = (...models: ReturnType<typeof tokens>[]) => tokensRead([{ ...day("2026-12-21"), runs: 5, notMeasured: 0, models }]);
    const look = lookOf(of(tokens("opus", 1, 90), tokens("haiku", 1, 5)), "run:opus");
    expect(lookOf(of(tokens("opus", 1, 5)), "run:opus")).toEqual(look);
    expect(lookOf(of(tokens("haiku", 1, 900), tokens("opus", 1, 5)), "run:opus")).toEqual(look);
  });

  test("a range with no runs is empty with no note; measured runs that used none of a kind say 0, not no data", () => {
    const none: Card = map.tokensChart(tokensRead([{ ...day("2026-12-21"), runs: 0, notMeasured: 0, models: [] }]), { preset: "7" });
    expect(none).toMatchObject({ empty: true, emptyText: undefined, note: undefined });
    const zero: Card = map.tokensChart(tokensRead([{ ...day("2026-12-21"), runs: 1, notMeasured: 0, models: [tokens("opus", 0, 5)] }]), { preset: "7" }, "input");
    expect(zero).toMatchObject({ empty: true, emptyText: "0 input tokens in the last 7 days" });
  });
});

describe("throughput", () => {
  test("closed tasks over time as one plain series, 0 kept for a day with none, with how many it rests on", () => {
    const read: InsightThroughput = { ...byDay, buckets: [{ ...day("2026-12-20"), closed: 3 }, { ...day("2026-12-21"), closed: 0 }], notMeasured: 0 };
    const m: Column & Card = map.throughputChart(read, { preset: "7" });
    expect(m.series).toMatchObject([{ key: "closed", label: "closed tasks", slot: 0 }]);
    expect(m.categories.map((c) => c.values)).toEqual([{ closed: 3 }, { closed: 0 }]);
    expect(m.table.rows).toEqual([["2026-12-20", 3], ["2026-12-21", 0]]);
    expect(m.label).toBe("3 tasks closed in the last 7 days, most on Dec 20 with 3.");
    expect(m.basis).toBe("3 closed tasks, too few to compare");
    expect(map.throughputChart({ ...byDay, buckets: [{ ...day("2026-12-21"), closed: 0 }], notMeasured: 0 }, { preset: "7" }).empty).toBe(true);
  });
});

describe("tools", () => {
  test("the top tools, then other with how many tools it sums", () => {
    const read: InsightTools = { minSample: 10, runs: 12, tools: [{ tool: "Bash", calls: 7 }, { tool: "Read", calls: 3 }], other: { tools: 4, calls: 5 }, notMeasured: 3 };
    const m: Items & Card = map.toolsChart(read);
    expect(m.items.map((i) => [i.label, i.value])).toEqual([["Bash", 7], ["Read", 3], ["other (4 tools)", 5]]);
    expect(m.table.rows).toEqual([["Bash", 7], ["Read", 3], ["other (4 tools)", 5]]);
    expect(m.basis).toBe("12 runs with tool counts");
    expect(m.note).toBe("3 runs not measured");
    expect(m.label).toBe("Bash was called most, 7 of 15 calls.");
  });

  test("no other row when the top tools are every tool, and empty with no calls", () => {
    expect(map.toolsChart({ minSample: 10, runs: 1, tools: [{ tool: "Bash", calls: 1 }], other: { tools: 0, calls: 0 }, notMeasured: 0 }).items).toHaveLength(1);
    expect(map.toolsChart({ minSample: 10, runs: 1, tools: [], other: { tools: 0, calls: 0 }, notMeasured: 4 }).empty).toBe(true);
  });
});

const time: InsightTime = {
  minSample: 10,
  amount: unpriced(4),
  sessionsLeftOut: [],
  roles: [
    {
      role: "reviewer",
      runs: 1,
      sessions: 0,
      durationMs: durations({ count: 1, p50: 60_000, fence: 60_000, buckets: [{ from: 60_000, to: 60_000, count: 1 }] }),
      toolCalls: spread({ count: 1, p50: 2, max: 2 }),
      outputTokens: tokenSpread({ notMeasured: 1 }),
      cacheHitShare: tokenSpread({ notMeasured: 1 }),
      amount: amountSpread(1),
    },
    {
      role: "worker",
      runs: 3,
      sessions: 0,
      durationMs: durations({ count: 2, p50: 300_000, fence: 2_700_000, buckets: [{ from: 300_000, to: 600_000, count: 1 }, { from: 600_000, to: 900_000, count: 1 }], notMeasured: 1 }),
      toolCalls: spread({ count: 2, p50: 4, max: 10, notMeasured: 1 }),
      outputTokens: tokenSpread({ count: 2, p50: 50, max: 1_500_000, notMeasured: 1 }),
      amount: amountSpread(3),
      cacheHitShare: tokenSpread({ count: 2, p50: 0, max: 0.6, notMeasured: 1 }),
    },
  ],
  notMeasured: 3,
};

describe("time per role", () => {
  const enoughRuns = { ...time.roles[1]!, durationMs: durations({ ...time.roles[1]!.durationMs, count: 20, p90: 900_000 }) };

  test("a role's durations read as the median with the 90th percentile, and what they rest on; no mean, p95 or max", () => {
    const m = map.durationHistogram(enoughRuns, 10);
    expect(m.markers).toEqual([{ label: "median", value: 300_000 }, { label: "p90", value: 900_000 }]);
    expect(m.subtitle).toBe("How long each worker run took, the median and the 90th percentile marked");
    expect(m.basis).toBe("20 ended runs");
    expect(m.label).toBe("worker runs took 5 min at the median and 15 min at the 90th percentile, over 20 ended runs.");
  });

  test("with too few runs for a 90th percentile a role shows its median alone and says so", () => {
    const between = map.durationHistogram({ ...enoughRuns, durationMs: durations({ ...enoughRuns.durationMs, count: 19, p90: null }) }, 10);
    expect(between.markers).toEqual([{ label: "median", value: 300_000 }]);
    expect(between.basis).toBe("19 ended runs, too few to compare at the 90th percentile");
    expect(between.subtitle).toBe("How long each worker run took, the median marked");
    const m = map.durationHistogram(time.roles[1]!, 10);
    expect(m.markers).toEqual([{ label: "median", value: 300_000 }]);
    expect(m.buckets).toBe(time.roles[1]!.durationMs.buckets);
    expect(m.table.rows).toEqual([["5 min", "10 min", 1], ["10 min", "15 min", 1]]);
    expect(m.note).toBe("1 run not measured");
    expect(m.basis).toBe("2 ended runs, too few to compare");
    expect(m.apart).toBeNull();
    expect(m.label).toBe("worker runs took 5 min at the median, over 2 ended runs, too few to compare.");
  });

  const outlier = (runId: string, taskId: string | null, hours: number) => ({ runId, taskId, taskTitle: taskId === null ? null : `Task ${taskId}`, startedAt: "2026-12-14T12:00:00.000Z", durationMs: hours * 3_600_000 });

  test("runs above the far fence are listed apart, each linking to its task, or to its run when it has none, and counted past the list", () => {
    const m = map.durationHistogram({ ...time.roles[1]!, durationMs: durations({ ...time.roles[1]!.durationMs, count: 12, outliers: [outlier("RUN1", "TASK1", 168), outlier("RUN2", null, 5)], outlierCount: 3 }) }, 10);
    expect(m.apart).toMatchObject({ fence: "45 min", countedIn: "the median", count: 3, more: 1 });
    expect(m.table.rows.at(-1)).toEqual(["above 45 min", "listed apart", 3]);
    expect(m.label).toContain("over 12 ended runs, too few to compare at the 90th percentile; 3 runs above 45 min listed apart.");
    const markup = renderToStaticMarkup(createElement(OutlierRuns, { role: "worker", apart: m.apart }));
    expect(markup).toContain('href="#/tasks/TASK1"');
    expect(markup).toContain('href="#/runs?q=RUN2"');
    const text = textOf(markup, " ");
    expect(text.indexOf("168 h")).toBeLessThan(text.indexOf("5 h"));
    expect(text).toContain("Task TASK1");
    expect(text).toContain("worker run");
    expect(text).toContain("and 1 shorter one");
  });

  test("a role with no duration is empty, never a zero", () => {
    const m = map.durationHistogram({ ...time.roles[0]!, durationMs: durations({ notMeasured: 2 }) }, 10);
    expect(m.empty).toBe(true);
    expect(m.note).toBe("2 runs not measured");
  });

  test("each measure is one bar per role that has it, saying what it rests on: its median, with the p95 only from enough runs, the roles without it counted as not measured", () => {
    const calls: Items & Card = map.roleMeasureBars(time, "toolCalls", format.exactCount);
    expect(calls.items).toEqual([
      { key: "reviewer", label: "reviewer", value: 2, basis: "on 1 run with tool counts, too few to compare" },
      { key: "worker", label: "worker", value: 4, basis: "on 2 runs with tool counts, too few to compare" },
    ]);
    expect(calls.note).toBe("1 run not measured");
    expect(calls.label).toBe("Tool calls by role. Too few to compare: worker 2 runs, reviewer 1 run.");
    const output: Items & Card = map.roleMeasureBars(time, "outputTokens", format.shortCount);
    expect(output.items.map((i) => i.key)).toEqual(["worker"]);
    expect(output.note).toBe("2 runs not measured");
    expect(output.table.rows).toEqual([["worker", 2, 0, "50", "too few to compare", "1.5M", "no amount", "0 of 3 runs priced"]]);
  });

  test("roles on too few ended runs share one card, whose table holds their histograms", () => {
    const m = map.fewDurations(time.roles, 10);
    expect(m.tooFew.rows.map(({ name, restsOn }: { name: string; restsOn: string }) => [name, restsOn])).toEqual([["reviewer", "1 ended run"], ["worker", "2 ended runs"]]);
    expect(m.table).toEqual({ columns: ["Role", "From", "To", "Runs"], rows: [["reviewer", "1 min", "1 min", 1], ["worker", "5 min", "10 min", 1], ["worker", "10 min", "15 min", 1]] });
    expect(m.note).toBe("1 run not measured");
  });

  test("a role leads only among those with enough runs, the others named as too few to compare", () => {
    const enough = { ...time, roles: [time.roles[0]!, { ...time.roles[1]!, toolCalls: spread({ count: 20, p50: 1, p95: 3, max: 4 }) }] };
    const m: Items & Card = map.roleMeasureBars(enough, "toolCalls", format.exactCount);
    expect(m.label).toBe("Tool calls by role. worker runs have the highest median tool calls, 1, with a p95 of 3. Too few to compare: reviewer 1 run.");
    expect(m.items.find((i) => i.key === "worker")).toMatchObject({ value: 1, marker: { label: "p95", value: 3 }, basis: "on 20 runs with tool counts" });
    expect(m.items).toHaveLength(1);
    expect(m).toMatchObject({ tooFew: { things: "runs", rows: [{ name: "reviewer", restsOn: "1 run" }] } });
    expect(m.table.rows.map(([role]) => role)).toEqual(["reviewer", "worker"]);
  });

  test("the planner's sessions are a bar of their own on the token measures, named as sessions, and on no measure of runs", () => {
    const planner = { role: "planner", runs: 0, sessions: 12, durationMs: durations({}), amount: amountSpread(0, 12), toolCalls: spread({}), outputTokens: tokenSpread({ count: 10, p50: 5, max: 9, notMeasured: 2, sessions: 10, sessionsNotMeasured: 2 }), cacheHitShare: tokenSpread({ notMeasured: 12, sessionsNotMeasured: 12 }) };
    const read: InsightTime = { ...time, roles: [planner, ...time.roles] };
    const output: Items & Card & { leftOut?: string } = map.roleMeasureBars(read, "outputTokens", format.shortCount);
    expect(output.items.find((i) => i.key === "planner")).toEqual({ key: "planner", label: "planner", value: 5, basis: "on 10 measured main sessions, too few to compare at the 95th percentile", tip: "no amount, 0 of 12 main sessions priced" });
    expect(output.label).toBe("Output tokens by role. planner sessions have the highest median output tokens, 5. Too few to compare: worker 2 runs.");
    expect(output.basis).toBe("2 measured runs and 10 measured main sessions");
    expect(output.note).toBe("2 runs and 2 main sessions not measured");
    expect(output.table.rows).toContainEqual(["planner", 0, 10, "5", "too few to compare", "9", "no amount", "0 of 12 main sessions priced"]);
    const calls: Items & Card & { leftOut?: string } = map.roleMeasureBars({ ...read, sessionsLeftOut: ["repo"] }, "toolCalls", format.exactCount);
    expect(calls.items.map((i) => i.key)).toEqual(["reviewer", "worker"]);
    expect(calls.note).toBe("1 run not measured");
    expect(calls.leftOut).toBeUndefined();
    expect(map.roleMeasureBars({ ...read, sessionsLeftOut: ["repo"] }, "outputTokens", format.shortCount).leftOut).toContain("not counted for one repo");
  });

  test("no roles leaves the duration card empty", () => {
    expect(map.noRoleDurations({ minSample: 10, amount: unpriced(), sessionsLeftOut: [], roles: [], notMeasured: 0 })).toMatchObject({ empty: true, note: undefined });
  });
});

const quality: InsightQuality = {
  minSample: 10,
  firstPassRate: 1 / 3,
  reviewed: 3,
  passedFirst: 1,
  checkPassRate: 0.5,
  checkRuns: 2,
  checksPassed: 1,
  verdicts: { pass: 2, fail: 4 },
  attempts: [
    { kind: "pull_request", id: "p1", name: "Charts", url: "https://github.com/o/r/pull/7", attempts: 3, passed: true },
    { kind: "task", id: "t1", name: "Passes first", url: null, attempts: 1, passed: true },
    { kind: "task", id: "t2", name: "Fails once", url: null, attempts: 1, passed: false },
  ],
  notMeasured: 1,
  notInPullRequest: 2,
  firstChecks: { tasks: 12, passed: 9, failedWork: 1, failedSetup: 2, notMeasured: 1 },
  failingChecks: {
    commands: {
      rows: [
        { command: "bun test", runs: 3, failed: 2, failRate: 2 / 3 },
        { command: "tsc", runs: 40, failed: 1, failRate: 0.025 },
        { command: "lint", runs: 40, failed: 0, failRate: 0 },
      ],
      more: 2,
    },
    runs: 90,
    failed: 3,
    notRun: 4,
  },
  expensiveTasks: { amount: unpriced(3), byAmount: { rows: [], more: 0 }, tasks: { rows: [{ id: "t1", title: "Dear", outputTokens: 12_345, runs: 3, notMeasured: 1, amount: unpriced(3) }], more: 1 }, measuredTasks: 2, notMeasured: 1, withoutTask: 2 },
  stoppedRuns: {
    runs: { rows: [{ runId: "r1", taskId: null, taskTitle: null, role: "reviewer", model: null, requestedModel: null, ranAnotherModel: false, startedAt: "2026-12-21T12:00:00.000Z", durationMs: null, stopCause: null }], more: 4 },
    stopped: 5,
    ended: 20,
    notMeasured: 0,
  },
  gateRefusals: {
    refusals: {
      rows: [
        { id: "g2", gate: "before-push", reason: "no review", by: "human", by_host: null, by_session: null, by_ran_on: null, task: { id: "t1", title: "Dear" }, at: "2026-12-21T12:00:00.000Z" },
        { id: "g1", gate: "PreToolUse", reason: "outside the worktree", by: null, by_host: null, by_session: null, by_ran_on: null, task: null, at: "2026-12-20T12:00:00.000Z" },
      ],
      more: 3,
    },
    refused: 2,
    decisions: 30,
    notMeasured: 0,
    withoutRepo: 1,
  },
  intervals: { firstChecks: { low: 0.47, high: 0.91 }, firstPass: { low: 0.06, high: 0.79 }, checkPass: { low: 0.09, high: 0.91 }, reviewsPassed: { low: 0.1, high: 0.7 } },
  rework: {
    tasks: { passedFirst: { count: 9, total: 12, interval: { low: 0.47, high: 0.91 } }, reopened: { count: 3, total: 13, interval: { low: 0.08, high: 0.5 } } },
    pullRequests: { passedFirst: { count: 1, total: 4, interval: { low: 0.05, high: 0.7 } }, reopened: { count: 0, total: 4, interval: { low: 0, high: 0.49 } } },
    notInPullRequest: 2,
    causes: [{ cause: "reopened", count: 3 }, { cause: "pull_request_fix", count: 1 }],
    tasksReopened: 3,
  },
  remoteFailures: {
    pullRequestReviews: { failed: { count: 10, total: 55, interval: { low: 0.1, high: 0.3 } }, pullRequests: 14, pullRequestsFailed: 5, failedAfter: { count: 4, total: 55, interval: { low: 0.03, high: 0.17 } }, pullRequestsFailedAfter: 3, notInPullRequest: 4 },
    passedReview: { count: 7, total: 12, interval: { low: 0.32, high: 0.81 } },
    escapes: [
      { id: "pull1", url: "https://github.com/o/r/pull/12", name: "feat/charts", verdict: "pass", reviewedAt: "2026-12-20T12:00:00.000Z", checks: [{ id: "c1", name: "lint", url: "https://github.com/o/r/runs/1" }, { id: "c2", name: "test", url: null }] },
      { id: "pull2", url: "https://github.com/o/r/pull/13", name: "https://github.com/o/r/pull/13", verdict: "pass", reviewedAt: "2026-12-19T12:00:00.000Z", checks: [{ id: "c3", name: "build", url: null }] },
    ],
    endings: [{ ending: "fixed", failed: 9, passedReview: 6 }, { ending: "closed", failed: 1, passedReview: 1 }, { ending: "open", failed: 1, passedReview: 0 }, { ending: null, failed: 1, passedReview: 0 }],
    tasks: { failedAfter: { count: 3, total: 12, interval: { low: 0.09, high: 0.53 } }, reviewedAlone: 1, reviewedTogether: 11, withoutReview: 40 },
  },
  taskRuns: {
    amount: unpriced(8),
    tasks: [
      { id: "t1", title: "Dear", runs: 7, outputTokens: 90_000, outcome: "reworked", amount: unpriced(7) },
      { id: "t2", title: "Easy", runs: 1, outputTokens: 2000, outcome: "passed_first", amount: unpriced(1) },
    ],
    notMeasured: 1,
  },
  rerunTasks: { tasks: { rows: [{ id: "t1", title: "Dear", runs: 6 }, { id: "t3", title: "Again", runs: 2 }], more: 1 }, rerun: 3, withRuns: 12 },
  reviewFailures: { reviews: 9, failed: 4, findings: 7, areas: [{ area: "area/engine", findings: 6, reviews: 2 }, { area: "area/dashboard", findings: 4, reviews: 1 }, { area: null, findings: 1, reviews: 1 }], severalAreas: 1, withoutBlocking: 1, notInPullRequest: 3 },
};

describe("rework", () => {
  test("tasks and pull requests apart, each rate with its count and interval, and one with nothing to rate named as not measured", () => {
    const m = rework.reworkRates(quality);
    expect(m.strips.map((strip: { title: string; items: { label: string }[] }) => [strip.title, strip.items.map((item) => item.label)])).toEqual([
      ["Tasks", ["passed first time", "reopened"]],
      ["Pull requests", ["passed first time (too few to compare)", "reopened (too few to compare)"]],
    ]);
    expect(m.strips[0].items[0]).toMatchObject({ value: 0.75, interval: { low: 0.47, high: 0.91 }, basis: "9 of 12 tasks · 95% interval 47% to 91%" });
    const unrated = rework.reworkRates({ ...quality, rework: { ...quality.rework, tasks: { ...quality.rework.tasks, passedFirst: { count: 0, total: 0, interval: null } } } });
    expect(unrated.table.rows).toContainEqual(["Tasks", "passed first time", 0, 0, "not measured", "not measured"]);
    expect(unrated.remarks).toContain("Tasks, passed first time: not measured in this period.");
    expect(m.basis).toBe("13 tasks; 4 pull requests, too few to compare");
    expect(m.strips[1].items[1]).toMatchObject({ value: 0 });
  });

  test("a reopen rate in a period with no reopening is not measured and draws no 0%", () => {
    const m = rework.reworkRates({ ...quality, rework: { ...quality.rework, pullRequests: { ...quality.rework.pullRequests, reopened: { count: null, total: 4, interval: null } } } });
    expect(m.strips[1].items.map((item: { label: string }) => item.label)).toEqual(["passed first time (too few to compare)"]);
    expect(m.strips[1].label).not.toContain("reopened");
    expect(m.table.rows).toContainEqual(["Pull requests", "reopened", "not measured", 4, "not measured", "not measured"]);
    expect(m.remarks).toContain("Pull requests, reopened: not measured in this period.");
  });

  test("the causes of reopening in words, and none where tasks were checked and none went back", () => {
    const m = rework.reopenCauses(quality);
    expect(m.items.map((item: { label: string; value: number }) => [item.label, item.value])).toEqual([["reopened for more work", 3], ["fix for its open pull request", 1]]);
    const causes = ["failed_check", "review_comment", "human_feedback"].map((cause) => ({ cause, count: 1 }));
    expect(rework.reopenCauses({ ...quality, rework: { ...quality.rework, causes } }).items.map((item: { label: string }) => item.label)).toEqual(["fix for a failed remote check", "fix for a pull request comment", "change you asked for"]);
    expect(rework.reopenCauses({ ...quality, rework: { ...quality.rework, causes: [], tasksReopened: 0 } })).toMatchObject({ empty: true, emptyText: "No task was reopened in this period" });
    const unmeasured = { ...quality.rework.tasks, reopened: { count: null, total: 13, interval: null } };
    expect(rework.reopenCauses({ ...quality, rework: { ...quality.rework, tasks: unmeasured, causes: [], tasksReopened: 0 } })).toMatchObject({ empty: true, emptyText: "Reopenings were not measured in this period", label: "Reopenings were not measured in this period" });
  });

  test("each task is a point that opens it, its outcome in words", () => {
    const m = rework.taskRuns(quality);
    expect(m.points[0]).toMatchObject({ x: 7, y: 90_000, group: "reworked", href: "#/tasks/t1", words: "7 runs, 90,000 output tokens, failed its first check or was reopened, no amount, 0 of 7 runs priced" });
    expect(m).toMatchObject({ note: "1 task not measured", basis: "2 tasks, too few to compare" });
  });

  test("a task's title loses its full stop on its point, where a colon follows it, and keeps it in the table", () => {
    const [task] = quality.taskRuns.tasks;
    const m = rework.taskRuns({ ...quality, taskRuns: { ...quality.taskRuns, tasks: [{ ...task, title: "Runs end on time." }] } });
    expect(m.points[0].label).toBe("Runs end on time");
    expect(m.table.rows[0][0]).toBe("Runs end on time.");
  });

  test("the tasks with the most worker runs in the read's order, each opening its task, with how many tasks it rests on", () => {
    const m = rework.rerunTasks(quality);
    expect(m.items).toEqual([{ key: "t1", label: "Dear", value: 6, href: "#/tasks/t1" }, { key: "t3", label: "Again", value: 2, href: "#/tasks/t3" }]);
    expect(m).toMatchObject({ empty: false, more: "and 1 more task", basis: "3 tasks with more than one run, of 12 tasks with a worker run", label: "3 of 12 tasks took more than one worker run. Dear took the most, 6." });
    expect(m.table).toEqual({ columns: ["Task", "Worker runs"], rows: [["Dear", 6], ["Again", 2]], rowLinks: [{ href: "#/tasks/t1", name: "Opens the task" }, { href: "#/tasks/t3", name: "Opens the task" }] });
    const none = { tasks: { rows: [], more: 0 }, rerun: 0, withRuns: 4 };
    expect(rework.rerunTasks({ ...quality, rerunTasks: none })).toMatchObject({ empty: true, emptyText: "No task took more than one worker run", basis: "4 tasks with a worker run, too few to compare" });
    expect(rework.rerunTasks({ ...quality, rerunTasks: { ...none, withRuns: 0 } })).toMatchObject({ empty: true, emptyText: undefined });
  });

  test("why reviews fail: blocking findings by area, on how many failed reviews, and what the grouping is", () => {
    const m = rework.reviewFailures(quality);
    expect(m.items.map((item: { label: string; value: number; basis: string }) => [item.label, item.value, item.basis])).toEqual([
      ["area/engine", 6, "on 2 failed reviews, too few to compare"],
      ["area/dashboard", 4, "on 1 failed review, too few to compare"],
      ["no area label", 1, "on 1 failed review, too few to compare"],
    ]);
    expect(m).toMatchObject({ empty: false, basis: "4 failed reviews, too few to compare, of 9 pull request reviews", note: "1 failed review with no blocking finding; 3 reviews of work not in a pull request yet, left out", label: "7 blocking findings in 4 failed reviews, too few to compare." });
    expect(m.remarks).toEqual([
      "The record stores no category for a finding, so findings are grouped by the area labels of the issues of the pull request's tasks.",
      "1 failed review of a pull request in several areas counts under each, so the bars add up to more than 7 findings.",
    ]);
    expect(m.table.rows).toEqual([["area/engine", 6, 2], ["area/dashboard", 4, 1], ["no area label", 1, 1]]);
    expect(rework.reviewFailures({ ...quality, reviewFailures: { ...quality.reviewFailures, reviews: 30, failed: 12 } }).label).toBe("7 blocking findings in 12 failed reviews; most on pull requests with area/engine, 6.");
    const none = { reviews: 5, failed: 0, findings: 0, areas: [], severalAreas: 0, withoutBlocking: 0, notInPullRequest: 0 };
    expect(rework.reviewFailures({ ...quality, reviewFailures: none })).toMatchObject({ empty: true, emptyText: "No pull request review failed" });
    expect(rework.reviewFailures({ ...quality, reviewFailures: { ...none, failed: 1, withoutBlocking: 1 } }).emptyText).toBe("No failed review names a blocking finding");
    expect(rework.reviewFailures({ ...quality, reviewFailures: { ...none, reviews: 0 } }).emptyText).toBeUndefined();
  });
});

describe("failed remote checks", () => {
  const NONE = { count: 0, total: 0, interval: null };
  const NO_REVIEWS = { failed: NONE, pullRequests: 0, pullRequestsFailed: 0, failedAfter: NONE, pullRequestsFailedAfter: 0, notInPullRequest: 0 };
  const NO_TASKS = { failedAfter: NONE, reviewedAlone: 0, reviewedTogether: 0, withoutReview: 0 };
  const ended = (m: Segments) => m.segments.map(({ series, value }) => [series.word, value]);

  test("how many failed, the share our review had passed with its denominator in words, and how each ended with the shared word, icon and tone", () => {
    const m = remoteFailures(quality);
    expect(m.passedReview).toEqual({ share: "58%", words: "of failed remote checks had passed our review: 7 of 12." });
    expect(m).toMatchObject({ empty: false, basis: "12 failed remote checks", label: "10 of 55 passed pull request reviews, on 5 of 14 pull requests, had a failed remote check on the reviewed commit; 12 failed remote checks, 7 of them passed by our review first; 3 of 12 reviewed tasks then failed one" });
    expect(ended(m.endings.all)).toEqual([["fixed", 9], ["still failing", 1], ["closed while failing", 1], ["not known yet", 1]]);
    expect(m.endings.all.segments.map(({ series }: Segments["segments"][number]) => STATUS[series.key])).toEqual(m.endings.all.segments.map(({ series }: Segments["segments"][number]) => expect.objectContaining({ icon: series.icon, tone: series.tone, word: series.word })));
    expect(m.table).toEqual({
      columns: ["Figure", "Count", "Of", "Percent", "95% interval"],
      rows: [
        ["Passed pull request reviews with a failed remote check", 10, 55, "18%", "10% to 30%"],
        ["Pull requests with such a review", 5, 14, "36%", "none"],
        ["Passed pull request reviews that a remote check then failed", 4, 55, "7%", "3% to 17%"],
        ["Pull requests with such a review", 3, 14, "21%", "none"],
        ["Tasks that passed our review, then failed a remote check", 3, 12, "25%", "9% to 53%"],
        ["Failed remote checks that our review had passed", 7, 12, "58%", "32% to 81%"],
        ["Failed remote checks that our review had passed: fixed", 6, 9, "67%", "none"],
        ["Failed remote checks that our review had passed: still failing", 0, 1, "0%", "none"],
        ["Failed remote checks that our review had passed: closed while failing", 1, 1, "100%", "none"],
        ["Failed remote checks that our review had passed: not known yet", 0, 1, "0%", "none"],
      ],
    });
  });

  test("a check that no longer runs is drawn and listed apart from one closed while failing, and changes no other ending's look", () => {
    const withGone = remoteFailures({ ...quality, remoteFailures: { ...quality.remoteFailures, endings: [...quality.remoteFailures.endings, { ending: "gone", failed: 2, passedReview: 1 }] } });
    expect(ended(withGone.endings.all)).toEqual([["fixed", 9], ["still failing", 1], ["closed while failing", 1], ["not known yet", 1], ["no longer runs", 2]]);
    expect(withGone.table.rows.at(-1)).toEqual(["Failed remote checks that our review had passed: no longer runs", 1, 2, "50%", "none"]);
    expect(withGone.endings.all.segments.slice(0, -1)).toEqual(remoteFailures(quality).endings.all.segments);
  });

  test("the card's control shows all failures or only those our review had passed, an ending keeping its look", () => {
    const m = remoteFailures(quality);
    expect(ended(m.endings.passed_review)).toEqual([["fixed", 6], ["closed while failing", 1]]);
    const looksOf = (choice: string) => Object.fromEntries(m.endings[choice].segments.map(({ series }: Segments["segments"][number]) => [series.key, seriesLook(series as never).pattern]));
    expect(looksOf("all")).toMatchObject(looksOf("passed_review"));
    const shown = (initial?: string, model = m) => renderToStaticMarkup(createElement(RemoteFailureFigures, { model, initial }));
    expect(shown()).toContain('aria-checked="true" tabindex="0" class="min-h-7');
    expect(textOf(shown())).toContain("12 failed remote checks");
    expect(textOf(shown("passed_review"))).toContain("7 failed remote checks our review had passed");
    expect(textOf(shown())).toContain("10 of 55 passed pull request reviews had a failed remote check on the commit they reviewed");
    expect(textOf(shown("passed_review"))).toContain("4 of 55 passed pull request reviews had a remote check fail after they passed the commit");
    const none = remoteFailures({ ...quality, remoteFailures: { pullRequestReviews: NO_REVIEWS, passedReview: { count: 0, total: 1, interval: null }, escapes: [], endings: [{ ending: "open", failed: 1, passedReview: 0 }], tasks: NO_TASKS } });
    expect(textOf(shown("passed_review", none))).toContain("No failed remote check had passed our review");
    expect(shown("passed_review", none)).not.toContain("data-segment");
  });

  test("the headline is the passed pull request reviews with a failed check, with their interval, said to be too few on few", () => {
    const tile = textOf(renderToStaticMarkup(createElement(ui.RateTile, remoteFailures(quality).pullRequestReviews.all)));
    for (const words of ["Passed pull request reviews with a failed remote check", "18%", "10 of 55 passed pull request reviews had a failed remote check on the commit they reviewed", "95% interval 10% to 30%"]) expect(tile).toContain(words);
    expect(tile).not.toContain("too few");
    const withReviews = (pullRequestReviews: object) => remoteFailures({ ...quality, remoteFailures: { ...quality.remoteFailures, pullRequestReviews } });
    expect(withReviews({ ...NO_REVIEWS, failed: { count: 1, total: 9, interval: { low: 0.02, high: 0.44 } } }).pullRequestReviews.all.few).toBe("too few to compare");
    expect(withReviews({ ...NO_REVIEWS, failed: { count: 1, total: 10, interval: { low: 0.02, high: 0.4 } } }).pullRequestReviews.all.few).toBeUndefined();
    const none = withReviews(NO_REVIEWS);
    expect(none.table.rows[0]).toEqual(["Passed pull request reviews with a failed remote check", 0, 0, "not measured", "not measured"]);
    expect(textOf(renderToStaticMarkup(createElement(ui.RateTile, none.pullRequestReviews.all)))).toContain("not measured: no passed pull request reviews yet");
  });

  test("the card has one headline, then the other two rates as a sentence each with no interval, how the failures ended, and the list last", () => {
    const html = renderToStaticMarkup(createElement(RemoteFailureFigures, { model: remoteFailures(quality) }));
    expect(html.match(/data-rate-tile/g)).toHaveLength(1);
    const places = ["data-rate-tile", "data-other-rates", "data-remote-failures", "data-escapes="].map((part) => html.indexOf(part));
    expect(places).toEqual([...places].sort((a, b) => a - b));
    const sentences = html.slice(places[1], places[2]);
    expect(sentences.match(/<p>/g)).toHaveLength(2);
    for (const words of ["25% of tasks that passed our review then had a failed remote check or were reopened for one: 3 of 12.", "58% of failed remote checks had passed our review: 7 of 12."]) expect(textOf(sentences)).toContain(words);
    expect(sentences).not.toContain("interval");
  });

  test("each pull request our review had passed names a check once, with how often it failed and a link to the newest, and the heading says our review had passed", () => {
    const check = (id: number, name: string, url: string | null = `https://github.com/o/r/runs/${id}`) => ({ id: `c${id}`, name, url });
    const [first, second] = quality.remoteFailures.escapes;
    const escapes = [{ ...first!, checks: [check(9, "test"), check(8, "lint", null), check(7, "test"), check(6, "test")] }, second!];
    const m = remoteFailures({ ...quality, remoteFailures: { ...quality.remoteFailures, escapes } });
    expect(m.escapes.pullRequests[0].checks).toEqual([{ name: "test", times: 3, url: "https://github.com/o/r/runs/9" }, { name: "lint", times: 1, url: null }]);
    const html = renderToStaticMarkup(createElement(EscapesToCi, { escapes: m.escapes }));
    for (const words of ["Escapes to CI: 2 pull requests our local review had passed", "feat/charts #12", "Reviewed 20 Dec 2026. Failed: test, 3 times; lint", "https://github.com/o/r/pull/13", "Failed: build"]) expect(textOf(html)).toContain(words);
    expect(html.match(/github\.com\/o\/r\/runs\/\d/g)).toEqual(["github.com/o/r/runs/9"]);
    expect(textOf(html)).not.toContain("Local review:");
    for (const id of ["pull1", "pull2"]) expect(html).toContain(`href="#/pulls/${id}"`);
  });

  test("a long list shows its first pull requests in a box that asks for the next ones by itself, with no button, and a short one all of them", () => {
    const listOf = (count: number) => {
      const escapes = Array.from({ length: count }, (_, i) => ({ ...quality.remoteFailures.escapes[0]!, id: `p${i}` }));
      return renderToStaticMarkup(createElement(EscapesToCi, { escapes: remoteFailures({ ...quality, remoteFailures: { ...quality.remoteFailures, escapes } }).escapes }));
    };
    const long = listOf(32);
    expect(long.match(/data-escape="/g)).toHaveLength(16);
    expect(long).toContain("data-load-more");
    expect(long).not.toContain("<button");
    expect(listOf(16).match(/data-escape="/g)).toHaveLength(16);
    expect(listOf(16)).not.toContain("data-load-more");
    expect(listOf(0)).not.toContain("data-escapes-box");
  });

  test("one help button holds how the figures are counted, how many tasks were reviewed and what is left out", () => {
    const m = remoteFailures(quality);
    expect(m.note).toBeUndefined();
    const help = renderToStaticMarkup(createElement(CountingHelp, { counting: m.counting }));
    expect(help.match(/<button/g)).toHaveLength(1);
    expect(help).toContain('aria-label="About How this is counted"');
    for (const words of ["gives no failure rate", "Of 12 counted tasks, 1 passed a review of its own and 11 passed in a review of the whole change they are part of.", "40 finished tasks left out: no passing review covers them.", "4 reviews of work not in a pull request yet, left out."]) expect(textOf(help)).toContain(words);
    const withTasks = (tasks: object) => remoteFailures({ ...quality, remoteFailures: { ...quality.remoteFailures, tasks } });
    expect(withTasks({ ...quality.remoteFailures.tasks, withoutReview: 1 }).counting).toContain("1 finished task left out: no passing review covers it.");
    const few = withTasks({ failedAfter: { count: 0, total: 2, interval: { low: 0, high: 0.66 } }, reviewedAlone: 2, reviewedTogether: 0, withoutReview: 0 });
    expect(few.tasks).toEqual({ share: "0%", words: "of tasks that passed our review then had a failed remote check or were reopened for one: 0 of 2, too few to compare." });
    expect(few.counting.join(" ")).not.toContain("finished task");
  });

  test("no reviewed task reads as not measured, never 0%", () => {
    const m = remoteFailures({ ...quality, remoteFailures: { ...quality.remoteFailures, tasks: { ...NO_TASKS, withoutReview: 5 } } });
    expect(m.tasks).toEqual({ words: "Tasks that passed our review: not measured, as there are none yet." });
    expect(m.counting.join(" ")).not.toContain("counted task");
  });

  test("a rate with no remote check result recorded reads as not measured, and a measured zero as 0%", () => {
    const shown = (count: number | null) => {
      const rate = { count, total: 20, interval: count === null ? null : { low: 0, high: 0.16 } };
      const m = remoteFailures({ ...quality, remoteFailures: { pullRequestReviews: { failed: rate, pullRequests: 4, pullRequestsFailed: 0, failedAfter: rate, pullRequestsFailedAfter: 0, notInPullRequest: 0 }, passedReview: NONE, escapes: [], endings: [], tasks: { ...NO_TASKS, failedAfter: rate, reviewedAlone: 20 } } });
      return { m, text: textOf(renderToStaticMarkup(createElement(RemoteFailureRates, { model: m, choice: "all" }))) };
    };
    const unmeasured = shown(null);
    expect(unmeasured.text).toContain("not measured: no remote check result is recorded");
    expect(unmeasured.text).toContain("Tasks that passed our review: not measured, no remote check result is recorded.");
    expect(unmeasured.text).not.toMatch(/%|0 of/);
    expect(unmeasured.m.label).not.toContain("0 of 20");
    expect(unmeasured.m.table.rows.slice(0, 5).map((row: unknown[]) => [row[1], row[3]])).toEqual(Array(5).fill(["not measured", "not measured"]));
    const NOT_MEASURED_TITLE = "Remote checks were not measured in this period";
    expect(unmeasured.m.endings).toMatchObject({ all: { title: NOT_MEASURED_TITLE }, passed_review: { title: NOT_MEASURED_TITLE } });
    const zero = shown(0);
    expect(zero.m.endings.all.title).toBe("No remote check failed");
    expect(zero.text).toContain("0%");
    expect(zero.text).toContain("0 of 20 passed pull request reviews");
    expect(zero.text).toContain("0% of tasks that passed our review");
  });

  test("reviewed tasks with no failed check still show the card, and left-out tasks alone are named on the empty one", () => {
    const passedOnly = remoteFailures({ ...quality, remoteFailures: { pullRequestReviews: NO_REVIEWS, passedReview: NONE, escapes: [], endings: [], tasks: { failedAfter: { count: 0, total: 11, interval: { low: 0, high: 0.26 } }, reviewedAlone: 0, reviewedTogether: 11, withoutReview: 0 } } });
    expect(passedOnly).toMatchObject({ empty: false, endings: { all: { title: "No remote check failed", segments: [] } } });
    expect(remoteFailures({ ...quality, remoteFailures: { pullRequestReviews: NO_REVIEWS, passedReview: NONE, escapes: [], endings: [], tasks: { ...NO_TASKS, withoutReview: 5 } } })).toMatchObject({ empty: true, note: expect.stringContaining("5 finished tasks left out") });
  });

  test("a period with none recorded says there is no data, never zero", () => {
    const m = remoteFailures({ ...quality, remoteFailures: { pullRequestReviews: NO_REVIEWS, passedReview: NONE, escapes: [], endings: [], tasks: NO_TASKS } });
    expect(m.empty).toBe(true);
    const card = createElement(InsightCard, { title: "Failed remote checks", subtitle: "", q: { data: quality, error: null, refetch: () => {} }, scope: { period: { preset: "7" }, filters: filters.NO_FILTERS, today: "2026-12-21" }, model: () => m, children: () => null });
    expect(renderToStaticMarkup(card)).toContain('data-card-state="empty"');
    expect(textOf(renderToStaticMarkup(card))).not.toMatch(/\b0\b/);
  });
});

describe("prompts", () => {
  const none = { value: null, basis: 0, interval: null, change: null };
  const version = (name: string | null, of: Record<string, unknown> = {}) => ({ version: name, ordered: name !== null, runs: 20, hosts: ["claude-code"], models: ["opus"], firstPassRate: none, outputTokens: none, amount: { ...none, tally: unpriced(20) }, durationMs: none, reviews: none, ...of });
  const rate = (value: number, basis: number, change: unknown) => ({ value, basis, interval: { low: value - 0.1, high: value + 0.1 }, change });
  const read = {
    minSample: 10,
    amount: unpriced(60),
    runs: 60,
    historyFrom: "2026-12-08",
    hosts: 2,
    models: 1,
    roles: [
      { role: "reviewer", runs: 20, versions: [version("1.0.0-dev.8.gh1")] },
      {
        role: "worker",
        runs: 40,
        versions: [version("1.0.0-dev.8.gh1", { firstPassRate: rate(0.5, 15, null) }), version("1.0.0-dev.9.gh2", { firstPassRate: rate(0.8, 14, { kind: "change", amount: 30, scale: "points", direction: "up", word: "better" }) }), version(null, { firstPassRate: rate(0.4, 3, null) })],
      },
    ],
  };

  test("a role's versions as points with their runs and tasks counted, few ones marked, and the newest against the one before in words", () => {
    const m = prompts.promptPanels(read, "firstPassRate");
    expect(m.sections).toHaveLength(1);
    const { points, verdict } = m.sections[0];
    expect(points.map((p: { short: string; counts: number[]; few: boolean }) => [p.short, p.counts, p.few])).toEqual([["8", [20, 15], false], ["9", [20, 14], false], [undefined, [20, 3], true]]);
    expect(verdict).toBe("1.0.0-dev.9.gh2 against 1.0.0-dev.8.gh1: up 30 pp, better.");
    expect(points[1].words).toBe("1.0.0-dev.9.gh2: first-time pass rate 80%, 95% interval 70% to 90%, on 14 tasks, of 20 runs; against the version before: up 30 pp, better");
    expect(points[2]).toMatchObject({ key: "no version", label: "no version" });
    expect(m.remarks).toEqual(["reviewer: not measured, as no run of this role began a task that was checked."]);
    expect(m.table.rows).toHaveLength(4);
  });

  test("a change on too few rows says so, and one whose intervals overlap reads no clear difference", () => {
    const of = (change: unknown) => prompts.versionChange({ ...none, change });
    expect(of({ kind: "too_few", before: 3, after: 20 })).toBe("too few to compare");
    expect(of({ kind: "no_clear_difference" })).toBe("no clear difference");
    expect(of({ kind: "change", amount: -20, scale: "percent", direction: "down", word: "fewer" })).toBe("down 20%");
    expect(of(null)).toBeNull();
  });

  test("the text above says that a version stands for its prompts, what else changed and since when", () => {
    const words = prompts.promptIntro(read).join(" ");
    for (const part of ["stands for its prompts and skills", "keeps no prompt version yet", "Host and model changed over the same time", "2 hosts and 1 model", "starts on 8 Dec 2026"]) expect(words).toContain(part);
    expect(prompts.promptIntro(undefined).join(" ")).toContain("stands for its prompts and skills");
  });
});

describe("quality", () => {
  test("the first-time pass rate names passed, failed on the work and failed on setup, each with its own icon, word and pattern", () => {
    const m: Segments & Card & { rate: unknown } = map.firstChecks(quality);
    expect(m.segments.map((s) => [s.series.word, s.value])).toEqual([["passed first time", 9], ["failed on the work", 1], ["failed on setup", 2]]);
    expect(new Set(m.segments.map((s) => s.series.icon)).size).toBe(3);
    const markup = renderToStaticMarkup(createElement(StackedBar, { label: m.label, segments: m.segments }));
    expect([...markup.matchAll(/data-swatch="([^"]+)"/g)].map((match) => match[1])).toEqual(["solid", "hatch", "dots"]);
    expect(m.rate).toEqual({ numerator: 9, denominator: 12, interval: "95% interval 47% to 91%" });
    expect(m.label).toBe("9 of 12 tasks passed the first check run; 1 failed on the work and 2 on setup.");
    expect(m).toMatchObject({ basis: "12 tasks with a check run", note: "1 task not measured", empty: false });
  });

  test("under the sample size the first-time pass rate is too few to compare, and with no task it is empty", () => {
    const of = (tasks: number, passed: number) => map.firstChecks({ ...quality, firstChecks: { tasks, passed, failedWork: 0, failedSetup: 0, notMeasured: 0 } });
    expect(of(9, 9)).toMatchObject({ rate: { few: "too few to compare" }, basis: "9 tasks with a check run, too few to compare" });
    expect(of(10, 10).rate).not.toHaveProperty("few");
    expect(of(0, 0)).toMatchObject({ empty: true, label: "No task has a first check run" });
  });

  test("failing check commands: each on its runs, one with too few never named as failing most", () => {
    const m: Items & Card & { more?: string } = map.failingChecks(quality);
    expect(m.items.map((i) => [i.label, i.value, i.basis])).toEqual([["bun test", 2, "67% failed, on 3 command runs, too few to compare"], ["tsc", 1, "3% failed, on 40 command runs"], ["lint", 0, "0% failed, on 40 command runs"]]);
    expect(m.table).toEqual({ columns: ["Command", "Failed", "Runs", "Fail rate"], rows: [["bun test", 2, 3, "67%"], ["tsc", 1, 40, "3%"], ["lint", 0, 40, "0%"]] });
    expect(m.label).toBe("Check command failures. tsc failed most, 1 of 40 runs. Too few to compare: bun test 3 runs.");
    expect(m).toMatchObject({ more: "and 2 more commands", note: "4 commands not run", basis: "90 command runs" });
    const clean = { commands: { rows: [{ command: "tsc", runs: 4, failed: 0, failRate: 0 }], more: 0 }, runs: 4, failed: 0, notRun: 0 };
    expect(map.failingChecks({ ...quality, failingChecks: clean })).toMatchObject({ empty: true, emptyText: "No check command failed" });
    expect(map.failingChecks({ ...quality, failingChecks: { ...clean, commands: { rows: [], more: 0 }, runs: 0 } })).toMatchObject({ empty: true, emptyText: undefined });
  });

  test("the most expensive tasks link to their task and say their runs, measured and not", () => {
    const m: Items & Card & { more?: string } = map.expensiveTasks(quality);
    expect(m.items).toEqual([expect.objectContaining({ label: "Dear", value: 12_345, href: "#/tasks/t1", basis: "3 runs; 1 run not measured" })]);
    expect(m).toMatchObject({ more: "and 1 more task", basis: "2 tasks with measured runs, too few to compare", note: "1 run not measured; 2 runs that name no task left out" });
    const markup = renderToStaticMarkup(createElement(BarList, { label: m.label, items: m.items }));
    expect(markup).toContain('<a href="#/tasks/t1" aria-label="Dear"');
    expect(markup).toContain('<svg role="group"');
  });

  test("a stopped run whose model its host never reported shows the requested one", () => {
    const read = { ...quality, stoppedRuns: { ...quality.stoppedRuns, runs: { ...quality.stoppedRuns.runs, rows: quality.stoppedRuns.runs.rows.map((r: object) => ({ ...r, requestedModel: "sonnet" })) } } };
    expect(map.stoppedRunList(read).runs.map((r: { model: string }) => r.model)).toEqual(["sonnet"]);
  });

  test("stopped runs say what was not measured or recorded, and link a run with no task to Runs & Gates", () => {
    const m = map.stoppedRunList(quality);
    expect(m).toMatchObject({ label: "5 of 20 ended runs stopped.", basis: "5 stopped runs of 20 ended runs", more: "and 4 more stopped runs" });
    const markup = renderToStaticMarkup(createElement(StoppedRunList, { model: m }));
    expect(textOf(markup)).toContain("model not recorded");
    expect(textOf(markup)).toContain("duration not measured · cause not recorded");
    expect(markup).toContain('href="#/runs?q=r1"');
    expect(markup).toContain('href="#/runs?outcome=stopped"');
  });

  test("gate refusals are a list, newest first, each with its gate, reason, task and time, and the older ones left out in words", () => {
    const m = map.gateRefusals(quality);
    expect(m.table.rows).toEqual([["2026-12-21T12:00:00.000Z", "before push", "no review", "Dear", "User"], ["2026-12-20T12:00:00.000Z", "PreToolUse", "outside the worktree", "no task named", "not recorded"]]);
    expect(m).toMatchObject({ basis: "2 refusals, too few to compare, of 30 gate decisions", note: "1 refusal that names no repo left out" });
    const markup = renderToStaticMarkup(createElement(RefusalList, { model: m }));
    expect(markup).not.toContain("<svg");
    expect(markup).toContain('href="#/tasks/t1"');
    expect(textOf(markup).indexOf("no review")).toBeLessThan(textOf(markup).indexOf("outside the worktree"));
    for (const words of ["before push · User · Dear", "PreToolUse · no task named", "3 older refusals left out: the list holds the newest 2"]) expect(textOf(markup)).toContain(words);
    const session = { address: null, host: "codex", name: "Dashboard", started_at: "2026-12-20T12:00:00.000Z", told_by: "name" as const, billed_as: "not_recorded" as const, api: null };
    const byPlanner = { ...quality.gateRefusals, refusals: { rows: [{ ...quality.gateRefusals.refusals.rows[0]!, by: "planner", by_host: "codex", by_session: session }], more: 0 } };
    const named = renderToStaticMarkup(createElement(RefusalList, { model: map.gateRefusals({ ...quality, gateRefusals: byPlanner }) }));
    expect(named).toContain('data-app-logo="codex"');
    expect(textOf(named)).toContain("before push · Dashboard · Dear");
    const nothing = { ...quality.gateRefusals, refusals: { rows: [], more: 0 }, refused: 0 };
    expect(map.gateRefusals({ ...quality, gateRefusals: nothing })).toMatchObject({ empty: true, emptyText: "The gate refused nothing", basis: "30 gate decisions" });
    expect(map.gateRefusals({ ...quality, gateRefusals: { ...nothing, decisions: 0 } }).emptyText).toBeUndefined();
  });

  test("the two rates as numerator and denominator, each in the table, not measured with nothing to rate", () => {
    const m = map.qualityRates(quality);
    expect(m.firstPass).toEqual({ numerator: 1, denominator: 3, few: "too few to compare", interval: "95% interval 6% to 79%" });
    expect(m.checks).toEqual({ numerator: 1, denominator: 2, few: "too few to compare", interval: "95% interval 9% to 91%" });
    expect(m.table.rows).toEqual([["First-pass rate", 1, 3, "33%", "6% to 79%"], ["Check pass rate", 1, 2, "50%", "9% to 91%"]]);
    expect(m.note).toBe("1 review or check run not measured; 2 reviews of work not in a pull request yet, left out");
    expect(map.qualityRates({ ...quality, checkRuns: 10 }).checks).not.toHaveProperty("few");
    const none = map.qualityRates({ ...quality, firstPassRate: null, reviewed: 0, passedFirst: 0, checkPassRate: null, checkRuns: 0, checksPassed: 0 });
    expect(none.empty).toBe(true);
    expect(none.label).toBe("First-pass rate not measured; check pass rate not measured.");
  });

  test("reviews passed is the share with both counts, pass and fail as status series with the Badge's icon and word", () => {
    const m: Segments & Card = map.reviewsPassed(quality);
    expect(m.segments.map((s) => [s.series.kind, s.series.word, s.series.icon, s.series.tone, s.value])).toEqual([
      ["status", "pass", STATUS.pass.icon, "ok", 2],
      ["status", "fail", STATUS.fail.icon, "bad", 4],
    ]);
    expect(m.label).toBe("33% of reviews passed: 2 of 6 reviews passed and 4 failed.");
    expect(m.basis).toBe("6 reviews, too few to compare; 33% passed, 95% interval 10% to 70%");
    expect(map.reviewsPassed({ ...quality, verdicts: { pass: 0, fail: 0 } }).empty).toBe(true);
  });

  test("reviews until the first pass, one bar per reviewed thing, the ones not passed said so", () => {
    const m: Items & Card = map.reviewAttempts(quality);
    expect(m.items.map((i) => [i.key, i.label, i.value])).toEqual([["pull_request:p1", "Charts #7", 3], ["task:t1", "Passes first", 1], ["task:t2", "Fails once (no pass yet)", 1]]);
    expect(m.table.rows).toEqual([["pull request", "Charts #7", 3, "yes"], ["task", "Passes first", 1, "yes"], ["task", "Fails once", 1, "no"]]);
    expect(m.label).toBe("1 of 3 reviewed pull requests and tasks passed on the first review.");
  });
});

const none = { failed: 0, max_turns: 0, canceled: 0, escalated: 0, stuck: 0, not_started: 0, max_budget: 0, input_required: 0 };
const outcomes: InsightOutcomes = {
  ...byDay,
  causes: [{ cause: "failed", slot: 2 }, { cause: "max_turns", slot: 5 }, { cause: "canceled", slot: 0 }, { cause: "escalated", slot: 1 }, { cause: "stuck", slot: 7 }, { cause: "not_started", slot: 6 }, { cause: "max_budget", slot: 4 }, { cause: "input_required", slot: 3 }],
  buckets: [
    { ...day("2026-12-20"), finished: 1, stopped: 2, stopCauses: { ...none, max_turns: 1, failed: 1 } },
    { ...day("2026-12-21"), finished: 2, stopped: 0, stopCauses: none },
  ],
  notMeasured: 1,
  stopCauseNotMeasured: 0,
};

describe("flow", () => {
  const nothing = { rows: [], more: 0, count: 0 };
  const issueTokensOf = (of: Partial<InsightFlow["issueTokens"]>): InsightFlow["issueTokens"] => ({ ...spread({}), withoutRuns: 0, runsNotMeasured: 0, amount: { ...spread({}), buckets: [], runsNotPriced: 0, tally: unpriced() }, ...of, buckets: of.buckets ?? [] });
  const read = (part: Partial<InsightFlow>): InsightFlow => ({
    ...byDay,
    leadTime: { notInPullRequest: 0, pullRequests: { rows: [], more: 0 }, count: 0, lead: { medianMs: null, measured: 0, interval: null }, merge: { medianMs: null, measured: 0, interval: null }, notMeasured: 0, mergeNotRecorded: 0 },
    waiting: { pullRequests: nothing, tasks: nothing, work: nothing, issues: nothing, notMeasured: 0 },
    backlog: { buckets: [], milestones: [], issues: 0, notMeasured: 0 },
    issueTokens: issueTokensOf({}),
    statusToday: { held: true, statuses: [] },
    burnUp: { milestones: [], chosen: null, buckets: [], notMeasured: 0 },
    closes: { steps: [], days: [] },
    hours: { block: 3, steps: [], cells: [] },
    ...part,
  });
  const HOUR = 3_600_000;

  test("lead time links each pull request, and says a merge with no recorded time is not measured, never zero", () => {
    const m: Items & Card & { medians: { value: string; basis: string }[]; more?: string } = map.leadTimes(
      read({
        leadTime: {
          notInPullRequest: 3,
          pullRequests: { rows: [{ id: "P1", name: "Slow", url: "https://github.com/o/r/pull/4", leadMs: 5 * HOUR, mergeMs: null, merged: true }, { id: "P2", name: "Quick", url: "https://github.com/o/r/pull/5", leadMs: HOUR, mergeMs: null, merged: false }], more: 1 },
          count: 4,
          lead: { medianMs: HOUR, measured: 3, interval: null },
          merge: { medianMs: null, measured: 0, interval: null },
          notMeasured: 1,
          mergeNotRecorded: 2,
        },
      }),
    );
    expect(m.items).toMatchObject([{ label: "Slow #4", value: 5 * HOUR, href: "#/pulls/P1", basis: "merged, time not recorded" }, { label: "Quick #5", basis: "not merged" }]);
    expect(m.medians.map((x) => [x.value, x.basis])).toEqual([["1 h median", "on 3 pull requests, too few to compare"], ["not measured", "on 0 pull requests"]]);
    expect(m.more).toBe("and 1 more pull request");
    expect(m.note).toBe("1 pull request with no recorded start or opening not measured; 2 merge times not measured: the record holds the merge but not when it was; 3 tasks started in this period not in a pull request yet, left out");
    expect(map.leadTimes(read({})).empty).toBe(true);
  });

  test("what waits is grouped by kind with its count, and with nothing waiting the card says so", () => {
    const item = { since: "2026-12-20T12:00:00.000Z", waitedMs: 26 * HOUR, atLeast: false };
    const m = map.waitingOnHuman(
      read({
        waiting: {
          pullRequests: {
            rows: [
              { ...item, kind: "pull_request", id: "P1", name: "https://github.com/o/r/pull/1", url: "https://github.com/o/r/pull/1", reviewed: false },
              ...[2, 3].map((n) => ({ ...item, kind: "pull_request" as const, id: `P${n}`, name: "Charts", url: `https://github.com/o/r/pull/${n}`, reviewed: true })),
            ],
            more: 0,
            count: 3,
          },
          tasks: { rows: [{ ...item, kind: "task", id: "T1", name: "Under review" }], more: 0, count: 1 },
          work: nothing,
          issues: { rows: [{ ...item, kind: "issue", id: "I1", name: "Sort me", atLeast: true }], more: 11, count: 12 },
          notMeasured: 0,
        },
      }),
    );
    expect(m.groups.map((g: { key: string; count: number; more?: string }) => [g.key, g.count, g.more])).toEqual([["pull-requests", 3, undefined], ["tasks", 1, undefined], ["issues", 12, "11 more issues left out: the list holds the 1 that have waited longest"]]);
    expect(m.basis).toBe("16 items waiting now");
    const markup = renderToStaticMarkup(createElement(WaitingList, { model: m }));
    expect(markup).toContain('href="#/pulls/P1"');
    expect(markup).toContain('href="#/issues/I1"');
    expect(markup).toContain('href="#/tasks/T1"');
    for (const words of ["at least 26 h", "Charts #2", "Charts #3", "review passed", "no passed review yet", "11 more issues left out"]) expect(textOf(markup, " ")).toContain(words);
    expect(map.waitingOnHuman(read({}))).toMatchObject({ empty: true, emptyText: "Nothing waits on you now" });
  });

  test("a bucket before the record held issues is not measured, never drawn as zero", () => {
    const buckets = [{ ...day("2026-12-19"), opened: null, closed: null, open: null }, { ...day("2026-12-20"), opened: 3, closed: 1, open: 2 }, { ...day("2026-12-21"), opened: 0, closed: 0, open: 2 }];
    const m: Column & Card & { open: Column } = map.backlogTrend(read({ backlog: { buckets, milestones: [], issues: 3, notMeasured: 1 } }), { preset: "7" });
    expect(m.categories.map((c) => [c.notMeasured ?? false, c.values])).toEqual([[true, {}], [false, { opened: 3, closed: 1 }], [false, { opened: 0, closed: 0 }]]);
    expect(m.open.categories.map((c) => c.values)).toEqual([{}, { open: 2 }, { open: 2 }]);
    expect(m.table.rows[0]).toEqual(["2026-12-19", "not measured", "not measured", "not measured"]);
    expect(m.basis).toBe("3 issues opened or closed, too few to compare");
    expect(m.note).toBe("1 day before the record held issues not measured; 1 issue recorded as closed already not measured");
  });

  test("the backlog narrows to one milestone or to the issues of none, each with its own counts and issues", () => {
    const buckets = [{ ...day("2026-12-19"), opened: null, closed: null, open: null }, { ...day("2026-12-20"), opened: 3, closed: 1, open: 2 }];
    const milestones = [
      { id: "m1", title: "v1", repo: "shop", slot: 0, opened: [null, 1], closed: [null, 1], open: [null, 0], issues: 1, notMeasured: 0 },
      { id: "m2", title: "v1", repo: null, slot: 1, opened: [null, 1], closed: [null, 0], open: [null, 1], issues: 1, notMeasured: 0 },
      { id: null, title: null, repo: null, slot: 2, opened: [null, 1], closed: [null, 0], open: [null, 1], issues: 1, notMeasured: 2 },
    ];
    const held = read({ backlog: { buckets, milestones, issues: 3, notMeasured: 2 } });
    expect(map.backlogMilestones(held)).toEqual([{ value: "m1", name: "v1 (shop)", hint: "" }, { value: "m2", name: "v1 (project folder)", hint: "" }, { value: "none", name: "No milestone", hint: "" }]);
    const one: Column & Card = map.backlogTrend(held, { preset: "7" }, "m1");
    expect(one.categories.map((c) => c.values)).toEqual([{}, { opened: 1, closed: 1 }]);
    expect(one.table.rows).toEqual([["2026-12-19", "not measured", "not measured", "not measured"], ["2026-12-20", 1, 1, 0]]);
    expect(one).toMatchObject({ label: "v1 (shop): 1 issue opened and 1 closed in the last 7 days.", basis: "1 issue opened or closed, too few to compare" });
    expect(one.note).not.toContain("recorded as closed already");
    const none: Column & Card = map.backlogTrend(held, { preset: "7" }, "none");
    expect(none.label).toBe("No milestone: 1 issue opened and 0 closed in the last 7 days.");
    expect(none.note).toContain("2 issues recorded as closed already not measured");
    expect(map.backlogTrend(held, { preset: "7" }, null).basis).toBe("3 issues opened or closed, too few to compare");
  });

  test("the backlog draws opened beside closed, told apart by a word and a pattern as well as colour", () => {
    const m: Column & Card = map.backlogTrend(read({ backlog: { buckets: [{ ...day("2026-12-20"), opened: 3, closed: 1, open: 2 }], milestones: [], issues: 3, notMeasured: 0 } }), { preset: "7" });
    const looks = seriesLooks(m.series);
    expect(seriesLooks(m.legend!.map((entry) => entry.series)).map((look: { label: string }) => look.label)).toEqual(["opened", "closed"]);
    expect(looks.map((look: { label: string; pattern: string }) => [look.label, look.pattern])).toEqual([["opened", "solid"], ["closed", "hatch"]]);
  });

  test("the backlog splits by milestone: a titled panel and a legend entry each, in the read's order, each with a pattern of its own", () => {
    const buckets = [{ ...day("2026-12-19"), opened: null, closed: null, open: null }, { ...day("2026-12-20"), opened: 3, closed: 0, open: 7 }];
    const changes = { opened: [null, 1], closed: [null, 1], issues: 1, notMeasured: 0 };
    const milestones = [
      { id: "m1", title: "v1", repo: "shop", slot: 0, open: [null, 1], ...changes },
      { id: "m3", title: "v2", repo: "shop", slot: 2, open: [null, 3], ...changes },
      { id: "m4", title: "v2", repo: null, slot: 3, open: [null, 1], ...changes },
      { id: null, title: null, repo: null, slot: 5, open: [null, 2], ...changes },
      { id: "m5", title: "never open at a day's end", repo: "shop", slot: 4, open: [null, 0], ...changes },
    ];
    const m = map.backlogByMilestone(read({ backlog: { buckets, milestones, issues: 4, notMeasured: 0 } }), { preset: "7" });
    const names = ["v1", "v2 (shop)", "v2 (project folder)", "No milestone"];
    expect(m.legend!.map((entry: { series: { label: string; slot: number }; value: string }) => [entry.series.label, entry.series.slot, entry.value])).toEqual([[names[0], 0, "1"], [names[1], 2, "3"], [names[2], 3, "1"], [names[3], 5, "2"]]);
    expect(m.panels.map((panel: { title: string }) => panel.title)).toEqual(["v1: 1 open", "v2 (shop): 3 open", "v2 (project folder): 1 open", "No milestone: 2 open"]);
    expect(m.panels[0]!.categories.map((c: { notMeasured?: boolean; values: object }) => [c.notMeasured ?? false, c.values])).toEqual([[true, {}], [false, { m1: 1 }]]);
    expect(m.table).toMatchObject({ columns: ["Day", ...names], rows: [["2026-12-19", ...names.map(() => "not measured")], ["2026-12-20", 1, 3, 1, 2]] });
    expect(map.backlogByMilestone(read({}), { preset: "7" }).empty).toBe(true);
  });

  test("tokens per closed issue mark the median, and issues none of whose runs is measured are counted apart", () => {
    const m = map.issueTokens(read({ issueTokens: issueTokensOf({ count: 2, p50: 300, p95: 900, max: 900, buckets: [{ from: 300, to: 900, count: 2, amount: unpriced(2) }], notMeasured: 1, withoutRuns: 4 }) }));
    expect(m.markers).toEqual([{ label: "median", value: 300 }]);
    expect(m.basis).toBe("2 closed issues with measured runs, too few to compare");
    expect(m.note).toBe("1 closed issue left out: none of its runs is measured; 4 closed issues with no run left out");
    expect(map.issueTokens(read({ issueTokens: issueTokensOf({ notMeasured: 1 }) }))).toMatchObject({ empty: true, emptyText: "Not measured: no closed issue has a measured run" });
  });

  test("lead time says the interval around its median, and none where one pull request gives none", () => {
    const of = (interval: { low: number; high: number } | null) => map.leadTimes(read({ leadTime: { ...read({}).leadTime, count: 2, lead: { medianMs: HOUR, measured: 2, interval } } })).medians[0];
    expect(of({ low: HOUR, high: 3 * HOUR }).interval).toBe("95% interval 1 h to 3 h");
    expect(of(null)).not.toHaveProperty("interval");
  });

  test("today's status names each status with its icon and word, no status apart, and a record with none shows open and closed and says so", () => {
    const held: Segments & Card & { remarks: string[] } = flowMap.statusToday(read({ statusToday: { held: true, statuses: [{ status: "todo", slot: 2, count: 3 }, { status: null, slot: 5, count: 1 }] } }));
    expect(held.segments.map((s) => [s.series.word ?? s.series.label, s.series.icon !== undefined, s.value])).toEqual([["todo", true, 3], ["no status", false, 1]]);
    expect(held.remarks).toEqual([]);
    const without: Segments & Card & { remarks: string[] } = flowMap.statusToday(read({ statusToday: { held: false, open: 2, closed: 5 } }));
    expect(without.table.rows).toEqual([["open", 2], ["closed", 5]]);
    expect(without.remarks[0]).toContain("holds no issue status");
    expect(flowMap.statusToday(read({}))).toMatchObject({ empty: true, emptyText: "No issue is open now" });
  });

  test("a burn-up draws closed against the whole scope, a bucket before the record not measured, and says membership is as of today", () => {
    const milestones = [{ id: "M1", title: "Beta", repo: null, state: "open", open: 2, closed: 1 }];
    const buckets = [{ ...day("2026-12-19"), total: null, closed: null }, { ...day("2026-12-20"), total: 2, closed: 0 }, { ...day("2026-12-21"), total: 3, closed: 1 }];
    const m = flowMap.burnUp(read({ burnUp: { milestones, chosen: "M1", buckets, notMeasured: 1 } }), { preset: "7" });
    expect(m.points.map((p: { value: number | null }) => p.value)).toEqual([null, 0, 1]);
    expect(m.total.values).toEqual([null, 2, 3]);
    expect(m.points[2].words).toBe("Dec 21: 1 of 3 issues closed");
    expect(m.remarks[0]).toContain("the issues it holds today");
    expect(m.note).toBe("1 day before the record held issues not measured; 1 issue recorded as closed already not measured");
    expect(flowMap.burnUp(read({}), { preset: "7" })).toMatchObject({ empty: true, emptyText: "The record holds no milestone" });
    expect(flowMap.milestoneChoices(milestones)).toEqual([{ value: "M1", name: "Beta", hint: "2 open, 1 closed" }]);
  });

  test("closes per day print each count and keep a day not measured apart from 0", () => {
    const m = flowMap.closesPerDay(read({ closes: { steps: [0.6, 1.2, 1.8, 2.4, 3], days: [{ day: "2026-12-19", closed: null, step: null }, { day: "2026-12-20", closed: 0, step: null }, { day: "2026-12-21", closed: 3, step: 5 }] } }), { preset: "7" });
    expect(m.days.map((d: { text: string | null; detail: string }) => [d.text, d.detail])).toEqual([[null, "Dec 19: not measured"], ["0", "Dec 20: 0 issues closed"], ["3", "Dec 21: 3 issues closed"]]);
    expect(m.stepLabels).toEqual([null, "1", null, "2", "3"]);
    expect(m.table.rows).toEqual([["2026-12-19", "not measured"], ["2026-12-20", 0], ["2026-12-21", 3]]);
    expect(m.basis).toBe("3 closings, too few to compare");
  });

  test("runs by weekday and hour name the block they peak in, one table row per weekday", () => {
    const cells = Array.from({ length: 56 }, (_, i) => ({ weekday: Math.floor(i / 8), block: i % 8, runs: i === 11 ? 4 : 0, step: i === 11 ? 5 : null }));
    const m = flowMap.runHours(read({ hours: { block: 3, steps: [0.8, 1.6, 2.4, 3.2, 4], cells } }), { preset: "7" });
    expect(m.label).toContain("most on Tuesday 09-12 with 4");
    expect(m.columns.map((c: { label: string }) => c.label)).toEqual(["00-03", "03-06", "06-09", "09-12", "12-15", "15-18", "18-21", "21-24"]);
    expect(m.table.rows).toHaveLength(7);
    expect(m.table.rows[1]).toEqual(["Tuesday", 0, 0, 0, 4, 0, 0, 0, 0]);
    expect(m.basis).toBe("4 runs, too few to compare");
  });
});

describe("outcomes", () => {
  test("runs over time stacked as finished and stopped, each a status series with its icon and word", () => {
    const m: Column & Card = map.outcomesOverTime(outcomes, { preset: "7" });
    expect(m.series.map((s) => [s.kind, s.word, s.icon])).toEqual([["status", "finished", STATUS.finished.icon], ["status", "stopped", STATUS.stopped.icon]]);
    expect(m.categories.map((c) => c.values)).toEqual([{ finished: 1, stopped: 2 }, { finished: 2, stopped: 0 }]);
    expect(m.table.rows).toEqual([["2026-12-20", 1, 2], ["2026-12-21", 2, 0]]);
    expect(m.basis).toBe("5 ended runs, too few to compare");
    expect(m.note).toBe("1 run not measured");
  });

  test("the stop causes summed over the range, failed in its status look, the others in words", () => {
    const m: Segments & Card = map.stopCauses({ ...outcomes, stopCauseNotMeasured: 2 });
    expect(m.segments.map((s) => [s.series.key, s.series.kind ?? "ordinary", s.series.word ?? s.series.label, s.value])).toEqual([
      ["failed", "status", "failed", 1],
      ["max_turns", "ordinary", "max turns", 1],
    ]);
    expect(m.segments[0]!.series.icon).toBe(STATUS.failed.icon);
    expect(m.table.rows).toEqual([["failed", 1], ["max turns", 1], ["canceled", 0], ["escalated", 0], ["stuck", 0], ["not started", 0], ["max budget", 0], ["input required", 0]]);
    expect(m.basis).toBe("2 stopped runs with a cause, too few to compare");
    expect(m.note).toBe("2 stopped runs not measured");
  });

  test("one run of each of the eight causes draws eight different patterns, failed keeping its status tone, icon and word", () => {
    const each = { failed: 1, max_turns: 1, canceled: 1, escalated: 1, stuck: 1, not_started: 1, max_budget: 1, input_required: 1 };
    const m: Segments & Card = map.stopCauses({ ...outcomes, buckets: [{ ...day("2026-12-20"), finished: 0, stopped: 8, stopCauses: each }] });
    expect(m.segments).toHaveLength(8);
    const markup = renderToStaticMarkup(createElement(StackedBar, { label: m.label, segments: m.segments }));
    const segmentPatterns = [...markup.matchAll(/data-pattern="([^"]+)"/g)].map((p) => p[1]).slice(0, 8);
    const swatches = [...markup.matchAll(/data-swatch="([^"]+)"/g)].map((p) => p[1]);
    expect(new Set(segmentPatterns).size).toBe(8);
    expect(swatches).toEqual(segmentPatterns);
    const iconPath = /<path d="([^"]+)"/.exec(renderToStaticMarkup(createElement(STATUS.failed.icon, { size: 12 })))![1]!;
    expect(markup).toMatch(new RegExp(`data-segment="failed"[^]*?tmb-tone-${STATUS.failed.tone}[^]*?${iconPath.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^]*?>${STATUS.failed.word}<`));
    expect(m.segments[0]!.series.tone).toBe(STATUS.failed.tone);
  });
});

describe("checks", () => {
  test("one bar per command, its median with the p90 marked from enough runs and how many it rests on, the full command in the table", () => {
    const read: InsightChecks = { minSample: 10, commands: [{ command: "bun test tests/unit/dashboard tests/integration/dashboard", runs: 20, p50Ms: 20_000, p90Ms: 30_000 }, { command: "tsc", runs: 12, p50Ms: 10_000, p90Ms: null }], notMeasured: 1 };
    const m: Items & Card = map.slowestChecks(read);
    expect(m.items).toEqual([{ key: read.commands[0]!.command, label: read.commands[0]!.command, value: 20_000, marker: { label: "p90", value: 30_000 }, basis: "on 20 runs" }, { key: "tsc", label: "tsc", value: 10_000, basis: "on 12 runs, too few to compare at the 90th percentile" }]);
    expect(m.table.rows).toEqual([[read.commands[0]!.command, 20, "20 s", "30 s"], ["tsc", 12, "10 s", "too few to compare"]]);
    expect(m.table.columns).toEqual(["Command", "Runs", "Median", "p90"]);
    expect(m.note).toBe("1 command run not measured");
  });

  test("only commands with the least sample of runs are ranked, and a line says how many are left out and that the table has them", () => {
    const timed = (command: string, runs: number, p50Ms: number) => ({ command, runs, p50Ms, p90Ms: null });
    const shown = (...commands: InsightChecks["commands"]): Items & Card & { more?: string } => map.slowestChecks({ minSample: 10, commands, notMeasured: 0 });
    const some = shown(timed("once", 1, 90_000), timed("nine", 9, 60_000), timed("ten", 10, 30_000), timed("tsc", 12, 10_000));
    expect(some.items.map((item) => item.key)).toEqual(["ten", "tsc"]);
    expect(some.more).toBe("2 commands with fewer than 10 runs left out. The table has every command.");
    expect(some.label).toStartWith("Check command times. ten is the slowest check command");
    expect(some.table.rows).toHaveLength(4);
    expect(shown(timed("tsc", 12, 10_000)).more).toBeUndefined();

    const few = shown(...[7, 6, 5, 4, 3, 2, 1].map((n) => timed(`c${n}`, n, n * 1000)));
    expect(few.items.map((item) => item.key)).toEqual(["c7", "c6", "c5", "c4", "c3"]);
    expect(few.items.map((item) => item.basis)).toEqual([7, 6, 5, 4, 3].map((n) => `on ${n} runs, too few to compare`));
    expect(few.more).toBe("No command has 10 runs; these are the 5 slowest of 7. The table has every command.");
    expect(shown(timed("c1", 1, 1000))).toMatchObject({ items: [{ key: "c1" }], more: undefined });
    expect(shown()).toMatchObject({ items: [], empty: true, more: undefined });
  });

  test("commands that differ in one path stay apart when shortened, each whole in its title and its bar's label", () => {
    const shared = "bun test ./tests/integration/dashboard/pages-and-cards";
    const commands = [`${shared}/insights/quality.test.ts --timeout 60000 --only-failures`, `${shared}/insights/flow.test.ts --timeout 60000 --only-failures`, `${shared}/issues/quality.test.ts --timeout 60000 --only-failures`, shared];
    const markup = renderToStaticMarkup(createElement(BarList, { label: "Slowest", items: commands.map((command) => ({ key: command, label: command, value: 30_000 })), format: format.durationWords, mono: true, tellApart: true }));
    const names = [...markup.matchAll(/<\/title>([^<]+)<\/text>/g)].map((match) => match[1]!);
    expect(new Set(names).size).toBe(names.length);
    expect(names[0]).toContain("quality");
    expect(names[1]).toContain("flow");
    expect(names[2]).toContain("issues");
    for (const command of commands) expect(markup).toContain(`aria-label="${command}: 30 s"`);
    for (const command of commands.slice(0, 3)) expect(markup).toContain(`<title>${command}</title>`);
  });

  test("a long command is cut in the middle in the chart, in the monospace font, its full text in the tooltip's label", () => {
    const command = `bun test ${"tests/unit/dashboard/".repeat(6)}end-of-command.test.ts`;
    const markup = renderToStaticMarkup(createElement(BarList, { label: "Slowest", items: [{ key: "c", label: command, value: 30_000 }], valueLabel: "p95", format: format.durationWords, mono: true }));
    expect(markup).toContain("font-mono");
    expect(markup).toMatch(/>bun test [^<]*…[^<]*command\.test\.ts</);
    expect(markup).toContain(`<title>${command}</title>`);
    expect(markup).toContain(`aria-label="${command}: p95 30 s"`);
  });

  test("a bar list shows its values short and its tooltip exact when given an exact format", () => {
    const markup = renderToStaticMarkup(createElement(BarList, { label: "Tokens", items: [{ key: "w", label: "worker", value: 1_234_567 }], format: format.shortCount, tipFormat: format.exactCount }));
    expect(textOf(markup, " ")).toContain("1.2M");
    expect(markup).toContain('aria-label="worker: 1,234,567"');
  });
});

describe("a card's states", () => {
  const none = { role: [], model: [], effort: [] };
  const card = (q: object, preset = "30", filters: Record<string, string[]> = none, ignoredFilters?: { note: string; all: boolean }) =>
    renderToStaticMarkup(
      createElement(InsightCard, {
        title: "Calls per tool",
        subtitle: "Tool calls",
        q: { refetch: () => undefined, error: null, ...q },
        scope: { period: { preset }, filters, today: "2026-12-21" },
        ignoredFilters,
        model: map.toolsChart,
        children: () => createElement("p", null, "the chart"),
      }),
    );

  test("loading shows the skin's loading text", () => {
    expect(textOf(card({}))).toContain("Loading…");
  });

  test("an error shows its message and a Retry button", () => {
    const markup = card({ error: new Error("insights/tools: HTTP 500") });
    expect(textOf(markup)).toContain("insights/tools: HTTP 500");
    expect(markup.match(/<button\b[^>]*>.*?<\/button>/g)!.map((button) => textOf(button, ""))).toContain("Retry");
    expect(textOf(markup)).not.toContain("the chart");
  });

  test("no rows says there is no data in the period, with the not-measured count", () => {
    const markup = card({ data: { minSample: 10, runs: 1, tools: [], other: { tools: 0, calls: 0 }, notMeasured: 4 } }, "7");
    expect(textOf(markup)).toContain("No data in the last 7 days");
    expect(textOf(markup)).toContain("4 runs not measured");
    expect(textOf(markup)).not.toContain("the chart");
  });

  test("rows draw the chart with the not-measured note", () => {
    const markup = card({ data: { minSample: 10, runs: 1, tools: [{ tool: "Bash", calls: 2 }], other: { tools: 0, calls: 0 }, notMeasured: 3 } });
    expect(textOf(markup)).toContain("the chart");
    expect(textOf(markup)).toContain("3 runs not measured");
    expect(markup).toContain("data-chart-card");
  });

  const noTools = { data: { minSample: 10, runs: 1, tools: [], other: { tools: 0, calls: 0 }, notMeasured: 0 } };
  const someTools = { data: { minSample: 10, runs: 1, tools: [{ tool: "Bash", calls: 2 }], other: { tools: 0, calls: 0 }, notMeasured: 0 } };

  test("no rows under filters names the period and the filters in force, and offers Clear filters", () => {
    const text = textOf(card(noTools, "all", { role: ["worker"], model: ["~none"], effort: [] }));
    expect(text).toContain("No data over all time");
    expect(text).toContain("Filters in force: Role: worker, Model: No model recorded.");
    expect(text).toContain("Clear filters");
  });

  test("a card whose read cannot apply the filters says so while one is in force, and not otherwise", () => {
    const ignored = { note: "The role, model and effort filters do not apply here.", all: true };
    expect(textOf(card(someTools, "30", { role: ["worker"], model: [], effort: [] }, ignored))).toContain(ignored.note);
    expect(textOf(card(someTools, "30", none, ignored))).not.toContain(ignored.note);
    const empty = textOf(card(noTools, "30", { role: ["worker"], model: [], effort: [] }, ignored));
    expect(empty).toContain(ignored.note);
    expect(empty).not.toContain("Clear filters");
  });
});

describe("compare periods", () => {
  const today = "2026-12-21";
  const none = { role: [], model: [], effort: [] };
  const params = (query: string) => new URLSearchParams(query);

  const dropped = (...places: number[]) => Object.fromEntries(places.flatMap((n) => [`p${n}_days`, `p${n}_from`, `p${n}_to`]).map((name) => [name, null]));
  const NO_COMPARED = dropped(1, 3, 4, 5, 6);

  test("the address names the mode: Compare Periods only with compare=1, the single period otherwise", () => {
    expect(period.modeOf(params(""))).toBe("single");
    expect(period.modeOf(params("days=7"))).toBe("single");
    expect(period.modeOf(params("compare=1&days=7"))).toBe("compare");
    expect(period.modeChanges("compare")).toEqual({ compare: "1" });
    expect(period.modeChanges("single")).toEqual({ compare: null, ...NO_COMPARED });
  });

  test("Period 1 has its own names in the address, the 30 days before the last 30 when it names none, and Period 2 keeps today's names", () => {
    expect(period.baselineOf(params("compare=1"), today)).toEqual({ preset: "custom", from: "2026-10-23", to: "2026-11-21" });
    expect(period.baselineOf(params("compare=1&p1_days=90&days=7"), today)).toEqual({ preset: "90" });
    expect(period.baselineOf(params("compare=1&p1_from=2026-11-01&p1_to=2026-11-30"), today)).toEqual({ preset: "custom", from: "2026-11-01", to: "2026-11-30" });
    expect(period.baselineOf(params("compare=1&p1_from=2026-11-30&p1_to=2026-11-01"), today)).toEqual({ preset: "custom", from: "2026-10-23", to: "2026-11-21" });
    expect(period.periodOf(params("compare=1&p1_days=90&days=7"), today)).toEqual({ preset: "7" });
    expect(period.periodChanges({ preset: "7" }, period.BASELINE_NAMES)).toEqual({ p1_days: "7", p1_from: null, p1_to: null });
  });

  test("one period saved is the single period and drops Compare Periods; two are Compare Periods with the first as the baseline", () => {
    const custom = { preset: "custom", from: "2026-11-01", to: "2026-11-30" };
    expect(period.savedChanges([{ preset: "7" }])).toEqual({ compare: null, ...NO_COMPARED, days: "7", from: null, to: null });
    expect(period.savedChanges([custom, { preset: "7" }])).toEqual({ ...NO_COMPARED, compare: "1", p1_from: "2026-11-01", p1_to: "2026-11-30", days: "7", from: null, to: null });
    expect(period.savedChanges([{ preset: "90" }, custom])).toEqual({ ...NO_COMPARED, compare: "1", p1_days: "90", days: null, from: "2026-11-01", to: "2026-11-30" });
  });

  test("up to six periods come back from the address they were saved in, and one of two periods opens those two", () => {
    const six = [{ preset: "90" }, { preset: "30" }, { preset: "7" }, { preset: "custom", from: "2026-11-01", to: "2026-11-30" }, { preset: "all" }, { preset: "custom", from: "2026-10-01", to: "2026-10-01" }];
    for (let count = 2; count <= period.MAX_PERIODS; count++) {
      const address = new URLSearchParams(Object.entries(period.savedChanges(six.slice(0, count))).filter((entry): entry is [string, string] => entry[1] !== null));
      expect(period.comparedPeriods(address, today)).toEqual(six.slice(0, count));
    }
    expect(period.comparedPeriods(params("compare=1&p1_days=90&days=7"), today)).toEqual([{ preset: "90" }, { preset: "7" }]);
    expect(period.comparedPeriods(params("p1_days=90&days=7&p3_days=30"), today)).toEqual([]);
    expect(period.comparedPeriods(params("compare=1&days=7&p1_days=90&p3_from=2027-01-01&p3_to=2027-01-02&p4_days=30&p7_days=7"), today)).toEqual([{ preset: "90" }, { preset: "7" }, { preset: "30" }]);
  });

  test("the compare read takes every period, the time zone offset, the filters and the repo", () => {
    expect(compare.compareRead([{ preset: "custom", from: "2026-11-01", to: "2026-11-30" }, { preset: "30" }], { role: ["worker"], model: [], effort: [] }, 60, "tmb")).toBe(
      "insights/compare?days=30&p1_from=2026-11-01&p1_to=2026-11-30&tz_offset=60&role=worker&repo=tmb",
    );
    expect(compare.compareRead([{ preset: "all" }, { preset: "7" }, { preset: "90" }], none, 0, null, "week")).toBe("insights/compare?days=7&p1_days=all&p3_days=90&tz_offset=0&by=week");
    expect(compare.compareRead([{ preset: "all" }, { preset: "7" }], none, 0, null)).toBe("insights/compare?days=7&p1_days=all&tz_offset=0");
  });

  test("a change reads as its signed amount and its word, in % or percentage points; no baseline and no data in words", () => {
    expect(compare.changeLook({ kind: "change", amount: 12.345, scale: "percent", direction: "up", word: "worse" })).toEqual({ amount: "+12.3%", word: "worse", arrow: "up" });
    expect(compare.changeLook({ kind: "change", amount: -50, scale: "points", direction: "down", word: "worse" })).toEqual({ amount: "\u221250 pp", word: "worse", arrow: "down" });
    expect(compare.changeLook({ kind: "change", amount: 0, scale: "percent", direction: "flat", word: "about the same" })).toEqual({ amount: "0%", word: "about the same", arrow: "flat" });
    expect(compare.changeLook({ kind: "no_baseline" })).toEqual({ amount: "", word: "no baseline", arrow: "none" });
    expect(compare.changeLook({ kind: "no_data" })).toEqual({ amount: "", word: "no data in Period 2", arrow: "none" });
    expect(compare.changeLook({ kind: "no_data" }, 3).word).toBe("no data in Period 4");
    expect(compare.changeLook({ kind: "too_few", before: 4, after: 1 })).toEqual({ amount: "", word: "too few to compare", arrow: "none" });
    expect(compare.changeLook({ kind: "no_clear_difference" })).toEqual({ amount: "", word: "no clear difference", arrow: "none" });
  });

  const measure = (change: ComparedMeasure["periods"][number]["change"]): ComparedMeasure => ({
    key: "tokensPerRun",
    name: "Tokens per run",
    unit: "tokens",
    better: "none",
    basis: { one: "measured run", many: "measured runs", few: "too few to compare" },
    periods: [{ value: 1000, basis: 4, interval: null, change: null }, { value: 800, basis: 1, interval: null, change }],
  });

  test("each change shows an arrow icon, the signed number and the word, never colour alone", () => {
    const better = textOf(renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "change", amount: -20, scale: "percent", direction: "down", word: "better" }), place: 1 })));
    expect(better).toContain("\u221220%");
    expect(better).toContain("better");
    const markup = renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "change", amount: -20, scale: "percent", direction: "down", word: "better" }), place: 1 }));
    expect(markup).toContain("octicon-arrow-down");
    expect(markup).toContain('data-change="better"');
    const worse = renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "change", amount: 20, scale: "percent", direction: "up", word: "worse" }), place: 1 }));
    expect(worse).toContain("octicon-arrow-up");
    expect(textOf(worse)).toContain("worse");
    for (const [word, direction] of [["fewer", "down"], ["more", "up"]] as const) {
      const neutral = renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "change", amount: 20, scale: "percent", direction, word }), place: 1 }));
      expect(neutral).toContain(`octicon-arrow-${direction}`);
      expect(textOf(neutral)).toContain(word);
      expect(neutral).not.toMatch(/tmb-tone|tone-text/);
    }
    const same = renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "change", amount: 0, scale: "percent", direction: "flat", word: "about the same" }), place: 1 }));
    expect(same).toContain("octicon-dash");
    expect(textOf(same)).toContain("about the same");
    const noBaseline = renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "no_baseline" }), place: 1 }));
    expect(textOf(noBaseline)).toContain("no baseline");
    expect(noBaseline).toContain("<svg");
  });

  test("a change on too few runs says only that they are too few to compare, with no arrow, amount, or better or worse mark", () => {
    const markup = renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "too_few", before: 4, after: 1 }), place: 1 }));
    expect(textOf(markup, " ").trim()).toBe("too few to compare");
    expect(markup).not.toMatch(/octicon-arrow|octicon-dash|tmb-tone|better|worse/);
  });

  test("a duration shows its median with the p90 beside it, and a value on few runs keeps its figure and says too few to compare", () => {
    const duration = { ...measure({ kind: "no_data" }), unit: "duration", periods: [{ value: 300_000, basis: 20, p90: 900_000 }, { value: 60_000, basis: 1, p90: null }] };
    const cell = (place: number) => textOf(renderToStaticMarkup(createElement(ValueCell, { measure: duration, place, minSample: 10 })), " ").trim();
    expect(cell(0)).toMatch(/5 min\s+p90 15 min\s+on 20 measured runs$/);
    expect(cell(1)).toMatch(/1 min\s+on 1 measured run, too few to compare$/);
    const between = { ...duration, periods: [{ value: 300_000, basis: 12, p90: null }] };
    expect(textOf(renderToStaticMarkup(createElement(ValueCell, { measure: between, place: 0, minSample: 10 })), " ")).toMatch(/5 min\s+on 12 measured runs, too few to compare at the 90th percentile\s*$/);
  });

  test("values read in their unit, with what they rest on", () => {
    expect(compare.valueWords(null, "tokens")).toBe("No data");
    expect(compare.valueWords(1_234_567, "tokens")).toBe("1.2M");
    expect(compare.valueWords(0.625, "rate")).toBe("62.5%");
    expect(compare.valueWords(300_000, "duration")).toBe("5 min");
    expect(compare.valueWords(7, "count")).toBe("7");
    expect(compare.valueWords(22 / 3, "count")).toBe("7.3");
    expect(compare.betterWords({ better: "lower" })).toBe("Lower is better");
    expect(compare.betterWords({ better: "none" })).toBe("Neither way is better");
  });

  const output = (date: string, outputTokens: number | null, runs: number, notMeasured = 0) => ({ ...day(date), outputTokens, runs, notMeasured, sessions: 0, sessionsNotMeasured: 0, amount: unpriced(runs + notMeasured) });
  const period1 = { amount: unpriced(13), from: "2026-11-01", to: "2026-11-03", hasData: true, runs: 12, notMeasured: 1, notInPullRequest: 0, sessions: 0, sessionsNotMeasured: 0, buckets: [output("2026-11-01", 10, 6), output("2026-11-02", 20, 6), output("2026-11-03", null, 0, 1)] };
  const period2 = { amount: unpriced(), from: "2026-12-01", to: "2026-12-02", hasData: false, runs: 0, notMeasured: 0, notInPullRequest: 0, sessions: 0, sessionsNotMeasured: 0, buckets: [output("2026-12-01", 0, 0), output("2026-12-02", 0, 0)] };
  const outputs = { ...measure({ kind: "too_few", before: 12, after: 0 }), key: "outputTokens" };
  const both = { ...byDay, sessionsLeftOut: [], periods: [period1, period2], measures: [outputs] };
  const period3 = { ...period1, from: "2026-11-02", to: "2026-11-02", runs: 14, notMeasured: 0, buckets: [output("2026-11-02", 36, 14)] };
  const three = { ...both, periods: [period1, period2, period3], measures: [{ ...outputs, periods: [...outputs.periods, { value: 36, basis: 14, change: { kind: "change", amount: 20, scale: "percent", direction: "up", word: "more" } }] }] };

  test("periods that share days say so, naming the days; a period with no data says so in words", () => {
    expect(compare.overlapWords({ periods: [1, 2], overlaps: [] })).toBeNull();
    expect(compare.overlapWords({ periods: [1, 2], overlaps: [{ periods: [1, 2], from: "2026-12-08", to: "2026-12-10" }] })).toBe("The two periods overlap: they share 3 days, 8 Dec to 10 Dec 2026. What happened on those days counts in both.");
    expect(compare.overlapWords({ periods: [1, 2, 3], overlaps: [{ periods: [1, 3], from: "2026-12-08", to: "2026-12-10" }, { periods: [2, 3], from: "2026-12-10", to: "2026-12-10" }] })).toBe(
      "Some periods overlap: Periods 1 and 3 share 3 days, 8 Dec to 10 Dec 2026; Periods 2 and 3 share 1 day, 10 Dec 2026. What happened on those days counts in each.",
    );
    expect(compare.noDataWords(both)).toEqual(["Period 2, 1 Dec to 2 Dec 2026, has no data under these filters."]);
  });

  test("the chart aligns both periods' output tokens by day number, both plain fills, each named with its days and runs in the legend", () => {
    expect(compare.periodLegend(both).map((e: { series: { label: string }; value: string }) => [e.series.label, e.value])).toEqual([
      ["Period 1 (baseline), 1 Nov to 3 Nov 2026", "30 on 12 measured runs"],
      ["Period 2, 1 Dec to 2 Dec 2026", "No data on 0 measured runs; from Period 1: too few to compare"],
    ]);
    expect(compare.alignedBuckets(both)).toEqual([
      { key: "day-1", label: "Day 1", axis: { text: "Day 1" }, values: { period1: 10, period2: 0 }, tips: { period1: "no amount, 0 of 6 runs priced", period2: "no amount, no runs" } },
      { key: "day-2", label: "Day 2", axis: { text: "Day 2" }, values: { period1: 20, period2: 0 }, tips: { period1: "no amount, 0 of 6 runs priced", period2: "no amount, no runs" } },
      { key: "day-3", label: "Day 3", axis: { text: "Day 3" }, values: { period1: undefined }, tips: { period1: "no amount, 0 of 1 run priced" } },
    ]);
    expect(compare.alignedTable(both).columns.slice(0, 4)).toEqual(["Day", "Period 1 day", "Period 1 output tokens", "Period 1 measured runs"]);
    expect(compare.alignedTable(both).rows[2]).toEqual([3, "2026-11-03", "not measured", 0, 0, ...COVERS, ...Array(8).fill("")]);
    expect(compare.alignedTable(both).rows.at(-1)).toEqual(["Whole period", "1 Nov to 3 Nov 2026", 30, 12, 0, "no amount", "0 of 13 runs priced", "1 Dec to 2 Dec 2026", "not measured", 0, 0, "no amount", "no runs", "too few to compare", ""]);
    expect(compare.notMeasuredWords(both)).toBe("Runs not measured, left out of every token figure: 1 in Period 1, 0 in Period 2.");
    expect(compare.notMeasuredWords({ periods: [{ ...period1, notMeasured: 0 }, period2] })).toBeNull();
    const legend = renderToStaticMarkup(createElement(ui.Legend, { entries: compare.periodLegend(both) }));
    expect([...legend.matchAll(/data-swatch="([^"]+)"/g)].map((m) => m[1])).toEqual(["solid", "solid"]);
  });

  test("a third period has its series and colour, its columns and its change from Period 1 in the legend, the chart, the table and the words", () => {
    expect(compare.periodLegend(three)[2]).toEqual({ series: { key: "period3", label: "Period 3, 2 Nov 2026", slot: 2, colour: picking.PERIOD_COLOURS[2] }, value: "36 on 14 measured runs; from Period 1: +20% more" });
    const most = compare.periodSeries({ periods: Array(period.MAX_PERIODS).fill(period1) });
    const chart = renderToStaticMarkup(createElement(ui.ColumnChart, { label: "Output tokens", series: most, categories: [{ key: "1", label: "Day 1", values: Object.fromEntries(most.map((s: { key: string }) => [s.key, 1])) }], grouped: true }));
    expect([...chart.matchAll(/data-pattern="([^"]+)"/g)].map((m) => m[1])).toEqual(Array(period.MAX_PERIODS).fill("solid"));
    for (const [place, colour] of picking.PERIOD_COLOURS.entries()) expect(chart).toMatch(new RegExp(`aria-label="Day 1, Period ${place + 1}\\b[^>]*--series:${RegExp.escape(colour)}`));
    expect(compare.alignedBuckets(three)[0].values).toEqual({ period1: 10, period2: 0, period3: 36 });
    const { columns, rows } = compare.alignedTable(three);
    expect(columns.slice(-8)).toEqual(["Period 3 day", "Period 3 output tokens", "Period 3 measured runs", "Period 3 measured main sessions", "Period 3 amount", "Period 3 amount covers", "Period 3 change in output tokens", "Period 3 change in amount"]);
    expect(new Set(columns).size).toBe(columns.length);
    for (const row of rows) expect(row).toHaveLength(columns.length);
    expect(rows.at(-1).slice(-2)).toEqual(["+20% more", ""]);
    expect(compare.alignedLabel(three)).toEndWith("Period 3 36 output tokens over 1 day on 14 measured runs.");
    expect(compare.notMeasuredWords(three)).toBe("Runs not measured, left out of every token figure: 1 in Period 1, 0 in Period 2, 0 in Period 3.");
  });

  /** The colour of each mark with the words that stand beside it, in their order. */
  const marked = (markup: string) => [...markup.matchAll(/data-colour-mark=""[^>]*style="background:([^"]+)"><\/span>([^<]*)/g)].map(([, colour, words]) => [colour, words]);
  const named = (...names: [number, string][]) => names.map(([place, words]) => [picking.PERIOD_COLOURS[place], words]);

  test("a period has the calendar's colour in the chart, its legend and tooltip, and beside its name in the table's headings, on a tile and on the period button", () => {
    const calendar = renderToStaticMarkup(createElement(ui.RangeCalendar, { today, firstDay: null, presets: [], periods: [{ from: "2026-11-24", to: "2026-11-26" }, { from: "2026-12-01", to: "2026-12-03" }], max: 6, fullReason: "", onSave: () => {} }));
    const band = /<button[^>]*data-day="2026-12-02"[^>]*>/.exec(calendar)![0];
    const second = picking.PERIOD_COLOURS[1];
    expect(band).toContain(`--period:${second}`);

    const series = compare.periodSeries(both);
    expect(series.map((s: Parameters<typeof seriesLook>[0]) => seriesLook(s).colour)).toEqual(picking.PERIOD_COLOURS.slice(0, 2));
    const chart = renderToStaticMarkup(createElement(ui.ColumnChart, { label: "Output tokens", series, categories: [{ key: "1", label: "Day 1", values: { period1: 3, period2: 4 } }], grouped: true }));
    expect(chart).toMatch(new RegExp(`aria-label="Day 1, Period 2[^>]*--series:${RegExp.escape(second)}|--series:${RegExp.escape(second)}[^>]*aria-label="Day 1, Period 2`));
    const tip = new ShownTip();
    tip.show({ x: 0, y: 0, text: "Day 1, Period 2: 4", colour: second });
    expect(renderToStaticMarkup(createElement(ChartTip, { tip }))).toContain(`background:${second}`);
    expect(renderToStaticMarkup(createElement(ui.Legend, { entries: compare.periodLegend(both) })).split("data-series=")[2]).toContain(second);

    const read = { ...both, overlaps: [], thresholds: { percent: 5, points: 1 } };
    const table = renderToStaticMarkup(createElement(DataTable, { rows: [], columns: columnsOf(read), filter: false }));
    expect(marked(table)).toEqual(named([0, "Period 1"], [1, "Period 2"]));
    expect(marked(renderToStaticMarkup(createElement(ui.ChartTableView, { caption: "", table: compare.alignedTable(both) }))).slice(5, 8)).toEqual(named([0, "Period 1 amount covers"], [1, "Period 2 day"], [1, "Period 2 output tokens"]));

    const parts = compare.periodSummaryParts({ preset: "7" }, [period.baselineOf(params(""), today), { preset: "7" }, { preset: "all" }], today, "day");
    expect(marked(renderToStaticMarkup(createElement(PeriodSummary, { parts })))).toEqual(named([1, "last 7 days and "], [2, "all time with "], [0, "23 Oct to 21 Nov 2026 · by day"]));
    const days = { preset: "custom", from: "2026-12-01", to: "2026-12-14" };
    expect(compare.periodSummaryParts(days, [days, days, days], today, "day").some(({ place }: { place?: number }) => place !== undefined)).toBe(false);
  });

  test("one period alone has no mark, and its charts keep their usual colours", () => {
    expect(marked(renderToStaticMarkup(createElement(PeriodSummary, { parts: compare.periodSummaryParts({ preset: "7" }, [], today, "day") })))).toEqual([]);
    expect(seriesLook({ key: "a", label: "a", slot: 0 }).colour).toBe("var(--tmb-chart-series-0)");
  });

  test("a compared value and the not-measured line name main sessions apart from runs", () => {
    const m = { ...measure({ kind: "too_few", before: 4, after: 3 }), periods: [{ value: 1000, basis: 4, sessions: 0, change: null }, { value: 800, basis: 3, sessions: 2, change: { kind: "too_few", before: 4, after: 3 } }] } as const;
    expect(compare.valueBasis(m.periods[0], m.basis, 10)).toBe("4 measured runs, too few to compare");
    expect(compare.unboundReviewWords({ periods: [period1, period2] })).toBeNull();
    expect(compare.unboundReviewWords({ periods: [period1, { ...period2, notInPullRequest: 3 }] })).toBe("Reviews of work not in a pull request yet, left out of the first-pass review rate: 0 in Period 1, 3 in Period 2.");
    expect(compare.valueBasis(m.periods[1], m.basis, 10)).toBe("1 measured run and 2 measured main sessions, too few to compare");
    expect(compare.notMeasuredWords({ periods: [period1, { ...period2, sessionsNotMeasured: 2 }] })).toBe(
      "Runs not measured, left out of every token figure: 1 in Period 1, 0 in Period 2. Main sessions not measured, left out of every token figure: 0 in Period 1, 2 in Period 2.",
    );
  });

  test("by the week, a week number is partial when either period's week is", () => {
    const weeks = (partial: boolean) => ({ ...period1, buckets: [{ ...week("2026-11-01", "2026-11-01", partial), outputTokens: 1, runs: 1, notMeasured: 0, amount: unpriced(1) }] });
    const aligned = (first: boolean, second: boolean) => compare.alignedBuckets({ ...byWeek, periods: [weeks(first), weeks(second)] })[0];
    expect(aligned(false, true)).toMatchObject({ label: "Week 1 (partial)", axis: { text: "Week 1", note: "partial" } });
    expect(aligned(false, false)).toMatchObject({ label: "Week 1", axis: { text: "Week 1" } });
  });

  test("the rows sort by each column's value", () => {
    const read: InsightCompare = { ...byDay, sessionsLeftOut: [], periods: [period1, period2], overlaps: [], thresholds: { percent: 5, points: 1 }, measures: [measure({ kind: "no_baseline" }), { ...measure({ kind: "change", amount: -20, scale: "percent", direction: "down", word: "fewer" }), key: "x" as string as ComparedMeasure["key"] }] };
    expect(compare.compareRows(read).map((r: Record<string, unknown>) => [r.key, r.period1, r.period2, r.change])).toEqual([
      ["tokensPerRun", 1000, 800, null],
      ["x", 1000, 800, -20],
    ]);
  });

  test.each([
    ["single", { preset: "30" }, "week", "Last 30 days · by week"],
    ["single", { preset: "all" }, "week", "All time · by week"],
    ["single", { preset: "custom", from: "2026-12-01", to: "2026-12-14" }, "day", "1 Dec to 14 Dec 2026 · by day"],
    ["single", { preset: "7" }, undefined, "Last 7 days"],
    ["compare", { preset: "30" }, "week", "Compare: last 30 days with the 30 before · by week"],
    ["compare", { preset: "7" }, "day", "Compare: last 7 days with 23 Oct to 21 Nov 2026 · by day"],
    ["compare", { preset: "custom", from: "2026-11-22", to: "2026-12-21" }, "day", "Compare: 22 Nov to 21 Dec 2026 with the 30 days before · by day"],
    ["compare", { preset: "all" }, "week", "Compare: all time with 23 Oct to 21 Nov 2026 · by week"],
  ])("the collapsed button in %s says %o by %s as %s", (mode, chosen, by, words) => {
    expect(compare.periodSummary(chosen, mode === "single" ? [] : [period.baselineOf(params(""), today), chosen], today, by)).toBe(words);
  });

  test("the collapsed button names every saved preset by its name, and other days by their dates", () => {
    const saved = (picked: object) => period.periodOfPick(picked, today);
    const words = (picked: object) => compare.periodSummary(saved(picked), [], today, undefined);
    for (const { key, label } of period.presetRanges(today, null)) expect(words({ preset: key })).toBe(label);
    expect(words({ from: "2026-10-01", to: today, quarter: true })).toBe("Q4 2026");
    expect(words({ from: "2026-12-14", to: "2026-12-20" })).toBe("14 Dec to 20 Dec 2026");
    expect(compare.periodSummary(saved({ preset: "last-week" }), [saved({ preset: "two-weeks-ago" }), saved({ preset: "last-week" })], today, undefined)).toBe("Compare: last week with two weeks ago");
  });

  test("the collapsed button names three periods or more in words, and counts them once the names are too long", () => {
    const [week, month, all] = [{ preset: "7" }, { preset: "30" }, { preset: "all" }];
    const custom = { preset: "custom", from: "2025-12-29", to: "2026-01-04" };
    expect(compare.periodSummary(week, [month, week, all], today, "week")).toBe("Compare: last 7 days and all time with last 30 days · by week");
    expect(compare.periodSummary(week, [month, week, custom, all], today, "week")).toBe("Compare: 3 periods with last 30 days · by week");
  });

  test("a baseline of one day, of another length, or not just before Period 2 is named by what it is", () => {
    const custom = (from: string, to: string) => ({ preset: "custom", from, to });
    expect(period.baselineName(custom("2026-12-20", "2026-12-20"), custom("2026-12-21", "2026-12-21"), today)).toBe("the day before");
    expect(period.baselineName(custom("2026-12-10", "2026-12-14"), { preset: "7" }, today)).toBe("10 Dec to 14 Dec 2026");
    expect(period.baselineName(custom("2026-12-07", "2026-12-13"), { preset: "7" }, today)).toBe("7 Dec to 13 Dec 2026");
    expect(period.baselineName({ preset: "all" }, { preset: "7" }, today)).toBe("all time");
  });
});

describe("work mix", () => {
  const tally = (runs: number, issues: number, outputTokens: number | null, share: number | null = null, notMeasured = 0) => ({ runs, notMeasured, issues, outputTokens, totalTokens: outputTokens === null ? null : outputTokens * 40, durationMs: runs * 60_000, notEnded: 0, share, amount: unpriced(runs), amountShare: null });
  const none = tally(0, 0, null);
  const perIssue = (issues: number, median: number | null) => ({ issues, median, q1: median, q3: median, mean: median });
  const read: InsightWorkMix = {
    minSample: 10,
    amount: unpriced(29),
    labelGroup: "area",
    labelGroups: ["area", "theme"],
    taskRuns: tally(25, 6, 9000, 0.9, 1),
    withoutIssue: none,
    pullRequestReviews: { ...tally(4, 3, 1000, 0.1), notInPullRequest: 2 },
    coverage: { labelled: 20, withArea: 20, typed: 22 },
    counted: { severalLabels: 1, severalAreas: 1 },
    labels: [
      { name: null, slot: 2, ...tally(5, 1, 5000, 0.5) },
      { name: "area/dashboard", slot: 0, ...tally(15, 4, 3000, 0.3) },
      { name: "area/docs", slot: 1, ...tally(6, 2, null, null, 6) },
    ],
    types: [
      { name: "feature", slot: 1, ...tally(16, 4, 6000, 0.6), perIssue: perIssue(4, 1200), perIssueAmount: perIssue(0, null) },
      { name: null, slot: 2, ...tally(3, 1, 2000, 0.2), perIssue: perIssue(1, null), perIssueAmount: perIssue(0, null) },
    ],
    areaByType: {
      areas: [{ name: "area/dashboard", slot: 0 }, { name: null, slot: 2 }],
      types: [{ name: "feature", slot: 1 }, { name: null, slot: 2 }],
      cells: [
        { area: "area/dashboard", type: "feature", step: 5, amountStep: null, ...tally(12, 3, 3000, 0.3) },
        { area: null, type: null, step: null, amountStep: null, ...tally(2, 1, null, null, 2) },
      ],
      steps: [600, 1200, 1800, 2400, 3000],
      amountSteps: [],
    },
    issues: [
      { id: "i1", title: "Charts", type: "feature", labels: [], ...tally(5, 1, 5000, 0.5) },
      { id: "i2", title: "Tabs", type: null, labels: ["area/dashboard"], ...tally(2, 1, 3000, 0.3) },
      { id: "i3", title: "Not measured", type: "bug", labels: ["area/docs"], ...tally(1, 1, null, null, 1) },
    ],
    topIssues: { count: 2, share: 0.8 },
    topIssuesByAmount: { count: 0, share: null },
  };

  test("by label: every group is a tile, no area and pull request reviews named and apart, with coverage and what is counted twice in words", () => {
    const m = workMix.labelTokens(read);
    expect(m.tiles.map((t: { label: string; value: number; apart: boolean }) => [t.label, t.value, t.apart])).toEqual([["no area", 5000, true], ["dashboard", 3000, false], ["docs", 0, false], ["pull request review", 1000, true]]);
    expect(m.tiles[1].basis).toBe("30% of all run tokens, 15 runs on 4 issues, 15 min of run time, no amount, 0 of 15 runs priced");
    expect(m.basis).toBe("25 runs on 6 issues: 20 with an area label, 5 without");
    expect(m.note).toBe("1 run not measured");
    expect(m.apartLabel).toBe("Dashed: in no area, or counted apart");
    expect(m.label).toStartWith("area/dashboard used the most output tokens by area, 3k");
    expect(m.remarks.join(" ")).toContain("1 issue with several area labels is counted under each, so the tiles add up to more than the total.");
    expect(m.remarks.join(" ")).toContain("Counted apart: 4 reviews of whole pull requests, with 3 issues on them, 1k tokens, 10%.");
    expect(m.table.rows).toHaveLength(4);
    expect(m.table.rows.find((row: string[]) => row[0] === "area/docs")).toEqual(["area/docs", 6, 6, 2, "not measured", "not measured", "not measured", "6 min", 0, "no amount", "0 of 6 runs priced", "not priced"]);
  });

  test("a label opens the tiles of its own issues, each a link to its page; pull request reviews open none", () => {
    const m = workMix.labelTokens(read);
    expect(m.issuesOf.get("label:area/dashboard").tiles).toMatchObject([{ label: "Tabs", value: 3000, href: "#/issues/i2" }]);
    expect(m.issuesOf.get("label:").tiles.map((t: { label: string }) => t.label)).toEqual(["Charts"]);
    const markup = renderToStaticMarkup(createElement(LabelTiles, { model: m }));
    expect(markup).toMatch(/<g role="button"[^>]*aria-label="dashboard: 3,000/);
    expect(markup).toMatch(/<g role="img"[^>]*aria-label="pull request review: 1,000/);
  });

  test("by type: the median per issue with its issues and runs, and too few to compare in words in its place", () => {
    const m = workMix.typeTokens(read);
    expect(m.items).toEqual([
      { key: "type:feature", label: "Feature", value: 6000, basis: "median 1.2k per issue · 4 issues · 16 runs", tip: "no amount, 0 of 16 runs priced" },
      { key: "type:", label: "no type", value: 2000, basis: "3 runs on 1 issue, too few to compare", tip: "no amount, 0 of 3 runs priced" },
    ]);
    expect(m.basis).toContain("22 with a type, 3 without");
    expect(m.table.rows[1].slice(-4)).toEqual(["too few to compare", "too few to compare", "too few to compare", "too few to compare"]);
  });

  test("by area and type: a cell prints its tokens and runs, one not measured says so and has no strength, and few runs are marked", () => {
    const m = workMix.areaByType(read);
    expect(m.rows.map((r: { label: string }) => r.label)).toEqual(["dashboard", "no area"]);
    expect(m.cells).toMatchObject([{ row: "area/dashboard", column: "feature", text: "3k", note: "12 runs", step: 5, few: false }, { row: "", column: "", text: "not measured", note: "2 runs", step: null, few: true }]);
    expect(m.cells[0].detail).toContain("12 runs on 3 issues");
    expect(m.stepLabels[0]).toBe("up to 600");
  });

  test.each([["tokens", "not measured, or n/m in a narrow cell: none of the cell's runs has its tokens measured."], ["amount", "not priced, or n/p in a narrow cell: none of the cell's runs has a price."]])("by area and type in %s: the note explains a cell without a figure in the cell's own words", (measure, note) => {
    const m = workMix.areaByType(read, measure);
    expect(m.remarks[0]).toBe(note);
    const without = m.cells.filter((cell: { short?: string }) => cell.short !== undefined);
    expect(without.length).toBeGreaterThan(0);
    for (const cell of without) expect(note.startsWith(`${cell.text}, or ${cell.short} `)).toBe(true);
  });

  test("the issues that used the most link to their pages with their share; one not measured is in the table alone", () => {
    const m = workMix.topIssues(read);
    expect(m.items).toMatchObject([{ label: "Charts", value: 5000, href: "#/issues/i1", basis: "50% · Feature · 5 runs" }, { label: "Tabs", href: "#/issues/i2", basis: "30% · no type · 2 runs" }]);
    expect(m.remarks[0]).toBe("These 2 issues hold 80% of all run tokens.");
    expect(m.table.rows.at(-1).slice(0, 2)).toEqual(["Not measured", "Bug"]);
  });

  test("with no runs every card is empty, and with none measured it says that instead of no data", () => {
    const empty: InsightWorkMix = { ...read, taskRuns: none, pullRequestReviews: { ...none, notInPullRequest: 0 }, labels: [], types: [], issues: [], areaByType: { areas: [], types: [], cells: [], steps: [], amountSteps: [] }, coverage: { labelled: 0, withArea: 0, typed: 0 }, topIssues: { count: 0, share: null } };
    for (const model of [workMix.labelTokens, workMix.typeTokens, workMix.areaByType, workMix.topIssues]) {
      expect(model(empty)).toMatchObject({ empty: true, emptyText: undefined });
      expect(model({ ...empty, taskRuns: tally(2, 1, null, null, 2) })).toMatchObject({ empty: true, emptyText: "No run in this period has its tokens measured" });
    }
  });
});

describe("summary", () => {
  const value = (of: Partial<SummaryValue>): SummaryValue => ({
    key: "firstCheckRate",
    name: "First-time pass rate",
    unit: "rate",
    better: "higher",
    basis: { one: "task with a check run", many: "tasks with a check run", few: "too few to compare" },
    period: { value: 0.75, basis: 20, interval: { low: 0.53, high: 0.89 } },
    series: [{ ...day("2026-12-20"), value: null, basis: 0 }, { ...day("2026-12-21"), value: 0.75, basis: 20 }],
    notMeasured: 0,
    baseline: null,
    change: null,
    later: [],
    amount: null,
    ...of,
  });
  const read = (measures: SummaryValue[], baseline: InsightSummary["baseline"] = null): InsightSummary => ({ ...byDay, measures, baseline, later: measures[0]?.later.map(() => ({ from: "2026-10-01", to: "2026-10-31" })) ?? [] });
  const before = { from: "2026-11-01", to: "2026-11-30" };
  const model = (measures: SummaryValue[], baseline?: InsightSummary["baseline"]) => summary.summaryTiles(read(measures, baseline));
  const tiles = (measures: SummaryValue[], baseline?: InsightSummary["baseline"]) => renderToStaticMarkup(createElement(SummaryTiles, { tiles: model(measures, baseline).tiles }));

  test("a tile says its value, its count and its interval, draws its line, and links to the card that explains it", () => {
    const markup = tiles([value({ notMeasured: 2 })]);
    for (const text of ["75%", "on 20 tasks with a check run, 2 not measured", "95% interval 53% to 89%"]) expect(textOf(markup, " ")).toContain(text);
    expect(markup).toContain('href="#/insights/quality?section=first-checks"');
    expect(markup).toContain('aria-label="Dec 21: 75% on 20 tasks with a check run"');
    expect(markup).not.toContain("data-change");
  });

  test("every measure links to a card of a tab", () => {
    for (const card of Object.values(summary.MEASURE_CARD) as string[]) expect(sections.INSIGHT_SECTIONS.some((s: { cards: readonly string[] }) => s.cards.includes(card))).toBe(true);
  });

  test("under the sample floor a tile keeps its value, says few of what it counts and draws no line", () => {
    const markup = tiles([value({ period: { value: 1, basis: 9, interval: { low: 0.7, high: 1 } } })]);
    expect(textOf(markup, " ")).toMatch(/on 9 tasks with a check run\s*,\s*too few to compare/);
    expect(textOf(markup, " ")).toContain("100%");
    expect(markup).not.toContain("data-sparkline");
  });

  test("a tile that counts runs says too few to compare under the sample floor, in the table too", () => {
    const runs = value({ key: "outputTokensPerRun", name: "Median output tokens per run", unit: "tokens", basis: { one: "measured run", many: "measured runs", few: "too few to compare" }, period: { value: 1_200, basis: 3, interval: null } });
    expect(textOf(tiles([runs]), " ")).toMatch(/on 3 measured runs\s*,\s*too few to compare/);
    expect(model([runs]).table.rows[0]).toContain("3 measured runs, too few to compare");
  });

  test("what waits on the user is as of now: no line, no too few to compare and no baseline", () => {
    const waiting = value({ key: "waitingOnHuman", name: "Waiting on you", unit: "count", better: "lower", period: { value: 2, basis: 2, interval: null }, series: null, change: { kind: "no_baseline" } });
    const text = textOf(tiles([waiting], before), " ");
    for (const words of ["Waiting on you", "As of now, whatever the period", "no baseline"]) expect(text).toContain(words);
    expect(text).not.toMatch(/few|the user/);
    expect(tiles([waiting], before)).not.toContain("data-sparkline");
  });

  test("a change says an arrow and a word; a token change has no good or bad tone; too few reads only too few to compare, and overlapping no clear difference", () => {
    const at = (change: SummaryValue["change"], of: Partial<SummaryValue> = {}) => tiles([value({ baseline: { value: 0.4, basis: 12, interval: null }, change, ...of })], before);
    const better = at({ kind: "change", amount: 35, scale: "points", direction: "up", word: "better" });
    expect(better).toContain("octicon-arrow-up");
    expect(better).toContain("tmb-tone-ok");
    for (const words of ["+35 pp", "better", "Period 1: 40% on 12 tasks with a check run"]) expect(textOf(better, " ")).toContain(words);
    const tokens = at({ kind: "change", amount: 60, scale: "percent", direction: "up", word: "more" }, { key: "outputTokensPerRun", unit: "tokens", better: "none" });
    expect(textOf(tokens, " ")).toContain("more");
    expect(tokens).toContain("octicon-arrow-up");
    expect(tokens).not.toMatch(/tmb-tone|tone-text/);
    const uncalled = [[{ kind: "no_clear_difference" }, "no clear difference", "too few to compare"], [{ kind: "too_few", before: 3, after: 20 }, "too few to compare", "no clear difference"]] as const;
    for (const [change, words, otherWords] of uncalled) {
      expect(textOf(at(change), " ").split(words)).toHaveLength(2);
      expect(textOf(at(change), " ")).not.toContain(otherWords);
      expect(at(change)).not.toMatch(/octicon-arrow|tmb-tone/);
    }
  });

  test("the table holds each measure's figures, its change and every point of its line", () => {
    const m = model([value({ baseline: { value: 0.4, basis: 12, interval: null }, change: { kind: "no_clear_difference" } })], before);
    expect(m.table.columns).toEqual(["Measure", "Value", "Rests on", "Not measured", "95% interval", "Period 1", "Period 1 rests on", "Change", "2026-12-20", "2026-12-21"]);
    expect(m.table.rows).toEqual([["First-time pass rate", "75%", "20 tasks with a check run", 0, "53% to 89%", "40%", "12 tasks with a check run", "no clear difference", "not measured", "75%"]]);
    expect(model([value({ period: { value: null, basis: 0, interval: null }, series: [] })]).empty).toBe(true);
  });
});

describe("summary of three periods or more", () => {
  const held = (value: number | null, basis: number) => ({ value, basis, interval: null });
  const passRate: SummaryValue = {
    key: "firstCheckRate", name: "First-time pass rate", unit: "rate", better: "higher", basis: { one: "task", many: "tasks", few: "too few to compare" },
    period: held(0.75, 20), series: null, notMeasured: 0, baseline: held(0.4, 12), change: { kind: "no_clear_difference" }, amount: null,
    later: [{ ...held(0.8, 30), change: { kind: "change", amount: 40, scale: "points", direction: "up", word: "better" } }, { ...held(null, 0), change: { kind: "too_few", before: 12, after: 0 } }],
  };
  const read: InsightSummary = { ...byDay, measures: [passRate], baseline: { from: "2026-11-01", to: "2026-11-30" }, later: [{ from: "2026-10-01", to: "2026-10-31" }, { from: "2026-09-01", to: "2026-09-30" }] };

  test("a tile and the table hold every period by its number, each with its change from Period 1", () => {
    const m = summary.summaryTiles(read);
    const text = textOf(renderToStaticMarkup(createElement(SummaryTiles, { tiles: m.tiles })), " ").replace(/\s+/g, " ");
    for (const words of ["Period 1: 40% on 12 tasks", "Period 3: 80% on 30 tasks +40 pp better", "Period 4: No data on 0 tasks, too few to compare too few to compare"]) expect(text).toContain(words);
    const marks = [...renderToStaticMarkup(createElement(SummaryTiles, { tiles: m.tiles })).matchAll(/data-colour-mark=""[^>]*background:([^"]+)"><\/span>(Period \d)/g)].map(([, colour, name]) => [colour, name]);
    expect(marks).toEqual([[picking.PERIOD_COLOURS[0], "Period 1"], [picking.PERIOD_COLOURS[2], "Period 3"], [picking.PERIOD_COLOURS[3], "Period 4"]]);
    expect(m.subtitle).toStartWith("Period 2, then Period 3, Period 4, each with its change from Period 1");
    expect(m.table.columns.slice(5)).toEqual(["Period 1", "Period 1 rests on", "Period 2 change", "Period 3", "Period 3 rests on", "Period 3 change", "Period 4", "Period 4 rests on", "Period 4 change"]);
    expect(m.table.rows[0].slice(5)).toEqual(["40%", "12 tasks", "no clear difference", "80%", "30 tasks", "+40 pp better", "No data", "0 tasks", "too few to compare"]);
  });
});

describe("the shares by model, family and vendor", () => {
  const part = (name: string | null, runs: number, slot = 0) => ({ name, slot, runs, share: runs / 5, outputTokens: runs * 10, tokenShare: runs / 5, hosts: ["claude-code"] });
  const levels = { models: [part("Opus", 3), part("unknown", 1, 1), part(null, 1, 2)], families: [part("Claude", 4), part(null, 1, 1)], vendors: [part("Anthropic", 4), part(null, 1, 1)] };
  const read = { minSample: 10, runs: 5, notMeasured: 0, sessionsMeasured: 0, sessionsNotMeasured: 0, shares: [{ role: "worker", runs: 5, measured: 5, outputTokens: 50, ...levels }] };
  const scope = { period: { preset: "30" }, filters: { ...filters.NO_FILTERS, vendor: ["Anthropic"], model_id: ["claude-opus-5-6"] }, today: "2026-12-21" };
  const queryOf = (href: string) => new URLSearchParams(href.split("?")[1]);

  test("a model on few runs keeps its bar, a role on too few has none, and past the first five models one bar holds the rest", () => {
    const many = { role: "worker", runs: 28, measured: 9, outputTokens: 280, ...levels, models: [10, 9, 4, 2, 1, 1, 1].map((runs, i) => ({ ...part(`m${i}`, runs), share: runs / 28 })) };
    const of = { ...read, runs: 33, shares: [{ ...read.shares[0]!, role: "curator" }, many] };
    const m = models.modelShares(of, "model", "runs", scope);
    expect(m.roles).toHaveLength(1);
    expect(m.roles[0].items.map(({ label, value, basis }: { label: string; value: number; basis: string }) => [label, value, basis])).toEqual([
      ...[["m0", 10, "36%"], ["m1", 9, "32%"], ["m2", 4, "14%"], ["m3", 2, "7%"], ["m4", 1, "4%"]].map(([name, runs, share]) => [name, runs, `${share} · on claude-code`]),
      ["other", 2, "7% · 2 models"],
    ]);
    expect(m.tooFew.rows).toMatchObject([{ name: "curator", restsOn: "5 runs", link: { name: "Opens these 5 runs in Runs & Gates" } }]);
    expect(m.table.rows).toHaveLength(10);
    const tokens = models.modelShares(of, "model", "tokens", scope);
    expect([tokens.roles.length, tokens.tooFew]).toEqual([2, undefined]);
  });

  test("Model comes first and is the default, which the address leaves out", () => {
    expect(models.SHARE_BY_CHOICES.map(({ label }: { label: string }) => label)).toEqual(["Model", "Family", "Vendor"]);
    for (const [query, by] of [["", "model"], ["share_by=family", "family"], ["share_by=vendor", "vendor"], ["share_by=model_id", "model"]]) expect(models.shareByOf(new URLSearchParams(query))).toBe(by);
    expect(["model", "family", "vendor"].map((by) => models.shareByChange(by).share_by)).toEqual([null, "family", "vendor"]);
  });

  test.each([
    ["model", [["Opus", "Opus"], ["Unknown", "unknown"], ["No model recorded", "~none"]]],
    ["family", [["Claude", "Claude"], ["No model recorded", "~none"]]],
    ["vendor", [["Anthropic", "Anthropic"], ["Not recorded", "~none"]]],
  ])("a part of the share by %s links to its runs by that level and keeps the page's other filters", (by, parts) => {
    const m = models.modelShares(read, by, "runs", scope);
    const items = m.roles[0].items as { label: string; link: { href: string } }[];
    expect(items.map(({ label, link }) => [label, ...queryOf(link.href).getAll(by)])).toEqual(parts);
    for (const { href } of [...items.map(({ link }) => link), ...m.table.rowLinks]) {
      expect(queryOf(href).getAll("role")).toEqual(["worker"]);
      expect(queryOf(href).getAll("model_id")).toEqual(["claude-opus-5-6"]);
      if (by !== "vendor") expect(queryOf(href).getAll("vendor")).toEqual(["Anthropic"]);
    }
    expect(m.table.rows.map((row: unknown[]) => row[1])).toEqual(parts.map(([label]) => label));
  });
});

describe("the spread per run by model ID", () => {
  const spreadOn = (count: number): MeasureSummary => ({ count, notMeasured: 0, median: 500, mean: 600, ...(count < 10 ? { q1: null, q3: null, values: Array(count).fill(500) } : { q1: 300, q3: 900, values: null }), p10: null, p90: null });
  const group = (role: string, name: string, count: number) => ({ role, host: "claude-code", name, runs: count, tasks: count, perRun: { outputTokens: spreadOn(count), totalTokens: spreadOn(count), durationMs: spreadOn(count), amount: { ...spreadOn(0), median: null, mean: null, tally: unpriced(count) } } });
  const readOf = (modelIds: object[]) => ({ minSample: 10, runs: 40, notMeasured: 0, notEnded: 0, amount: unpriced(40), modelIds });

  test("a model on too few runs, and a role with no other, are named in one line and stay in the table", () => {
    const m = models.modelBoxes(readOf([group("curator", "opus", 9), group("worker", "opus", 10), group("worker", "haiku", 1)]), "outputTokens");
    expect(m.sections.map(({ title, rows }: { title: string; rows: { label: string }[] }) => [title, rows.map(({ label }) => label)])).toEqual([["worker runs on claude-code", ["opus"]]]);
    expect(textOf(renderToStaticMarkup(createElement(TooFewLine, m.tooFew)), "")).toBe("Too few runs to compare: opus (curator on claude-code, 9 runs), haiku (worker on claude-code, 1 run)");
    expect(m.table.rows).toHaveLength(3);
  });

  test("with no model on enough runs each is drawn, and nothing is named apart", () => {
    const m = models.modelBoxes(readOf([group("curator", "opus", 9), group("worker", "haiku", 1)]), "durationMs");
    expect(m.sections).toHaveLength(2);
    expect(m.tooFew).toBeUndefined();
  });

  test.each(["outputTokens", "amount", "durationMs"])("the table of %s heads its full IDs Model ID", (measure) => {
    const read = { minSample: 10, runs: 0, notMeasured: 0, notEnded: 0, amount: unpriced(0), modelIds: [] };
    expect(models.modelBoxes(read, measure).table.columns.slice(0, 3)).toEqual(["Role", "Host", "Model ID"]);
  });
});

describe("changes by model", () => {
  const held = (value: number | null, basis: number) => ({ value, basis, interval: null });
  const amount = { before: { ...held(null, 0), tally: unpriced(20) }, after: { ...held(null, 0), tally: unpriced(20) }, change: { kind: "too_few", before: 0, after: 0 } };
  const change = (name: string, after: number, by: number) => ({ host: "claude-code", role: "worker", name, slot: 0, before: held(100, 20), after: held(after, 20), change: { kind: "change", amount: by, scale: "percent", direction: by > 0 ? "up" : "down", word: by > 0 ? "more" : "fewer" }, amount });
  const over = (month: string, changes: object[]) => ({ from: `2026-${month}-01`, to: `2026-${month}-28`, amount: unpriced(20), changes });
  const read = (compared: object[]) => ({ minSample: 10, notMeasured: 0, amount: unpriced(20), baseline: over("08", []), compared });
  const [second, third] = [over("09", [change("opus", 150, 50), change("haiku", 90, -10)]), over("10", [change("opus", 40, -60), change("haiku", 100, 80)])];

  test("two periods keep one bar per model; three have one per model and period, each a plain fill with the period's number and colour", () => {
    const two = models.modelChanges(read([second!]));
    expect(two.sections[0].rows.map(({ label, series }: { label: string; series?: object }) => [label, series])).toEqual([["opus", undefined], ["haiku", undefined]]);
    expect(two.table.columns).toContain("Change");
    expect(two.table.columns.slice(0, 3)).toEqual(["Role", "Host", "Model ID"]);
    const three = models.modelChanges(read([second!, third!]));
    expect(three.sections[0].rows.map(({ label, value }: { label: string; value: number }) => [label, value])).toEqual([["Period 2, opus", 50], ["Period 3, opus", -60], ["Period 2, haiku", -10], ["Period 3, haiku", 80]]);
    expect(three.legend.map(({ series }: { series: { label: string } }) => series.label)).toEqual(["Period 2, 1 Sept to 28 Sept 2026", "Period 3, 1 Oct to 28 Oct 2026"].map((label, i) => (i === 0 ? expect.stringMatching(/^Period 2, 1 Sept? to 28 Sept? 2026$/) : label)));
    expect(three.label).toContain("haiku changed most, in Period 3, ");
    const markup = renderToStaticMarkup(createElement(BarList, { label: "Change", items: three.sections[0].rows, diverging: true }));
    expect([...markup.matchAll(/data-pattern="([\w-]+)"/g)].map((m) => m[1])).toEqual(["solid", "solid"]);
    expect([...markup.matchAll(/--series:([^;"]+)/g)].map((m) => m[1])).toEqual(expect.arrayContaining(picking.PERIOD_COLOURS.slice(1, 3)));
    expect(three.table.rows).toHaveLength(2);
    for (const row of three.table.rows) expect(row).toHaveLength(three.table.columns.length);
    expect(three.table.columns).toContain("Change, Period 3");
    expect(three.table.rows[0]).toContain("\u221260% fewer");
    expect(new Set(three.table.columns).size).toBe(three.table.columns.length);
  });

  test("a model on too few runs says once that they are too few to compare, beside both counts", () => {
    const few = { ...change("opus", 150, 50), after: held(150, 3), change: { kind: "too_few", before: 20, after: 3 } };
    const { sections, table } = models.modelChanges(read([over("09", [few])]));
    expect(sections[0].rows[0]).toMatchObject({ verdict: "too few to compare", basis: "20 and 3 measured runs" });
    expect(table.rows[0]).toContain("too few to compare");
  });
});

describe("tokens by role over time", () => {
  const role = (name: string, slot: number, outputTokens: number, share: number, runs = 1, sessions = 0) => ({ role: name, slot, runs, sessions, outputTokens, share, amount: unpriced(runs, sessions), amountShare: null });
  const buckets = [
    { ...day("2026-12-20"), runs: 2, notMeasured: 1, sessions: 1, models: [], roles: [role("planner", 0, 600, 0.6, 0, 1), role("worker", 2, 400, 0.4, 2)] },
    { ...day("2026-12-21"), runs: 0, notMeasured: 2, models: [] },
  ];
  const read: InsightTokens = { ...tokensRead(buckets), roles: [role("planner", 0, 600, 0.6, 0, 1), role("worker", 2, 400, 0.4, 2)] };

  test("each role is a series with its share in words and a pattern of its own; a bucket with nothing measured is no zero", () => {
    const m: Column & Card = workMix.roleTokens(read, { preset: "7" });
    expect(m.categories[0]).toMatchObject({ values: { planner: 600, worker: 400 }, basis: "column on 2 measured runs and 1 measured main session, too few to compare" });
    expect(m.categories[1]!.notMeasured).toBe(true);
    expect(m.legend!.map((entry) => [entry.series.key, entry.value])).toEqual([["planner", "600, 60%"], ["worker", "400, 40%"]]);
    expect(new Set(m.series.map((s) => seriesLook(s).pattern)).size).toBe(2);
    expect(m.label).toBe("The planner role used the most output tokens in the last 7 days, 600, 60% of every role's.");
    expect(m.table.rows).toEqual([
      ["2026-12-20", "planner", 0, 1, 600, "60%", "no amount", "0 of 1 main session priced", "not priced"],
      ["2026-12-20", "worker", 2, 0, 400, "40%", "no amount", "0 of 2 runs priced", "not priced"],
      ["2026-12-20", "not measured", 1, 0, ...Array(5).fill("not measured")],
      ["2026-12-21", "not measured", 2, 0, ...Array(5).fill("not measured")],
    ]);
  });

  test("past the roles a chart names, the legend sums the rest as other", () => {
    const roles = Array.from({ length: 9 }, (_, i) => role(`role ${i}`, i, 100, 1 / 9));
    const m: Card = workMix.roleTokens({ ...read, roles }, { preset: "7" });
    expect(m.legend).toHaveLength(8);
    expect(m.legend!.at(-1)).toMatchObject({ series: { key: "other" }, value: "200" });
  });

  test("no run is no data, and measured runs of no output say 0", () => {
    const none: Card = workMix.roleTokens(tokensRead([{ ...day("2026-12-21"), runs: 0, notMeasured: 0, models: [] }]), { preset: "7" });
    expect(none).toMatchObject({ empty: true, emptyText: undefined });
    const zero: Card = workMix.roleTokens({ ...tokensRead([{ ...day("2026-12-21"), runs: 1, notMeasured: 0, models: [] }]), roles: [{ ...role("worker", 2, 0, 0), share: null }] }, { preset: "7" });
    expect(zero).toMatchObject({ empty: true, emptyText: "0 output tokens in the last 7 days" });
  });
});

describe("hosts", () => {
  const summaryOf = (s: Partial<MeasureSummary>): MeasureSummary => ({ count: 0, notMeasured: 0, median: null, mean: null, q1: null, q3: null, p10: null, p90: null, values: null, ...s });
  const read: InsightHosts = {
    minSample: 10,
    amount: unpriced(15),
    runs: 15,
    notMeasured: 2,
    notEnded: 15,
    roles: [
      {
        role: "worker",
        runs: 15,
        hosts: [
          { host: "claude-code", slot: 0, runs: 12, share: 0.8, outputTokens: summaryOf({ count: 12, median: 500, mean: 600, q1: 300, q3: 900 }), durationMs: summaryOf({ notMeasured: 12 }), amount: { ...summaryOf({ notMeasured: 12 }), tally: unpriced(12) } },
          { host: null, slot: 2, runs: 3, share: 0.2, outputTokens: summaryOf({ count: 1, notMeasured: 2, median: 70, mean: 70, values: [70] }), durationMs: summaryOf({ notMeasured: 3 }), amount: { ...summaryOf({ notMeasured: 3 }), tally: unpriced(3) } },
        ],
      },
    ],
    firstChecks: [
      { host: "claude-code", slot: 0, passed: 9, tasks: 12, interval: { low: 0.47, high: 0.91 } },
      { host: null, slot: 2, passed: 1, tasks: 2, interval: { low: 0.09, high: 0.91 } },
    ],
    notChecked: 1,
    withoutWorker: 2,
  };

  test("the share of runs names each host, a run with none as No host", () => {
    const m = hosts.hostShares(read);
    expect(m.roles[0].items).toMatchObject([{ label: "claude-code", value: 12, basis: "80%" }, { label: "No host", value: 3, basis: "20%" }]);
    expect(m.roles[0].title).toBe("worker: 15 runs");
    expect(m.table.rows).toEqual([["worker", "claude-code", 12, "80%"], ["worker", "No host", 3, "20%"]]);
  });

  test("tokens per run rest on the measured runs; a host with few is named under the chart, leads nothing and keeps its row in the table", () => {
    const m = hosts.hostBoxes(read, "outputTokens");
    expect(m.sections[0].rows).toMatchObject([{ label: "claude-code", median: 500, q1: 300, q3: 900, basis: "12 measured runs" }]);
    expect(m.sections[0].rows).toHaveLength(1);
    expect(m.tooFew).toEqual({ things: "runs", rows: [{ key: "worker: No host", name: "No host", restsOn: "worker, 1 measured run" }] });
    expect(m.label).toBe("worker: claude-code has the highest median output tokens per run, 500, over 12 measured runs.");
    expect(m).toMatchObject({ basis: "13 measured runs", note: "2 runs not measured" });
    expect(m.table.rows[1]).toEqual(["worker", "No host", 1, 2, "70", "70", "too few to compare", "too few to compare", "too few to compare", "too few to compare", "no amount", "0 of 3 runs priced"]);
  });

  test("a role on too few runs has no bars of its own but a link to its runs, and with every role on too few all are drawn", () => {
    const few = { role: "curator", runs: 6, hosts: [{ ...read.roles[0]!.hosts[0]!, runs: 6, share: 1 }] };
    const scope = { period: { preset: "30" }, filters: filters.NO_FILTERS, today: "2026-12-21" };
    const m = hosts.hostShares({ ...read, roles: [few, ...read.roles] }, scope);
    expect(m.roles.map(({ role }: { role: string }) => role)).toEqual(["worker"]);
    expect(m.table.rows).toHaveLength(3);
    const line = textOf(renderToStaticMarkup(createElement(TooFewLine, m.tooFew)), "");
    expect(line).toBe("Too few runs to compare: curator (6 runs)");
    expect(m.tooFew.rows[0].link.href).toContain("role=curator");
    const alone = hosts.hostShares({ ...read, roles: [few] }, scope);
    expect([alone.roles.length, alone.tooFew]).toEqual([1, undefined]);
  });

  test("a measure no run has is said, and no run at all is no data", () => {
    expect(hosts.hostBoxes(read, "durationMs")).toMatchObject({ empty: true, emptyText: "No run in this period has ended", basis: "0 ended runs" });
    const none = { ...read, runs: 0, notMeasured: 0, notEnded: 0, roles: [], firstChecks: [], notChecked: 0, withoutWorker: 0 };
    for (const m of [hosts.hostShares(none), hosts.hostBoxes(none, "outputTokens"), hosts.hostPassRates(none)]) expect([m.empty, m.emptyText]).toEqual([true, undefined]);
  });

  test("the pass rate is a tile per host with its interval, few tasks too few to compare", () => {
    const m = hosts.hostPassRates(read);
    expect(m.tiles).toEqual([
      { key: "claude-code", title: "claude-code", numerator: 9, denominator: 12, interval: "95% interval 47% to 91%" },
      { key: "No host", title: "No host", numerator: 1, denominator: 2, few: "too few to compare", interval: "95% interval 9% to 91%" },
    ]);
    expect(m.note).toBe("1 task not measured; 2 tasks with no worker run left out");
    expect(m.table.rows).toEqual([["claude-code", 9, 12, "75%", "47% to 91%"], ["No host", 1, 2, "50%", "9% to 91%"]]);
  });
});

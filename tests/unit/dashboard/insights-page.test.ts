// The Insights page's mappings: each read's answer as the props its charts draw, the rows of each
// card's table, the not-measured note and the no-data state, the reads named with the period and filters, the period in words, the
// time zone offset and the repo, and the page's number formats.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComparedMeasure, InsightChecks, InsightCompare, InsightOutcomes, InsightQuality, InsightThroughput, InsightTime, InsightTokens, InsightTools, Spread } from "../../../src/dashboard/web/api/index.ts";
import { textOf } from "./html-text.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// The web's .tsx is imported at run time, as the other dashboard tests do: the root typecheck has no JSX or DOM.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const INSIGHTS = path.join(WEB, "views", "insights");
const format = await import(path.join(INSIGHTS, "format.ts"));
const map = await import(path.join(INSIGHTS, "mappings.ts"));
const reads = await import(path.join(INSIGHTS, "reads.ts"));
const period = await import(path.join(INSIGHTS, "period.ts"));
const filters = await import(path.join(INSIGHTS, "filters.ts"));
const { InsightCard } = await import(path.join(INSIGHTS, "InsightCard.tsx"));
const compare = await import(path.join(INSIGHTS, "compare.ts"));
const { ChangeCell, ComparePickers } = await import(path.join(INSIGHTS, "ComparePeriods.tsx"));
const ui = await import(path.join(WEB, "ui", "index.ts"));
const { BarList, StackedBar } = ui;
const { STATUS } = await import(path.join(WEB, "shared", "status.ts"));

type Column = { series: { key: string; label?: string; kind?: string; word?: string; icon?: unknown; tone?: string; other?: boolean }[]; categories: { key: string; label: string; values: Record<string, number> }[] };
type Card = { label: string; table: { columns: string[]; rows: (string | number)[][] }; note?: string; empty: boolean; legend?: { series: { key: string }; value?: string }[] };
type Items = { items: { key: string; label: string; value: number; marker?: { label: string; value: number } }[] };
type Segments = { segments: { series: { key: string; kind?: string; word?: string; icon?: unknown; tone?: string; label?: string }; value: number }[] };

const spread = (s: Partial<Spread>): Spread => ({ count: 0, p50: null, p95: null, max: null, buckets: [], notMeasured: 0, ...s });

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
});

describe("the reads", () => {
  const none = { role: [], model: [], effort: [] };
  test("each read names the period, the time zone offset, the filters and the chosen repo", () => {
    expect(reads.insightRead("tokens", { period: { preset: "7" }, filters: none }, -480, null)).toBe("insights/tokens?days=7&tz_offset=-480");
    expect(reads.insightRead("checks", { period: { preset: "all" }, filters: none }, 60, "tmb")).toBe("insights/checks?days=all&tz_offset=60&repo=tmb");
    expect(reads.insightRead("time", { period: { preset: "custom", from: "2026-12-01", to: "2026-12-14" }, filters: { role: ["worker", "~none"], model: ["opus"], effort: [] } }, 0, null)).toBe(
      "insights/time?from=2026-12-01&to=2026-12-14&tz_offset=0&role=worker&role=%7Enone&model=opus",
    );
  });
});

describe("the period", () => {
  const today = "2026-12-21";
  const at = (query: string) => period.periodOf(new URLSearchParams(query), today);

  test("the presets are data, in the order the page offers them", () => {
    expect(period.PERIOD_CHOICES.map((c: { label: string }) => c.label)).toEqual(["Last 7 Days", "Last 30 Days", "Last 90 Days", "All Time", "Custom Dates"]);
  });

  test("an address with days=7, 30 or 90 keeps that range, all is All Time, and anything else is the last 30 days", () => {
    expect(at("days=7")).toEqual({ preset: "7" });
    expect(at("days=30")).toEqual({ preset: "30" });
    expect(at("days=90")).toEqual({ preset: "90" });
    expect(at("days=all")).toEqual({ preset: "all" });
    expect(at("")).toEqual({ preset: "30" });
    expect(at("days=14")).toEqual({ preset: "30" });
    expect(at("days=custom")).toEqual({ preset: "30" });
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
  test("the address's role, model and effort are the filters, each value a parameter of the reads", () => {
    const chosen = filters.filtersOf(new URLSearchParams("role=worker&role=reviewer&model=~none&effort=high"));
    expect(chosen).toEqual({ role: ["worker", "reviewer"], model: ["~none"], effort: ["high"] });
    expect(filters.activeFilterCount(chosen)).toBe(4);
    expect(filters.filterWords(chosen)).toEqual(["Role: worker", "Role: reviewer", "Model: No model recorded", "Effort: high"]);
    expect(filters.clearFilterChanges()).toEqual({ role: null, model: null, effort: null });
  });

  test("a menu's options are the read's values with their run counts, null as the no-value option", () => {
    const field = filters.FILTER_FIELDS.find((f: { key: string }) => f.key === "model");
    const options = filters.optionsOf(field, { role: [], model: [{ value: "opus", runs: 3 }, { value: null, runs: 1 }], effort: [] });
    expect(options).toEqual([
      { value: "opus", name: "opus", count: 3 },
      { value: "~none", name: "No model recorded", count: 1 },
    ]);
  });
});

const days = (...rows: Array<{ day: string; models: InsightTokens["days"][number]["models"]; mainModels?: InsightTokens["days"][number]["mainModels"] }>) => rows.map((d) => ({ ...d, mainModels: d.mainModels ?? [] }));
const tokens = (model: string, input: number, output: number) => ({ model, input, output, cacheRead: 5, cacheWrite: 1 });

describe("tokens per day", () => {
  test("one stacked series per model, input plus output, each day a column; the table holds every model's row", () => {
    const read: InsightTokens = { days: days({ day: "2026-12-20", models: [tokens("opus", 100, 50), tokens("haiku", 10, 1)] }, { day: "2026-12-21", models: [] }), notMeasured: 2, mainNotMeasured: 0, mainMeasured: 0, sessionsInScope: true };
    const m: Column & Card = map.tokensChart(read, { preset: "30" });
    expect(m.series.map((s) => s.label)).toEqual(["Runs · opus", "Runs · haiku"]);
    expect(m.categories).toEqual([
      { key: "2026-12-20", label: "Dec 20", values: { "run:opus": 156, "run:haiku": 17 } },
      { key: "2026-12-21", label: "Dec 21", values: {} },
    ]);
    expect(m.table.rows).toEqual([
      ["2026-12-20", "Runs", "opus", 100, 50, 5, 1, 156],
      ["2026-12-20", "Runs", "haiku", 10, 1, 5, 1, 17],
    ]);
    expect(m.note).toBe("2 runs not measured");
    expect(m.empty).toBe(false);
    expect(m.label).toContain("173 tokens in the last 30 days, most on Dec 20");
    expect(m.legend!.map((l) => l.value)).toEqual(["156", "17"]);
  });

  test("main sessions retain their role and model, with separate missing counts and scope notes", () => {
    const read: InsightTokens = {
      days: days({ day: "2026-12-21", models: [tokens("opus", 10, 2)], mainModels: [{ ...tokens("opus", 20, 3), role: "planner" }] }),
      notMeasured: 2, mainNotMeasured: 1, mainMeasured: 1, sessionsInScope: false,
    };
    const chart: Column & Card = map.tokensChart(read, { preset: "7" });
    expect(chart.series.map((s) => s.label)).toEqual(["Runs · opus", "Main session · planner · opus"]);
    expect(chart.categories[0]!.values).toEqual({ "run:opus": 18, "main:planner:opus": 29 });
    expect(chart.note).toContain("2 runs not measured 1 main sessions not measured");
    expect(chart.note).toContain("sessions have no repo or effort");
    expect(chart.table.rows[1]).toEqual(["2026-12-21", "Main session · planner", "opus", 20, 3, 5, 1, 29]);
  });

  test("past the top models the rest is one other series in the neutral grey", () => {
    const read: InsightTokens = { days: days({ day: "2026-12-21", models: ["a", "b", "c", "d", "e"].map((model, i) => tokens(model, 100 - i, 0)) }), notMeasured: 0, mainNotMeasured: 0, mainMeasured: 0, sessionsInScope: true };
    const m: Column & Card = map.tokensChart(read, { preset: "7" });
    expect(m.series.map((s) => [s.label, s.other ?? false])).toEqual([["Runs · a", false], ["Runs · b", false], ["Runs · c", false], ["Other run models", true]]);
    expect(m.categories[0]!.values).toEqual({ "run:a": 106, "run:b": 105, "run:c": 104, "other-runs": 103 + 102 });
  });

  test("a range with no tokens is empty, with no note when nothing went unmeasured", () => {
    const m: Card = map.tokensChart({ days: days({ day: "2026-12-21", models: [] }), notMeasured: 0, mainNotMeasured: 0, mainMeasured: 0, sessionsInScope: true }, { preset: "7" });
    expect(m.empty).toBe(true);
    expect(m.note).toBeUndefined();
  });
});

describe("throughput", () => {
  test("closed tasks per day as one plain series, 0 kept for a day with none", () => {
    const read: InsightThroughput = { days: [{ day: "2026-12-20", closed: 3 }, { day: "2026-12-21", closed: 0 }], notMeasured: 0 };
    const m: Column & Card = map.throughputChart(read, { preset: "7" });
    expect(m.series).toEqual([{ key: "closed", label: "closed tasks" }]);
    expect(m.categories.map((c) => c.values)).toEqual([{ closed: 3 }, { closed: 0 }]);
    expect(m.table.rows).toEqual([["2026-12-20", 3], ["2026-12-21", 0]]);
    expect(m.label).toBe("3 tasks closed in the last 7 days, most on Dec 20 with 3.");
    expect(map.throughputChart({ days: [{ day: "2026-12-21", closed: 0 }], notMeasured: 0 }, { preset: "7" }).empty).toBe(true);
  });
});

describe("tools", () => {
  test("the top tools, then other with how many tools it sums", () => {
    const read: InsightTools = { tools: [{ tool: "Bash", calls: 7 }, { tool: "Read", calls: 3 }], other: { tools: 4, calls: 5 }, notMeasured: 3 };
    const m: Items & Card = map.toolsChart(read);
    expect(m.items.map((i) => [i.label, i.value])).toEqual([["Bash", 7], ["Read", 3], ["other (4 tools)", 5]]);
    expect(m.table.rows).toEqual([["Bash", 7], ["Read", 3], ["other (4 tools)", 5]]);
    expect(m.note).toBe("3 not measured");
    expect(m.label).toBe("Bash was called most, 7 of 15 calls.");
  });

  test("no other row when the top tools are every tool, and empty with no calls", () => {
    expect(map.toolsChart({ tools: [{ tool: "Bash", calls: 1 }], other: { tools: 0, calls: 0 }, notMeasured: 0 }).items).toHaveLength(1);
    expect(map.toolsChart({ tools: [], other: { tools: 0, calls: 0 }, notMeasured: 4 }).empty).toBe(true);
  });
});

const time: InsightTime = {
  roles: [
    {
      role: "reviewer",
      runs: 1,
      durationMs: spread({ count: 1, p50: 60_000, p95: 60_000, max: 60_000, buckets: [{ from: 60_000, to: 60_000, count: 1 }] }),
      toolCalls: spread({ count: 1, p50: 2, p95: 2, max: 2 }),
      outputTokens: spread({ notMeasured: 1 }),
      cacheHitShare: spread({ notMeasured: 1 }),
    },
    {
      role: "worker",
      runs: 3,
      durationMs: spread({ count: 2, p50: 300_000, p95: 900_000, max: 900_000, buckets: [{ from: 300_000, to: 600_000, count: 1 }, { from: 600_000, to: 900_000, count: 1 }], notMeasured: 1 }),
      toolCalls: spread({ count: 2, p50: 4, p95: 10, max: 10, notMeasured: 1 }),
      outputTokens: spread({ count: 2, p50: 50, p95: 1_500_000, max: 1_500_000, notMeasured: 1 }),
      cacheHitShare: spread({ count: 2, p50: 0, p95: 0.6, max: 0.6, notMeasured: 1 }),
    },
  ],
  notMeasured: 3,
};

describe("time per role", () => {
  test("a role's duration histogram takes the read's buckets, p50, p95 and max, and its not-measured runs", () => {
    const m = map.durationHistogram(time.roles[1]!);
    expect([m.p50, m.p95, m.max]).toEqual([300_000, 900_000, 900_000]);
    expect(m.buckets).toBe(time.roles[1]!.durationMs.buckets);
    expect(m.table.rows).toEqual([["5 min", "10 min", 1], ["10 min", "15 min", 1]]);
    expect(m.note).toBe("1 not measured");
    expect(m.label).toBe("worker runs took 5 min at the median, 15 min at p95 and 15 min at most, over 2 runs.");
  });

  test("a role with no duration is empty, never a zero", () => {
    const m = map.durationHistogram({ ...time.roles[0]!, durationMs: spread({ notMeasured: 2 }) });
    expect(m.empty).toBe(true);
    expect(m.note).toBe("2 not measured");
  });

  test("each measure is one bar per role that has it: p95 with the p50 marked, the roles without it counted as not measured", () => {
    const calls: Items & Card = map.roleMeasureBars(time, "toolCalls", format.exactCount);
    expect(calls.items).toEqual([
      { key: "reviewer", label: "reviewer", value: 2, marker: { label: "p50", value: 2 } },
      { key: "worker", label: "worker", value: 10, marker: { label: "p50", value: 4 } },
    ]);
    expect(calls.note).toBe("1 not measured");
    const output: Items & Card = map.roleMeasureBars(time, "outputTokens", format.shortCount);
    expect(output.items.map((i) => i.key)).toEqual(["worker"]);
    expect(output.note).toBe("2 not measured");
    expect(output.table.rows).toEqual([["worker", 2, "50", "1.5M", "1.5M"]]);
    const share: Items & Card = map.roleMeasureBars(time, "cacheHitShare", format.percentWords);
    expect(share.label).toBe("worker runs have the highest p95 cache-hit share, 60%, with a p50 of 0%.");
  });

  test("no roles leaves the duration card empty", () => {
    expect(map.noRoleDurations({ roles: [], notMeasured: 0 })).toMatchObject({ empty: true, note: undefined });
  });
});

const quality: InsightQuality = {
  firstPassRate: 1 / 3,
  reviewed: 3,
  passedFirst: 1,
  checkPassRate: 0.5,
  checkRuns: 2,
  checksPassed: 1,
  verdicts: { pass: 2, fail: 4 },
  attempts: [
    { kind: "feature", id: "f1", name: "charts", attempts: 3, passed: true },
    { kind: "task", id: "t1", name: "Passes first", attempts: 1, passed: true },
    { kind: "task", id: "t2", name: "Fails once", attempts: 1, passed: false },
  ],
  notMeasured: 1,
};

describe("quality", () => {
  test("the two rates as numerator and denominator, each in the table, not measured with nothing to rate", () => {
    const m = map.qualityRates(quality);
    expect(m.firstPass).toEqual({ numerator: 1, denominator: 3 });
    expect(m.checks).toEqual({ numerator: 1, denominator: 2 });
    expect(m.table.rows).toEqual([["First-pass rate", 1, 3, "33%"], ["Check pass rate", 1, 2, "50%"]]);
    expect(m.note).toBe("1 not measured");
    const none = map.qualityRates({ ...quality, firstPassRate: null, reviewed: 0, passedFirst: 0, checkPassRate: null, checkRuns: 0, checksPassed: 0 });
    expect(none.empty).toBe(true);
    expect(none.label).toBe("First-pass rate not measured; check pass rate not measured.");
  });

  test("the verdict mix is pass and fail as status series with the Badge's icon and word", () => {
    const m: Segments & Card = map.verdictMix(quality);
    expect(m.segments.map((s) => [s.series.kind, s.series.word, s.series.icon, s.series.tone, s.value])).toEqual([
      ["status", "pass", STATUS.pass.icon, "ok", 2],
      ["status", "fail", STATUS.fail.icon, "bad", 4],
    ]);
    expect(m.label).toBe("2 of 6 reviews passed and 4 failed.");
    expect(map.verdictMix({ ...quality, verdicts: { pass: 0, fail: 0 } }).empty).toBe(true);
  });

  test("reviews until the first pass, one bar per reviewed thing, the ones not passed said so", () => {
    const m: Items & Card = map.reviewAttempts(quality);
    expect(m.items.map((i) => [i.key, i.label, i.value])).toEqual([["feature:f1", "charts", 3], ["task:t1", "Passes first", 1], ["task:t2", "Fails once (no pass yet)", 1]]);
    expect(m.table.rows).toEqual([["feature branch", "charts", 3, "yes"], ["task", "Passes first", 1, "yes"], ["task", "Fails once", 1, "no"]]);
    expect(m.label).toBe("1 of 3 reviewed branches and tasks passed on the first review.");
  });
});

const none = { failed: 0, max_turns: 0, canceled: 0, escalated: 0, stuck: 0, not_started: 0 };
const outcomes: InsightOutcomes = {
  causes: ["failed", "max_turns", "canceled", "escalated", "stuck", "not_started"],
  days: [
    { day: "2026-12-20", finished: 1, stopped: 2, stopCauses: { ...none, max_turns: 1, failed: 1 } },
    { day: "2026-12-21", finished: 2, stopped: 0, stopCauses: none },
  ],
  notMeasured: 1,
  stopCauseNotMeasured: 0,
};

describe("outcomes", () => {
  test("runs per day stacked as finished and stopped, each a status series with its icon and word", () => {
    const m: Column & Card = map.outcomesPerDay(outcomes, { preset: "7" });
    expect(m.series.map((s) => [s.kind, s.word, s.icon])).toEqual([["status", "finished", STATUS.finished.icon], ["status", "stopped", STATUS.stopped.icon]]);
    expect(m.categories.map((c) => c.values)).toEqual([{ finished: 1, stopped: 2 }, { finished: 2, stopped: 0 }]);
    expect(m.table.rows).toEqual([["2026-12-20", 1, 2], ["2026-12-21", 2, 0]]);
    expect(m.note).toBe("1 not measured");
  });

  test("the stop causes summed over the range, failed in its status look, the others in words", () => {
    const m: Segments & Card = map.stopCauses({ ...outcomes, stopCauseNotMeasured: 2 });
    expect(m.segments.map((s) => [s.series.key, s.series.kind ?? "ordinary", s.series.word ?? s.series.label, s.value])).toEqual([
      ["failed", "status", "failed", 1],
      ["max_turns", "ordinary", "max turns", 1],
    ]);
    expect(m.segments[0]!.series.icon).toBe(STATUS.failed.icon);
    expect(m.table.rows).toEqual([["failed", 1], ["max turns", 1], ["canceled", 0], ["escalated", 0], ["stuck", 0], ["not started", 0]]);
    expect(m.note).toBe("2 not measured");
  });

  test("one run of each of the six causes draws six different patterns, failed keeping its status tone, icon and word", () => {
    const each = { failed: 1, max_turns: 1, canceled: 1, escalated: 1, stuck: 1, not_started: 1 };
    const m: Segments & Card = map.stopCauses({ ...outcomes, days: [{ day: "2026-12-20", finished: 0, stopped: 6, stopCauses: each }] });
    expect(m.segments).toHaveLength(6);
    const markup = renderToStaticMarkup(createElement(StackedBar, { label: m.label, segments: m.segments }));
    const segmentPatterns = [...markup.matchAll(/data-pattern="([^"]+)"/g)].map((p) => p[1]).slice(0, 6);
    const swatches = [...markup.matchAll(/data-swatch="([^"]+)"/g)].map((p) => p[1]);
    expect(new Set(segmentPatterns).size).toBe(6);
    expect(swatches).toEqual(segmentPatterns);
    const iconPath = /<path d="([^"]+)"/.exec(renderToStaticMarkup(createElement(STATUS.failed.icon, { size: 12 })))![1]!;
    expect(markup).toMatch(new RegExp(`data-segment="failed"[^]*?tmb-tone-${STATUS.failed.tone}[^]*?${iconPath.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^]*?>${STATUS.failed.word}<`));
    expect(m.segments[0]!.series.tone).toBe(STATUS.failed.tone);
  });
});

describe("checks", () => {
  test("one bar per command, p95 with the p50 marked, the full command in the table", () => {
    const read: InsightChecks = { commands: [{ command: "bun test tests/unit/dashboard tests/integration/dashboard", runs: 2, p50Ms: 20_000, p95Ms: 30_000 }], notMeasured: 1 };
    const m: Items & Card = map.slowestChecks(read);
    expect(m.items).toEqual([{ key: read.commands[0]!.command, label: read.commands[0]!.command, value: 30_000, marker: { label: "p50", value: 20_000 } }]);
    expect(m.table.rows).toEqual([[read.commands[0]!.command, 2, "20 s", "30 s"]]);
    expect(m.note).toBe("1 not measured");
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
    expect(markup).toMatch(/<button[^>]*>.*Retry<\/button>/);
    expect(textOf(markup)).not.toContain("the chart");
  });

  test("no rows says there is no data in the period, with the not-measured count", () => {
    const markup = card({ data: { tools: [], other: { tools: 0, calls: 0 }, notMeasured: 4 } }, "7");
    expect(textOf(markup)).toContain("No data in the last 7 days");
    expect(textOf(markup)).toContain("4 not measured");
    expect(textOf(markup)).not.toContain("the chart");
  });

  test("rows draw the chart with the not-measured note", () => {
    const markup = card({ data: { tools: [{ tool: "Bash", calls: 2 }], other: { tools: 0, calls: 0 }, notMeasured: 3 } });
    expect(textOf(markup)).toContain("the chart");
    expect(textOf(markup)).toContain("3 not measured");
    expect(markup).toContain("data-chart-card");
  });

  const noTools = { data: { tools: [], other: { tools: 0, calls: 0 }, notMeasured: 0 } };
  const someTools = { data: { tools: [{ tool: "Bash", calls: 2 }], other: { tools: 0, calls: 0 }, notMeasured: 0 } };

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

  test("the address names the mode: Compare Periods only with compare=1, the single period otherwise", () => {
    expect(compare.modeOf(params(""))).toBe("single");
    expect(compare.modeOf(params("days=7"))).toBe("single");
    expect(compare.modeOf(params("compare=1&days=7"))).toBe("compare");
    expect(compare.modeChanges("compare")).toEqual({ compare: "1" });
    expect(compare.modeChanges("single")).toEqual({ compare: null, p1_days: null, p1_from: null, p1_to: null });
  });

  test("Period 1 has its own names in the address, the 30 days before the last 30 when it names none, and Period 2 keeps today's names", () => {
    expect(compare.baselineOf(params("compare=1"), today)).toEqual({ preset: "custom", from: "2026-10-23", to: "2026-11-21" });
    expect(compare.baselineOf(params("compare=1&p1_days=90&days=7"), today)).toEqual({ preset: "90" });
    expect(compare.baselineOf(params("compare=1&p1_from=2026-11-01&p1_to=2026-11-30"), today)).toEqual({ preset: "custom", from: "2026-11-01", to: "2026-11-30" });
    expect(compare.baselineOf(params("compare=1&p1_from=2026-11-30&p1_to=2026-11-01"), today)).toEqual({ preset: "custom", from: "2026-10-23", to: "2026-11-21" });
    expect(period.periodOf(params("compare=1&p1_days=90&days=7"), today)).toEqual({ preset: "7" });
    expect(period.periodChanges({ preset: "7" }, period.BASELINE_NAMES)).toEqual({ p1_days: "7", p1_from: null, p1_to: null });
  });

  test("Swap puts each period in the other's place", () => {
    expect(compare.swapChanges({ preset: "custom", from: "2026-11-01", to: "2026-11-30" }, { preset: "7" })).toEqual({
      p1_days: "7",
      p1_from: null,
      p1_to: null,
      days: null,
      from: "2026-11-01",
      to: "2026-11-30",
    });
  });

  test("the compare read takes both periods, the time zone offset, the filters and the repo", () => {
    expect(compare.compareRead({ preset: "custom", from: "2026-11-01", to: "2026-11-30" }, { preset: "30" }, { role: ["worker"], model: [], effort: [] }, 60, "tmb")).toBe(
      "insights/compare?days=30&p1_from=2026-11-01&p1_to=2026-11-30&tz_offset=60&role=worker&repo=tmb",
    );
    expect(compare.compareRead({ preset: "all" }, { preset: "7" }, none, 0, null)).toBe("insights/compare?days=7&p1_days=all&tz_offset=0");
  });

  test("a change reads as its signed amount and its word, in % or percentage points; no baseline and no data in words", () => {
    expect(compare.changeLook({ kind: "change", amount: 12.345, scale: "percent", direction: "up", word: "worse" })).toEqual({ amount: "+12.3%", word: "worse", arrow: "up" });
    expect(compare.changeLook({ kind: "change", amount: -50, scale: "points", direction: "down", word: "worse" })).toEqual({ amount: "\u221250 pp", word: "worse", arrow: "down" });
    expect(compare.changeLook({ kind: "change", amount: 0, scale: "percent", direction: "flat", word: "about the same" })).toEqual({ amount: "0%", word: "about the same", arrow: "flat" });
    expect(compare.changeLook({ kind: "no_baseline" })).toEqual({ amount: "", word: "no baseline", arrow: "none" });
    expect(compare.changeLook({ kind: "no_data" })).toEqual({ amount: "", word: "no data in Period 2", arrow: "none" });
  });

  const measure = (change: ComparedMeasure["change"]): ComparedMeasure => ({
    key: "tokensPerRun",
    name: "Tokens per run",
    unit: "tokens",
    better: "lower",
    basis: { one: "measured run", many: "measured runs" },
    period1: { value: 1000, basis: 4 },
    period2: { value: 800, basis: 1 },
    change,
  });

  test("each change shows an arrow icon, the signed number and the word, never colour alone", () => {
    const better = textOf(renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "change", amount: -20, scale: "percent", direction: "down", word: "better" }) })));
    expect(better).toContain("\u221220%");
    expect(better).toContain("better");
    const markup = renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "change", amount: -20, scale: "percent", direction: "down", word: "better" }) }));
    expect(markup).toContain("octicon-arrow-down");
    expect(markup).toContain('data-change="better"');
    const worse = renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "change", amount: 20, scale: "percent", direction: "up", word: "worse" }) }));
    expect(worse).toContain("octicon-arrow-up");
    expect(textOf(worse)).toContain("worse");
    const same = renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "change", amount: 0, scale: "percent", direction: "flat", word: "about the same" }) }));
    expect(same).toContain("octicon-dash");
    expect(textOf(same)).toContain("about the same");
    const noBaseline = renderToStaticMarkup(createElement(ChangeCell, { measure: measure({ kind: "no_baseline" }) }));
    expect(textOf(noBaseline)).toContain("no baseline");
    expect(noBaseline).toContain("<svg");
  });

  test("values read in their unit, with what they rest on", () => {
    expect(compare.valueWords(null, "tokens")).toBe("No data");
    expect(compare.valueWords(1_234_567, "tokens")).toBe("1.2M");
    expect(compare.valueWords(0.625, "rate")).toBe("62.5%");
    expect(compare.valueWords(300_000, "duration")).toBe("5 min");
    expect(compare.valueWords(7, "count")).toBe("7");
    expect(compare.valueWords(22 / 3, "count")).toBe("7.3");
    expect(compare.basisWords(1, { one: "measured run", many: "measured runs" })).toBe("1 measured run");
    expect(compare.basisWords(12, { one: "measured run", many: "measured runs" })).toBe("12 measured runs");
    expect(compare.betterWords({ better: "lower" })).toBe("Lower is better");
    expect(compare.betterWords({ better: "none" })).toBe("Neither way is better");
  });

  const period1 = { from: "2026-11-01", to: "2026-11-03", hasData: true, tokensPerDay: [{ day: "2026-11-01", tokens: 10 }, { day: "2026-11-02", tokens: 20 }, { day: "2026-11-03", tokens: 30 }] };
  const period2 = { from: "2026-12-01", to: "2026-12-02", hasData: false, tokensPerDay: [{ day: "2026-12-01", tokens: 0 }, { day: "2026-12-02", tokens: 0 }] };

  test("periods that share days say so, naming the days; a period with no data says so in words", () => {
    expect(compare.overlapWords({ overlap: null })).toBeNull();
    expect(compare.overlapWords({ overlap: { from: "2026-12-08", to: "2026-12-10" } })).toBe("The two periods overlap: they share 3 days, 8 Dec to 10 Dec 2026. What happened on those days counts in both.");
    expect(compare.noDataWords({ period1, period2 })).toEqual(["Period 2, 1 Dec to 2 Dec 2026, has no data under these filters."]);
  });

  test("the chart aligns both periods by day number, Period 1 solid and Period 2 hatched, each named with its days in the legend", () => {
    expect(compare.daySeries({ period1, period2 }).map((s: { label: string }) => s.label)).toEqual(["Period 1 (baseline), 1 Nov to 3 Nov 2026", "Period 2, 1 Dec to 2 Dec 2026"]);
    expect(compare.dayAligned({ period1, period2 })).toEqual([
      { key: "day-1", label: "Day 1", values: { period1: 10, period2: 0 } },
      { key: "day-2", label: "Day 2", values: { period1: 20, period2: 0 } },
      { key: "day-3", label: "Day 3", values: { period1: 30, period2: undefined } },
    ]);
    expect(compare.dayTable({ period1, period2 }).rows[2]).toEqual([3, "2026-11-03", 30, "", ""]);
    const { Legend, seriesLook } = ui;
    const legend = renderToStaticMarkup(createElement(Legend, { entries: compare.daySeries({ period1, period2 }).map((series: unknown) => ({ series })) }));
    expect(legend).toContain('data-swatch="solid"');
    expect(legend).toContain('data-swatch="hatch"');
    expect(seriesLook(compare.daySeries({ period1, period2 })[1], 1).pattern).toBe("hatch");
  });

  test("the rows sort by each column's value", () => {
    const read: InsightCompare = { period1, period2, overlap: null, thresholds: { percent: 5, points: 1 }, measures: [measure({ kind: "no_baseline" }), { ...measure({ kind: "change", amount: -20, scale: "percent", direction: "down", word: "better" }), key: "x" }] };
    expect(compare.compareRows(read).map((r: Record<string, unknown>) => [r.key, r.period1, r.period2, r.change])).toEqual([
      ["tokensPerRun", 1000, 800, null],
      ["x", 1000, 800, -20],
    ]);
  });

  test("the pickers: Period 1 (baseline) and Period 2, each with presets and Custom Dates under its own names, and a Swap button", () => {
    const markup = renderToStaticMarkup(createElement(ComparePickers, { scope: { period: { preset: "30" }, filters: none, today }, period1: { preset: "custom", from: "2026-10-23", to: "2026-11-21" } }));
    const text = textOf(markup);
    expect(text).toContain("Period 1 (baseline)");
    expect(text).toContain("Period 2");
    expect(text).toContain("Swap periods");
    expect(markup).toContain('aria-label="Period 1 (baseline)"');
    expect(markup).toContain('aria-label="Period 2"');
    expect(markup).toContain('name="p1_from"');
    expect(markup).toContain('value="2026-10-23"');
  });
});

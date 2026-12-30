// The Insights page's numbers (dashboard-charts-design, "Server"): nearest-rank percentiles, the
// histogram buckets, the period's days and its parser, the filters, and the top tools, computed in one place on the server.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { canStandUnder, checkGranularity, placeAt, type DimensionValues, type InsightDimension, type InsightFilters, ModelList, NO_MODEL_LEVELS, NO_FILTERS, bootstrapInterval, byVersion, clearChange, type PromptRun, promptVersionsOf, wilsonInterval, backlogOf, issuesChangedIn, CHANGE_THRESHOLDS, heatStepOf, heatSteps, labelGroupOf, TOP_ISSUES, type LabelledIssue, workMixOf, type WorkRun, COMPARE_MEASURES, SUMMARY_MEASURES, burnUpOf, closesPerDayOf, meanValue, roleTokensOf, runHoursOf, totalValue, daysBetween, defaultGranularity, durationSpreadOf, FILTER_NONE, measureChange, highPercentile, MIN_SAMPLE, modelChangesOf, type ModelRun, modelsMixOf, PERCENTILE_FLOOR, slotsOf, OUTLIER_FENCE, OUTLIER_LIST_LIMIT, parseBaselinePeriod, periodOverlap, HISTOGRAM_BUCKETS, histogram, isSetupFailure, listed, parseFilters, parseGranularity, parsePeriod, passesFilters, PeriodError, percentile, sessionPassesFilters, sessionsLeftOut, spreadOf, summaryOf, timeBuckets, topWithOther, upperFarFence, WEEK_DEFAULT_OVER_DAYS } from "../../../src/dashboard/record/insights.ts";
import type { HeldAmount } from "../../../src/dashboard/record/amounts.ts";
import { unpriced } from "./usage-amounts.ts";

setDefaultTimeout(30_000);

describe("percentile, by nearest rank", () => {
  test("an empty list has none", () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([], 95)).toBeNull();
  });

  test("one value is every percentile", () => {
    expect(percentile([7], 50)).toBe(7);
    expect(percentile([7], 95)).toBe(7);
  });

  test("an even count takes the lower middle value, never an average", () => {
    expect(percentile([4, 1, 3, 2], 50)).toBe(2);
    expect(percentile([10, 20], 50)).toBe(10);
    expect(percentile([10, 20], 95)).toBe(20);
  });

  test("ties: the value that occurred", () => {
    expect(percentile([5, 5, 5, 9], 50)).toBe(5);
    expect(percentile([5, 5, 5, 9], 95)).toBe(9);
  });

  test("p95 of twenty values is the nineteenth", () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(values, 95)).toBe(19);
  });
});

describe("histogram", () => {
  test("an empty list has no buckets", () => {
    expect(histogram([])).toEqual([]);
  });

  test("one value, or ties only, fill one bucket", () => {
    expect(histogram([3])).toEqual([{ from: 3, to: 3, count: 1 }]);
    expect(histogram([3, 3, 3])).toEqual([{ from: 3, to: 3, count: 3 }]);
  });

  test("equal-width buckets from the smallest to the largest, the largest in the last", () => {
    const buckets = histogram([0, 1, 5, 10, 10]);
    expect(buckets).toHaveLength(HISTOGRAM_BUCKETS);
    expect(buckets[0]).toEqual({ from: 0, to: 1, count: 1 });
    expect(buckets[1]).toEqual({ from: 1, to: 2, count: 1 });
    expect(buckets[5]).toEqual({ from: 5, to: 6, count: 1 });
    expect(buckets[HISTOGRAM_BUCKETS - 1]).toEqual({ from: 9, to: 10, count: 2 });
    expect(buckets.reduce((n, b) => n + b.count, 0)).toBe(5);
  });
});

describe("spreadOf", () => {
  test("an empty list: no percentiles, no buckets, and the not-measured count kept", () => {
    expect(spreadOf([], 4)).toEqual({ count: 0, p50: null, p95: null, max: null, buckets: [], notMeasured: 4 });
  });

  test("an even count with ties: p50 and max from the values only", () => {
    const spread = spreadOf([2, 2, 8, 4], 1);
    expect(spread).toMatchObject({ count: 4, p50: 2, p95: null, max: 8, notMeasured: 1 });
    expect(spread.buckets.reduce((n, b) => n + b.count, 0)).toBe(4);
  });
});

describe("the percentile floor", () => {
  const upTo = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

  test("a 90th or 95th percentile exists only from 20 rows; the median does under them too", () => {
    expect(PERCENTILE_FLOOR).toBe(20);
    expect([highPercentile(upTo(19), 90), highPercentile(upTo(19), 95)]).toEqual([null, null]);
    expect([highPercentile(upTo(20), 90), highPercentile(upTo(20), 95)]).toEqual([18, 19]);
    expect(spreadOf(upTo(19), 0)).toMatchObject({ p50: 10, p95: null, max: 19 });
    expect(spreadOf(upTo(20), 0)).toMatchObject({ p50: 10, p95: 19, max: 20 });
    const runs = (count: number) => upTo(count).map((n) => ({ runId: `run${n}`, taskId: null, taskTitle: null, startedAt: "2026-12-14T00:00:00.000Z", durationMs: n }));
    expect(durationSpreadOf(runs(19), 0)).toMatchObject({ p50: 10, p90: null });
    expect(durationSpreadOf(runs(20), 0)).toMatchObject({ p50: 10, p90: 18 });
  });
});

describe("a series' slot", () => {
  test("is its place in the names' alphabetical order, each name once and whatever order they come in", () => {
    expect([...slotsOf(["opus", "haiku", "sonnet", "opus"])]).toEqual([["haiku", 0], ["opus", 1], ["sonnet", 2]]);
    expect(slotsOf(["sonnet", "opus", "haiku"])).toEqual(slotsOf(["haiku", "opus", "sonnet"]));
  });
});

describe("durations: the median, the 90th percentile and the runs far above the rest", () => {
  const MINUTE = 60_000;
  const run = (minutes: number, i: number) => ({ runId: `run${String(i).padStart(2, "0")}`, taskId: null, taskTitle: null, startedAt: "2026-12-14T00:00:00.000Z", durationMs: minutes * MINUTE });
  const spreadOfMinutes = (...minutes: number[]) => durationSpreadOf(minutes.map(run), 0);

  test("the fence is the third quartile plus three interquartile ranges, by nearest rank", () => {
    expect(OUTLIER_FENCE).toBe(3);
    expect(upperFarFence([1, 2, 3, 4, 5, 6, 7, 8])).toBe(6 + 3 * (6 - 2));
    expect(upperFarFence([])).toBeNull();
  });

  test("one run of 7 days is listed apart and left out of the buckets, and still counts in the median", () => {
    const week = 7 * 24 * 60;
    const spread = spreadOfMinutes(5, 6, 7, 7, 8, 9, 10, week);
    expect(spread).toMatchObject({ count: 8, p50: 7 * MINUTE, p90: null, outlierCount: 1 });
    expect(spread.outliers.map((r) => r.durationMs)).toEqual([week * MINUTE]);
    expect(spread.buckets.at(-1)!.to).toBe(10 * MINUTE);
    expect(spread.buckets.reduce((n, b) => n + b.count, 0)).toBe(7);
  });

  test("a run exactly on the fence is no outlier; one above it is", () => {
    const base = [1, 2, 3, 4, 5, 6, 7];
    const fence = upperFarFence([...base, 18])!;
    expect(fence).toBe(18);
    expect(spreadOfMinutes(...base, fence).outlierCount).toBe(0);
    expect(spreadOfMinutes(...base, fence + 1).outlierCount).toBe(1);
  });

  test("past the list's limit only the longest are named, longest first, and all are counted", () => {
    const outliers = [1000, 3000, 2000, 6000, 5000, 4000, 7000];
    const spread = spreadOfMinutes(...Array.from({ length: 40 }, (_, i) => 5 + (i % 4)), ...outliers);
    expect(spread.outliers).toHaveLength(OUTLIER_LIST_LIMIT);
    expect(spread.outliers.map((r) => r.durationMs / MINUTE)).toEqual([7000, 6000, 5000, 4000, 3000]);
    expect(spread.outlierCount).toBe(7);
  });

  test("no ended run has no median, no fence and nothing listed", () => {
    expect(durationSpreadOf([], 3)).toEqual({ count: 0, p50: null, p90: null, fence: null, buckets: [], outliers: [], outlierCount: 0, notMeasured: 3 });
  });
});

describe("Week, Day or Hour", () => {
  test("a period of more than 14 days is by the week, 14 days or fewer by the day", () => {
    expect(WEEK_DEFAULT_OVER_DAYS).toBe(14);
    expect(defaultGranularity(14)).toBe("day");
    expect(defaultGranularity(15)).toBe("week");
  });

  test("by names week, day or hour; none leaves it to the period, anything else is refused", () => {
    expect(parseGranularity("week")).toBe("week");
    expect(parseGranularity("day")).toBe("day");
    expect(parseGranularity(null)).toBeNull();
    expect(parseGranularity("hour")).toBe("hour");
    expect(() => parseGranularity("month")).toThrow(PeriodError);
  });

  test("hours are for periods of three days at most, whichever of those compared is longer, and never for All Time", () => {
    const threeDays = { from: "2026-12-19", to: "2026-12-21" };
    const fourDays = { from: "2026-12-18", to: "2026-12-21" };
    expect(() => checkGranularity("hour", [threeDays])).not.toThrow();
    expect(() => checkGranularity("hour", [fourDays])).toThrow("by=hour takes a period of 3 days at most");
    expect(() => checkGranularity("hour", [threeDays, fourDays])).toThrow(PeriodError);
    expect(() => checkGranularity("hour", [{ from: null, to: "2026-12-21" }])).toThrow(PeriodError);
    for (const by of ["day", "week", null] as const) expect(() => checkGranularity(by, [fourDays])).not.toThrow();
  });

  test("by the hour, each day has its 24 hours, and an instant's place is its local hour", () => {
    const buckets = timeBuckets(["2026-12-20", "2026-12-21"], "hour");
    expect(buckets).toHaveLength(48);
    expect([buckets[0], buckets[24], buckets[47]]).toEqual(["2026-12-20T00", "2026-12-21T00", "2026-12-21T23"].map((hour) => ({ from: hour, to: hour, partial: false })));
    expect(placeAt("2026-12-20T20:45:00.000Z", 330, "hour")).toBe("2026-12-21T02");
    expect(placeAt("2026-12-20T20:45:00.000Z", -480, "hour")).toBe("2026-12-20T12");
    expect(placeAt("2026-12-20T20:45:00.000Z", 330, "day")).toBe("2026-12-21");
    expect(placeAt("no time", 0, "hour")).toBeNull();
  });

  test("weeks start on Monday, across a year, and one cut short by either edge is partial", () => {
    // 2025-12-26 is a Friday and 2026-01-06 a Tuesday.
    expect(timeBuckets(daysBetween("2025-12-26", "2026-01-06"), "week")).toEqual([
      { from: "2025-12-26", to: "2025-12-28", partial: true },
      { from: "2025-12-29", to: "2026-01-04", partial: false },
      { from: "2026-01-05", to: "2026-01-06", partial: true },
    ]);
  });

  test("by the day, each day is a whole bucket", () => {
    expect(timeBuckets(["2026-12-20", "2026-12-21"], "day")).toEqual([
      { from: "2026-12-20", to: "2026-12-20", partial: false },
      { from: "2026-12-21", to: "2026-12-21", partial: false },
    ]);
  });
});

describe("daysBetween", () => {
  test("every day from the first through the last, oldest first, across a month and a year", () => {
    expect(daysBetween("2025-12-27", "2026-01-02")).toEqual(["2025-12-27", "2025-12-28", "2025-12-29", "2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02"]);
    expect(daysBetween("2026-03-15", "2026-03-15")).toEqual(["2026-03-15"]);
    expect(daysBetween("2024-02-28", "2024-03-01")).toEqual(["2024-02-28", "2024-02-29", "2024-03-01"]);
  });

  test("none when the first day is after the last", () => {
    expect(daysBetween("2026-03-16", "2026-03-15")).toEqual([]);
  });
});

describe("parsePeriod", () => {
  const TODAY = "2026-12-14";
  const named = (days: string | null, from: string | null = null, to: string | null = null) => parsePeriod({ days, from, to }, TODAY);
  const refusal = (days: string | null, from: string | null, to: string | null) => {
    try {
      named(days, from, to);
    } catch (error) {
      expect(error).toBeInstanceOf(PeriodError);
      return (error as Error).message;
    }
    throw new Error("the period was not refused");
  };

  test("no parameters is the last 30 days, today included", () => {
    expect(named(null)).toEqual({ from: "2026-11-15", to: TODAY });
    expect(named("")).toEqual({ from: "2026-11-15", to: TODAY });
  });

  test("days=7, 30 and 90 keep their meaning: that many days ending today", () => {
    expect(named("7")).toEqual({ from: "2026-12-08", to: TODAY });
    expect(named("30")).toEqual({ from: "2026-11-15", to: TODAY });
    expect(named("90")).toEqual({ from: "2026-09-16", to: TODAY });
  });

  test("days=all is open at the start and ends today", () => {
    expect(named("all")).toEqual({ from: null, to: TODAY });
  });

  test("from and to name any period, both days inclusive, one day included", () => {
    expect(named(null, "2026-12-01", "2026-12-14")).toEqual({ from: "2026-12-01", to: "2026-12-14" });
    expect(named(null, "2025-02-03", "2025-02-03")).toEqual({ from: "2025-02-03", to: "2025-02-03" });
  });

  test("from after to is refused in words", () => {
    expect(refusal(null, "2026-12-10", "2026-12-01")).toBe("from 2026-12-10 is after to 2026-12-01");
  });

  test("a date after today is refused, today itself is not", () => {
    expect(refusal(null, "2026-12-01", "2026-12-15")).toContain("after today");
    expect(named(null, "2026-12-14", "2026-12-14").to).toBe(TODAY);
  });

  test("an unparsable or impossible date, a lone date, a days that is no preset, and days with dates are refused", () => {
    expect(refusal(null, "yesterday", "2026-12-01")).toContain("from must be a calendar day");
    expect(refusal(null, "2026-02-30", "2026-03-01")).toContain("from must be a calendar day");
    expect(refusal(null, "2026-12-01", null)).toContain("both from and to");
    expect(refusal("14", null, null)).toContain("days must be one of 7, 30, 90, all");
    expect(refusal("7", "2026-12-01", "2026-12-02")).toContain("not both");
  });
});

describe("the filters", () => {
  const chosen = (over: Partial<InsightFilters>): InsightFilters => ({ ...NO_FILTERS, ...over });

  test("each dimension's values, repeated, deduplicated, ~none for runs that name none", () => {
    const params = new URLSearchParams("role=worker&role=reviewer&role=worker&vendor=Anthropic&family=Claude&model=Opus&model=Sonnet&model_id=&effort=~none");
    expect(parseFilters((name) => params.getAll(name))).toEqual({ role: ["worker", "reviewer"], vendor: ["Anthropic"], family: ["Claude"], model: ["Opus", "Sonnet"], model_id: [], effort: [null], billing: [], intent: [] });
    expect(FILTER_NONE).toBe("~none");
  });

  const list = new ModelList([
    { id: "claude-opus-5-6", family: "Claude", model: "Opus" },
    { id: "claude-sonnet-5", family: "Claude", model: "Sonnet" },
    { id: "gpt-6.2-sol", family: "GPT", model: "Sol" },
    { id: "gpt-6", family: "GPT", model: null },
    { id: "claude-misnamed", family: "Gemini", model: "Pro" },
    { id: "empty", family: "", model: "" },
  ]);
  const valuesOf = (id: string | null, over: Partial<DimensionValues> = {}): DimensionValues => ({ role: "worker", vendor: null, effort: null, billing: "Subscription", ...(id === null ? NO_MODEL_LEVELS : list.levelsOf(id)), ...over });

  test("a run passes when its value is among those chosen in every dimension but the one left out", () => {
    const filters = chosen({ role: ["worker"], effort: [null] });
    expect(passesFilters(valuesOf("gpt-6"), filters)).toBe(true);
    expect(passesFilters(valuesOf("gpt-6", { role: "reviewer" }), filters)).toBe(false);
    expect(passesFilters(valuesOf("gpt-6", { effort: "high" }), filters)).toBe(false);
    expect(passesFilters(valuesOf("gpt-6", { role: "reviewer" }), filters, "role")).toBe(true);
  });

  test("the levels of an ID are what its row says, whatever its name tells, and a part no row tells is unknown", () => {
    expect(["claude-opus-5-6", "gpt-6.2-sol", "claude-misnamed", "gpt-6", "empty", "claude-opus-9"].map((id) => Object.values(list.levelsOf(id)))).toEqual([
      ["Claude", "Opus", "claude-opus-5-6"],
      ["GPT", "Sol", "gpt-6.2-sol"],
      ["Gemini", "Pro", "claude-misnamed"],
      ["GPT", "unknown", "gpt-6"],
      ["unknown", "unknown", "empty"],
      ["unknown", "unknown", "claude-opus-9"],
    ]);
  });

  test("the vendor is who served the run and the family is its model's: any one of a setting's values keeps a run, every setting must", () => {
    const opus = valuesOf("claude-opus-5-6", { vendor: "OpenRouter" });
    expect(passesFilters(opus, chosen({ vendor: ["OpenAI", "OpenRouter"], family: ["Claude"], model: ["Sonnet", "Opus"], model_id: ["claude-opus-5-6"] }))).toBe(true);
    for (const excluding of [{ vendor: ["Anthropic"] }, { family: ["GPT"] }, { model: ["Sonnet"] }, { model_id: ["claude-opus-5-5"] }]) expect(passesFilters(opus, chosen({ family: ["Claude"], ...excluding }))).toBe(false);
  });

  test("a run that names no model stands apart from one whose model no row tells", () => {
    for (const level of ["family", "model"] as const) {
      expect(passesFilters(valuesOf(null), chosen({ [level]: [null] }))).toBe(true);
      expect(passesFilters(valuesOf(null), chosen({ [level]: ["unknown"] }))).toBe(false);
      expect(passesFilters(valuesOf("mystery"), chosen({ [level]: ["unknown"] }))).toBe(true);
      expect(passesFilters(valuesOf("mystery"), chosen({ [level]: [null] }))).toBe(false);
    }
  });

  const sessionOf = (vendor: string, billing: string, ...ids: string[]) => ({ role: "planner", vendor, billing, models: ids.map((id) => list.levelsOf(id)) });

  test("a session passes by its role and any of its models, one that used no tokens under no choice of family or model, and never under an effort filter", () => {
    const session = sessionOf("Anthropic", "Subscription", "a", "b");
    const unused = { ...session, models: [] };
    expect(sessionPassesFilters(session, chosen({}))).toBe(true);
    expect(sessionPassesFilters(session, chosen({ role: ["planner"], model_id: ["b", "c"] }))).toBe(true);
    expect(sessionPassesFilters(session, chosen({ role: ["worker"] }))).toBe(false);
    expect(sessionPassesFilters(session, chosen({ role: ["worker"] }), "role")).toBe(true);
    for (const level of ["family", "model", "model_id"]) expect(sessionPassesFilters(session, chosen({ [level]: [null] }))).toBe(false);
    expect(sessionPassesFilters(unused, chosen({ role: ["planner"], vendor: ["Anthropic"] }))).toBe(true);
    for (const none of [{ model: [null] }, { model_id: [null] }, { vendor: ["OpenAI"] }, { vendor: ["Anthropic"], family: ["unknown"] }]) expect(sessionPassesFilters(unused, chosen(none))).toBe(false);
    for (const effort of [["high"], [null]]) expect(sessionPassesFilters(session, chosen({ effort }))).toBe(false);
  });

  test("a session has one vendor whichever models it used, and passes only when one and the same model satisfies every level", () => {
    const session = sessionOf("OpenRouter", "API", "claude-opus-5-6", "gpt-6.2-sol");
    for (const family of ["Claude", "GPT"]) expect(sessionPassesFilters(session, chosen({ vendor: ["OpenRouter"], family: [family] }))).toBe(true);
    expect(sessionPassesFilters(session, chosen({ vendor: ["OpenAI", "Anthropic"] }))).toBe(false);
    expect(sessionPassesFilters(session, chosen({ family: ["GPT"], model: ["Sol"], model_id: ["gpt-6.2-sol"] }))).toBe(true);
    for (const mixed of [{ family: ["GPT"], model: ["Opus"] }, { family: ["GPT"], model_id: ["claude-opus-5-6"] }, { model: ["Sol"], model_id: ["claude-opus-5-6"] }]) expect(sessionPassesFilters(session, chosen(mixed))).toBe(false);
  });

  test("a chosen value nothing holds stands under any vendor, unless the list puts it under another choice above it", () => {
    const stands = (value: string | null, dimension: InsightDimension, over: Partial<InsightFilters>) => canStandUnder(value, dimension, chosen(over), list);
    const openAi = { vendor: ["OpenAI"] };
    for (const id of ["claude-opus-5-6", "gpt-7", null]) expect(stands(id, "model_id", openAi)).toBe(true);
    for (const family of ["Claude", "GPT", "unknown"]) expect(stands(family, "family", openAi)).toBe(true);
    expect(stands("high", "effort", openAi)).toBe(true);
    expect(stands("Claude", "family", { model: ["Sol"] })).toBe(true);
    expect([stands("Opus", "model", { family: ["Claude"] }), stands("Opus", "model", { family: ["GPT"] })]).toEqual([true, false]);
    expect([stands("claude-opus-5-6", "model_id", { model: ["Opus"] }), stands("claude-opus-5-6", "model_id", { model: ["Sonnet"] })]).toEqual([true, false]);
    expect([stands("claude-misnamed", "model_id", { family: ["Gemini"] }), stands("claude-misnamed", "model_id", { family: ["Claude"] })]).toEqual([true, false]);
    expect([stands("gpt-7", "model_id", { family: ["unknown"] }), stands("gpt-7", "model_id", { family: ["GPT"] })]).toEqual([true, false]);
    expect([stands(null, "model", { family: [null] }), stands(null, "model", { family: ["GPT"] })]).toEqual([true, false]);
  });

  test("a read leaves main sessions out for a repo, for an effort filter, and for no other filter", () => {
    const filters = chosen({ role: ["worker"], model_id: ["a"] });
    expect(sessionsLeftOut({ filters })).toEqual([]);
    expect(sessionsLeftOut({ repo: "shop", filters })).toEqual(["repo"]);
    expect(sessionsLeftOut({ repo: "shop", filters: { ...filters, effort: [null] } })).toEqual(["repo", "effort"]);
  });
});

describe("topWithOther", () => {
  test("the most called first, ties by name, the rest summed", () => {
    const calls = new Map([
      ["Read", 5],
      ["Bash", 9],
      ["Edit", 5],
      ["Grep", 1],
      ["Glob", 2],
    ]);
    expect(topWithOther(calls, 3)).toEqual({
      tools: [
        { tool: "Bash", calls: 9 },
        { tool: "Edit", calls: 5 },
        { tool: "Read", calls: 5 },
      ],
      other: { tools: 2, calls: 3 },
    });
  });

  test("no tools: an empty list and an empty other row", () => {
    expect(topWithOther(new Map(), 3)).toEqual({ tools: [], other: { tools: 0, calls: 0 } });
  });
});

describe("compare periods", () => {
  const tokens = { unit: "tokens", better: "none" } as const;
  const duration = { unit: "duration", better: "lower" } as const;
  const runs = { unit: "count", better: "none" } as const;
  const rate = { unit: "rate", better: "higher" } as const;

  test("every measure names its unit and which way is better, tokens neither way, in one list", () => {
    const byKey = Object.fromEntries(COMPARE_MEASURES.map((m) => [m.key, m]));
    for (const m of COMPARE_MEASURES.filter((m) => m.unit === "tokens")) expect(m.better).toBe("none");
    expect(byKey.firstPassRate).toMatchObject({ unit: "rate", better: "higher" });
    expect(byKey.agentRuns).toMatchObject({ unit: "count", better: "none" });
    expect(byKey.closedTasks).toMatchObject({ unit: "count", better: "none" });
    expect(byKey.medianRunDurationMs).toMatchObject({ unit: "duration", better: "lower" });
    expect(COMPARE_MEASURES.map((m) => m.key).slice(0, 5)).toEqual(["outputTokens", "inputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens"]);
    expect(COMPARE_MEASURES).toHaveLength(15);
    expect(CHANGE_THRESHOLDS).toEqual({ percent: 5, points: 1 });
  });

  test("a count, tokens or a duration changes in percent of Period 1, called by a word only past 5%", () => {
    expect(measureChange(tokens, 100, 80)).toEqual({ kind: "change", amount: -20, scale: "percent", direction: "down", word: "fewer" });
    expect(measureChange(tokens, 100, 120)).toEqual({ kind: "change", amount: 20, scale: "percent", direction: "up", word: "more" });
    expect(measureChange(tokens, 100, 105)).toMatchObject({ amount: 5, word: "about the same" });
    expect(measureChange(tokens, 100, 105.1)).toMatchObject({ word: "more" });
    expect(measureChange(tokens, 100, 96)).toMatchObject({ direction: "down", word: "about the same" });
    expect(measureChange(tokens, 100, 100)).toEqual({ kind: "change", amount: 0, scale: "percent", direction: "flat", word: "about the same" });
    expect(measureChange(duration, 1000, 2000)).toMatchObject({ amount: 100, word: "worse" });
    expect(measureChange(duration, 2000, 1000)).toMatchObject({ amount: -50, word: "better" });
  });

  test("a measure with no better direction says only up or down past the threshold", () => {
    expect(measureChange(runs, 10, 20)).toMatchObject({ amount: 100, word: "up" });
    expect(measureChange(runs, 10, 5)).toMatchObject({ amount: -50, word: "down" });
    expect(measureChange(runs, 100, 102)).toMatchObject({ word: "about the same" });
  });

  test("a rate changes in percentage points, past 1 point; a higher rate is better", () => {
    expect(measureChange(rate, 0.5, 0.6)).toMatchObject({ scale: "points", direction: "up", word: "better" });
    expect((measureChange(rate, 0.5, 0.6) as { amount: number }).amount).toBeCloseTo(10, 10);
    expect(measureChange(rate, 0.5, 0.4)).toMatchObject({ scale: "points", word: "worse" });
    expect(measureChange(rate, 0.5, 0.505)).toMatchObject({ word: "about the same" });
    expect(measureChange(rate, 0, 0.25)).toMatchObject({ kind: "change", amount: 25, word: "better" });
  });

  test("equal threshold changes are stable across baselines and directions", () => {
    for (const [before, after] of [[0, 0.01], [0.5, 0.51], [0.99, 1]]) {
      expect(measureChange(rate, before!, after!)).toMatchObject({ word: "about the same", direction: "up" });
      expect(measureChange(rate, after!, before!)).toMatchObject({ word: "about the same", direction: "down" });
    }
    expect(measureChange(rate, 0.5, 0.510000001)).toMatchObject({ word: "better" });
    expect(measureChange(rate, 0.510000001, 0.5)).toMatchObject({ word: "worse" });
    expect(measureChange(tokens, 100, 95)).toMatchObject({ word: "about the same" });
    expect(measureChange(tokens, 100, 94.999999)).toMatchObject({ word: "fewer" });
  });

  test("a Period 1 of zero or none has no baseline; a Period 2 of none has no data", () => {
    expect(measureChange(tokens, 0, 50)).toEqual({ kind: "no_baseline" });
    expect(measureChange(tokens, null, 50)).toEqual({ kind: "no_baseline" });
    expect(measureChange(rate, null, 0.5)).toEqual({ kind: "no_baseline" });
    expect(measureChange(tokens, 0, null)).toEqual({ kind: "no_baseline" });
    expect(measureChange(tokens, 40, null)).toEqual({ kind: "no_data" });
  });

  test("Period 1 is parsed as any period, the 30 days before the last 30 when none is named", () => {
    const today = "2026-12-21";
    expect(parseBaselinePeriod({ days: null, from: null, to: null }, today)).toEqual({ from: "2026-10-23", to: "2026-11-21" });
    expect(daysBetween("2026-10-23", "2026-11-21")).toHaveLength(30);
    expect(parseBaselinePeriod({ days: "7", from: null, to: null }, today)).toEqual({ from: "2026-12-15", to: today });
    expect(parseBaselinePeriod({ days: null, from: "2026-11-01", to: "2026-11-30" }, today)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(() => parseBaselinePeriod({ days: "14", from: null, to: null }, today)).toThrow(PeriodError);
  });

  test("the days two periods share, none when they do not touch", () => {
    expect(periodOverlap({ from: "2026-12-01", to: "2026-12-10" }, { from: "2026-12-08", to: "2026-12-20" })).toEqual({ from: "2026-12-08", to: "2026-12-10" });
    expect(periodOverlap({ from: "2026-12-01", to: "2026-12-10" }, { from: "2026-12-10", to: "2026-12-20" })).toEqual({ from: "2026-12-10", to: "2026-12-10" });
    expect(periodOverlap({ from: "2026-12-01", to: "2026-12-09" }, { from: "2026-12-10", to: "2026-12-20" })).toBeNull();
  });
});

describe("a failed check run's cause", () => {
  test.each([
    ["/bin/bash: tsc: command not found"],
    ["sh: 1: tsc: not found"],
    ["a.ts(3,90): error TS2307: Cannot find module '@visx/scale' or its corresponding type declarations."],
    ["error: Cannot find package 'lucide-react' from '/repo/a.ts'"],
    ["ModuleNotFoundError: No module named 'pytest'"],
  ])("%s is a setup failure", (output) => expect(isSetupFailure([output])).toBe(true));

  test("a relative import that does not resolve, any other output, no output and no failed command are not", () => {
    for (const outputs of [["Cannot find module './missing.ts'"], [" 1 fail"], [""], []]) expect(isSetupFailure(outputs)).toBe(false);
  });

  test("every failed command must have failed on setup", () => {
    expect(isSetupFailure(["tsc: command not found", " 1 fail"])).toBe(false);
  });
});

test("a list holds up to its limit and counts the rest", () => {
  const rows = Array.from({ length: OUTLIER_LIST_LIMIT + 2 }, (_, i) => i);
  expect(listed(rows)).toEqual({ rows: rows.slice(0, OUTLIER_LIST_LIMIT), more: 2 });
  expect(listed(rows.slice(0, OUTLIER_LIST_LIMIT)).more).toBe(0);
  expect(listed([])).toEqual({ rows: [], more: 0 });
  expect(listed(rows, 2)).toEqual({ rows: [0, 1], more: rows.length - 2 });
});

describe("the backlog", () => {
  const days = timeBuckets(["2026-12-19", "2026-12-20", "2026-12-21"], "day");

  test("an issue opened before the period is open in it, and a reopened one is opened again", () => {
    const opened = [{ day: "2026-12-01", state: "open" }] as const;
    const reopened = [{ day: "2026-12-10", state: "open" }, { day: "2026-12-19", state: "closed" }, { day: "2026-12-21", state: "open" }] as const;
    expect(backlogOf([opened, reopened], days, "2026-12-01").map((b) => [b.opened, b.closed, b.open])).toEqual([[0, 1, 1], [0, 0, 1], [1, 0, 2]]);
  });

  test("a bucket that ended before the record held an issue is not measured; the one it began in is", () => {
    expect(backlogOf([[{ day: "2026-12-01", state: "open" }]], days, "2026-12-20").map((b) => b.open)).toEqual([null, 1, 1]);
    expect(backlogOf([], days, null).map((b) => b.open)).toEqual([null, null, null]);
  });

  test("an issue changed several times counts once, and one changed outside the measured buckets not at all", () => {
    const twice = [{ day: "2026-12-19", state: "open" }, { day: "2026-12-21", state: "closed" }] as const;
    const before = [{ day: "2026-12-18", state: "open" }] as const;
    const after = [{ day: "2026-12-22", state: "open" }] as const;
    expect(issuesChangedIn([twice, before, after], days, "2026-12-01")).toBe(1);
    expect(issuesChangedIn([[twice[0]]], days, "2026-12-20")).toBe(0);
    expect(issuesChangedIn([twice], days, null)).toBe(0);
  });
});

describe("the work mix", () => {
  const issue = (id: string, type: string | null, ...labels: string[]): LabelledIssue => ({ id, title: `Issue ${id}`, type, labels });
  const run = (issueId: string | null, outputTokens: number | null, durationMs: number | null = 1000, amount: HeldAmount | null = null): WorkRun => ({ issueId, amount, outputTokens, totalTokens: outputTokens === null ? null : outputTokens * 10, durationMs });
  const ISSUES = [issue("a", "feature", "area/dashboard", "theme/debt"), issue("b", "bug", "area/dashboard", "area/docs"), issue("c", null, "ui"), issue("d", "task", "area/unused")];
  const NONE = { withoutIssue: [], pullRequestReviews: [], reviewedIssues: 0, notInPullRequest: 0 };
  const byName = <T extends { name: string | null }>(groups: T[], name: string | null) => groups.find((group) => group.name === name)!;

  test.each([["area/dashboard", "area"], ["a/b/c", "a"], ["ui", null], ["/x", null], ["area/", null], ["Area: X", null]])("the group of the label %s is %p", (label, group) => {
    expect(labelGroupOf(label)).toBe(group);
  });

  test("tokens and time by label, a run counting under each of its issue's labels, none a group of its own, and shares of every run's tokens", () => {
    const mix = workMixOf([run("a", 100), run("a", null, null), run("b", 200), run("c", 300)], { withoutIssue: [run(null, 100)], pullRequestReviews: [run(null, 300)], reviewedIssues: 2, notInPullRequest: 1 }, ISSUES, "area");
    expect(byName(mix.labels, "area/dashboard")).toEqual({ name: "area/dashboard", slot: 0, runs: 3, notMeasured: 1, issues: 2, outputTokens: 300, totalTokens: 3000, durationMs: 2000, notEnded: 1, share: 0.3, amount: unpriced(3), amountShare: null });
    expect(byName(mix.labels, "area/docs")).toMatchObject({ runs: 1, outputTokens: 200 });
    expect(byName(mix.labels, null)).toMatchObject({ runs: 1, issues: 1, outputTokens: 300 });
    expect(mix.taskRuns).toMatchObject({ runs: 4, notMeasured: 1, issues: 3, outputTokens: 600, share: 0.6 });
    expect(mix.pullRequestReviews).toMatchObject({ notInPullRequest: 1, runs: 1, issues: 2, outputTokens: 300, share: 0.3 });
    expect(mix.withoutIssue).toMatchObject({ runs: 1, issues: 0, outputTokens: 100 });
    expect(mix.coverage).toEqual({ labelled: 3, withArea: 3, typed: 3 });
    expect(mix.counted).toEqual({ severalLabels: 1, severalAreas: 1 });
    expect(mix.labelGroups).toEqual(["area", "theme"]);
  });

  test("a group whose runs were all not measured has no tokens, not zero", () => {
    const mix = workMixOf([run("a", null, null)], NONE, ISSUES, "area");
    expect(mix.labels).toMatchObject([{ name: "area/dashboard", runs: 1, notMeasured: 1, outputTokens: null, totalTokens: null, durationMs: null, share: null }]);
    expect(mix.areaByType).toMatchObject({ cells: [{ step: null }], steps: [] });
    expect(mix.topIssues).toEqual({ count: 0, share: null });
  });

  test("another label group splits the labels and leaves the types, the areas by type and the issues' order alone", () => {
    const runs = [run("a", 100), run("b", 200)];
    const [area, theme] = [workMixOf(runs, NONE, ISSUES, "area"), workMixOf(runs, NONE, ISSUES, "theme")];
    expect(theme.labels.map((l) => l.name)).toEqual([null, "theme/debt"]);
    expect(theme.types).toEqual(area.types);
    expect(theme.areaByType).toEqual(area.areaByType);
    expect(theme.issues.map((i) => i.id)).toEqual(area.issues.map((i) => i.id));
  });

  test("a slot is a name's place in the whole record, whichever runs the period and filters keep, the unnamed group after them", () => {
    const all = workMixOf([run("a", 1), run("b", 1), run("c", 1), run("d", 1)], NONE, ISSUES, "area");
    const few = workMixOf([run("b", 9), run("c", 1)], NONE, ISSUES, "area");
    for (const label of few.labels) expect(label.slot).toBe(byName(all.labels, label.name).slot);
    for (const type of few.types) expect(type.slot).toBe(byName(all.types, type.name).slot);
    expect(byName(few.labels, null).slot).toBe(3);
  });

  test("the median per issue sums each issue's runs, and is not given under ten measured runs", () => {
    const issues = [issue("a", "bug"), issue("b", "bug"), issue("c", "bug")];
    const nine = [...Array.from({ length: 7 }, () => run("a", 10)), run("b", 5), run("c", 400)];
    expect(workMixOf([...nine, run("c", null)], NONE, issues, "area").types[0]!.perIssue).toEqual({ issues: 3, median: null, q1: null, q3: null, mean: null });
    expect(workMixOf([...nine, run("b", 6)], NONE, issues, "area").types[0]!.perIssue).toEqual({ issues: 3, median: 70, q1: 11, q3: 400, mean: 481 / 3 });
  });

  test("the first ten measured issues' share, those not measured ranked last", () => {
    const issues = Array.from({ length: TOP_ISSUES + 2 }, (_, i) => issue(`i${String(i).padStart(2, "0")}`, null));
    const mix = workMixOf(issues.map((held, i) => run(held.id, i === 0 ? null : 10)), NONE, issues, "area");
    expect(mix.issues.at(-1)!.id).toBe("i00");
    expect(mix.topIssues).toEqual({ count: TOP_ISSUES, share: TOP_ISSUES / (TOP_ISSUES + 1) });
  });

  test("a heatmap's steps are equal parts of its largest value; a bound belongs to the step it ends", () => {
    const steps = heatSteps([100, null, 7]);
    expect(steps).toEqual([20, 40, 60, 80, 100]);
    expect([1, 20, 21, 100, 0, null].map((value) => heatStepOf(value, steps))).toEqual([1, 1, 2, 5, null, null]);
    expect(heatSteps([null, 0])).toEqual([]);
  });
});

test("tokens by role count a run each time and a main session once, however many buckets it used tokens in, with each role's share", () => {
  const slots = new Map([["planner", 0], ["worker", 1]]);
  const uses = [{ role: "worker", session: null, amount: null, outputTokens: 100 }, { role: "worker", session: null, amount: null, outputTokens: 100 }, { role: "planner", session: 0, amount: null, outputTokens: 500 }, { role: "planner", session: 0, amount: null, outputTokens: 100 }];
  expect(roleTokensOf(uses, slots)).toEqual([
    { role: "planner", slot: 0, runs: 0, sessions: 1, outputTokens: 600, share: 0.75, amount: unpriced(0, 1), amountShare: null },
    { role: "worker", slot: 1, runs: 2, sessions: 0, outputTokens: 200, share: 0.25, amount: unpriced(2), amountShare: null },
  ]);
  expect(roleTokensOf([{ role: "worker", session: null, amount: null, outputTokens: 0 }], slots)).toMatchObject([{ share: null }]);
  expect(roleTokensOf([], slots)).toEqual([]);
});

describe("models", () => {
  const LEVELS: Record<string, [family: string, model: string]> = { opus: ["Claude", "Opus"], "claude-opus-5-5": ["Claude", "Opus"], "claude-opus-5-6": ["Claude", "Opus"], "gpt-6": ["GPT", "unknown"], "gemini-3": ["Gemini", "unknown"] };
  const levelsOf = (id: string | null) => ({ family: id === null ? null : (LEVELS[id]?.[0] ?? "unknown"), model: id === null ? null : (LEVELS[id]?.[1] ?? "unknown"), model_id: id });
  const recordedOf = (ids: string[], vendor: string[]) => ({ vendor, family: [...new Set(ids.map((id) => levelsOf(id).family!))], model: [...new Set(ids.map((id) => levelsOf(id).model!))], model_id: ids });
  const run = (id: string | null, outputTokens: number | null, of: Partial<ModelRun> = {}): ModelRun => ({ host: "claude-code", role: "worker", vendor: "Anthropic", ...levelsOf(id), taskId: null, issueKey: crypto.randomUUID(), outputTokens, totalTokens: outputTokens === null ? null : outputTokens * 10, durationMs: 1000, amount: null, ...of });
  const runs = (count: number, model: string, output: number, of: Partial<ModelRun> = {}) => Array.from({ length: count }, () => run(model, output, of));

  test("quartiles only from the sample floor, below it each value; the 10th and 90th percentiles only from twenty", () => {
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => n - i);
    expect(summaryOf(upTo(MIN_SAMPLE - 1), 2)).toEqual({ count: 9, notMeasured: 2, median: 5, mean: 5, q1: null, q3: null, p10: null, p90: null, values: [1, 2, 3, 4, 5, 6, 7, 8, 9] });
    expect(summaryOf(upTo(PERCENTILE_FLOOR - 1), 0)).toMatchObject({ q1: 5, q3: 15, p10: null, p90: null, values: null });
    expect(summaryOf(upTo(PERCENTILE_FLOOR), 0)).toMatchObject({ median: 10, mean: 10.5, p10: 2, p90: 18 });
    expect(summaryOf([], 1)).toMatchObject({ count: 0, median: null, mean: null, values: [] });
  });

  test("roles and hosts are never pooled, and shares are of one role's runs", () => {
    const mix = modelsMixOf([...runs(3, "claude-opus-5-5", 10), run("claude-opus-5-5", 10, { role: "reviewer" }), run("gpt-6", 10, { host: "codex", vendor: "OpenAI" })], [], recordedOf(["claude-opus-5-5", "gpt-6"], ["Anthropic", "OpenAI"]));
    expect(mix.modelIds.map(({ role, host, name, runs: held, few }) => [role, host, name, held, few])).toEqual([["reviewer", "claude-code", "claude-opus-5-5", 1, true], ["worker", "claude-code", "claude-opus-5-5", 3, true], ["worker", "codex", "gpt-6", 1, true]]);
    expect(mix.shares.map(({ role, vendors }) => [role, vendors.map(({ name, share }) => [name, share])])).toEqual([["reviewer", [["Anthropic", 1]]], ["worker", [["Anthropic", 0.75], ["OpenAI", 0.25]]]]);
  });

  test("shares are of the output tokens too, over the measured runs alone, and null where none was measured", () => {
    const mix = modelsMixOf([...runs(3, "opus", 10), run("opus", null), run("gpt-6", 90, { vendor: "OpenAI" }), run("mystery-1", null, { vendor: null }), run("opus", null, { role: "reviewer" })], [], recordedOf(["opus", "gpt-6", "mystery-1"], ["Anthropic", "OpenAI"]));
    const [reviewer, worker] = mix.shares;
    expect(worker).toMatchObject({ runs: 6, measured: 4, outputTokens: 120 });
    expect(worker!.vendors.map(({ name, runs: held, outputTokens, tokenShare }) => [name, held, outputTokens, tokenShare])).toEqual([["Anthropic", 4, 30, 0.25], ["OpenAI", 1, 90, 0.75], [null, 1, null, null]]);
    expect(worker!.families.map(({ name, tokenShare }) => [name, tokenShare])).toEqual([["Claude", 0.25], ["GPT", 0.75], ["unknown", null]]);
    expect(reviewer).toMatchObject({ measured: 0, outputTokens: null, vendors: [{ tokenShare: null }] });
  });

  test("a run not measured is counted so, never as zero, and leaves its task out of the tokens per task", () => {
    const mix = modelsMixOf([run("opus", 10, { taskId: "a" }), run("opus", null, { taskId: "a" }), run("opus", 30, { taskId: "b" }), run("opus", 50, { taskId: "b" }), run("opus", 5)], [], recordedOf(["opus"], ["Anthropic"]));
    expect(mix).toMatchObject({ runs: 5, notMeasured: 1 });
    expect(mix.modelIds[0]).toMatchObject({ tasks: 2, withoutTask: 1, perRun: { outputTokens: { count: 4, notMeasured: 1, mean: 23.75 } }, perTask: { outputTokens: { count: 1, notMeasured: 1, median: 80 }, durationMs: { count: 2, median: 2000 } } });
  });

  test("a main session is counted apart, in no share", () => {
    const mix = modelsMixOf([run("opus", 10)], [{ host: "claude-code", role: "planner", model: "opus", outputTokens: 900, totalTokens: 9000, amount: null }], recordedOf(["opus"], ["Anthropic"]));
    expect(mix.sessions).toMatchObject([{ role: "planner", name: "opus", sessions: 1, outputTokens: { median: 900 } }]);
    expect(mix.shares.map(({ role }) => role)).toEqual(["worker"]);
    expect(mix.modelIds[0]!.perRun.outputTokens.median).toBe(10);
  });

  test("one model served by two vendors is one model and one family, with a share under each vendor", () => {
    const mix = modelsMixOf([...runs(3, "claude-opus-5-5", 10), run("claude-opus-5-5", 90, { vendor: "OpenRouter" })], [], recordedOf(["claude-opus-5-5"], ["Anthropic", "OpenRouter"]));
    expect(mix.shares[0]!.vendors.map(({ name, share, tokenShare }) => [name, share, tokenShare])).toEqual([["Anthropic", 0.75, 0.25], ["OpenRouter", 0.25, 0.75]]);
    expect(mix.vendors.map(({ name, runs: held }) => [name, held])).toEqual([["Anthropic", 3], ["OpenRouter", 1]]);
    for (const level of ["modelIds", "models", "families"] as const) expect(mix[level]).toMatchObject([{ runs: 4 }]);
  });

  test("one model over its versions, one unknown and one not recorded are a group each, beside the groups by ID", () => {
    const mix = modelsMixOf([...runs(2, "claude-opus-5-5", 10), run("claude-opus-5-6", 20), run("mystery-1", 5), run(null, 5)], [], recordedOf(["claude-opus-5-5", "claude-opus-5-6", "mystery-1"], ["Anthropic"]));
    const held = (groups: ReadonlyArray<{ name: string | null; runs: number }>) => Object.fromEntries(groups.map(({ name, runs: of }) => [String(name), of]));
    expect(held(mix.modelIds)).toEqual({ "claude-opus-5-5": 2, "claude-opus-5-6": 1, "mystery-1": 1, null: 1 });
    for (const models of [mix.models, mix.shares[0]!.models]) expect(held(models)).toEqual({ Opus: 3, unknown: 1, null: 1 });
    for (const families of [mix.families, mix.shares[0]!.families]) expect(held(families)).toEqual({ Claude: 3, unknown: 1, null: 1 });
  });

  test("slots come from every recorded model and vendor, whichever runs the period keeps", () => {
    const recorded = recordedOf(["claude-opus-5-5", "gpt-6", "gemini-3"], ["Anthropic", "OpenAI", "Google"]);
    const all = modelsMixOf(recorded.model_id.map((id, i) => run(id, 1, { vendor: recorded.vendor[i]! })), [], recorded);
    const one = modelsMixOf([run("gpt-6", 1, { vendor: "OpenAI" })], [], recorded);
    expect(modelsMixOf([run("gpt-6", 1, { vendor: null })], [], recorded).vendors[0]!.slot).toBe(recorded.vendor.length);
    for (const level of ["modelIds", "models", "families", "vendors"] as const) expect(one[level][0]!.slot).toBe(all[level].find(({ name }) => name === one[level][0]!.name)!.slot);
  });

  const changeOf = (before: ModelRun[], after: ModelRun[]) => modelChangesOf(before, [after], ["opus"])[0]![0]!;

  test("a change needs ten measured runs in both periods", () => {
    const at = (count: number, output: number) => [...runs(count, "opus", output), run("opus", null)];
    expect(changeOf(at(10, 100), at(10, 150)).change).toMatchObject({ kind: "change", amount: 50, word: "more" });
    expect(changeOf(at(10, 100), at(10, 50)).change).toMatchObject({ kind: "change", amount: -50, word: "fewer" });
    expect(changeOf(at(9, 100), at(10, 900)).change.kind).toBe("too_few");
    expect(changeOf(at(10, 100), at(9, 900)).change.kind).toBe("too_few");
    expect(changeOf([], at(10, 900))).toMatchObject({ before: { value: null, basis: 0, interval: null }, change: { kind: "too_few" } });
  });

  test("ten runs are no clear difference where the intervals overlap, or where one issue holds them all", () => {
    const spread = (from: number, of: Partial<ModelRun> = {}) => Array.from({ length: 12 }, (_, i) => run("opus", from + 100 * i, of));
    expect(changeOf(spread(100), spread(300)).change).toEqual({ kind: "no_clear_difference" });
    expect(changeOf(spread(100), spread(5000)).change).toMatchObject({ kind: "change", word: "more" });
    expect(changeOf(spread(100), spread(5000, { issueKey: "one" }))).toMatchObject({ after: { interval: null }, change: { kind: "no_clear_difference" } });
  });
});

describe("intervals", () => {
  test.each([
    [0, 10, 0, 0.2775],
    [5, 10, 0.2366, 0.7634],
    [10, 10, 0.7225, 1],
    [81, 263, 0.2553, 0.3662],
  ])("the Wilson interval of %d of %d runs from %d to %d", (count, total, low, high) => {
    const interval = wilsonInterval(count, total)!;
    expect(interval.low).toBeCloseTo(low, 3);
    expect(interval.high).toBeCloseTo(high, 3);
  });

  test("nothing to rate has no interval", () => expect(wilsonInterval(0, 0)).toBeNull());

  const values = (count: number, issueOf: (i: number) => string) => Array.from({ length: count }, (_, i) => ({ issueKey: issueOf(i), value: i + 1 }));

  test("a bootstrap interval is the same on every call and in any order, and holds its estimate", () => {
    const held = values(40, String);
    const interval = bootstrapInterval(held, "median")!;
    expect(bootstrapInterval(held.toReversed(), "median")).toEqual(interval);
    expect(interval.low).toBeLessThan(20);
    expect(interval.high).toBeGreaterThan(20);
    expect(interval.low).toBeGreaterThan(10);
    expect(interval.high).toBeLessThan(31);
    const mean = bootstrapInterval(held, "mean")!;
    expect(mean.low).toBeLessThan(20.5);
    expect(mean.high).toBeGreaterThan(20.5);
  });

  test("a bootstrap interval of a median, a mean and a weighted mean keeps its exact ends", () => {
    const held = Array.from({ length: 60 }, (_, i) => ({ issueKey: `issue ${i % 7}`, value: ((i * 37) % 61) / 7 }));
    const weighted = held.map((v, i) => ({ ...v, weight: (i % 4) + 0.1 }));
    expect(bootstrapInterval(held, "median")).toEqual({ low: 4, high: 4.857142857142857 });
    expect(bootstrapInterval(held, "mean")).toEqual({ low: 3.985221674876846, high: 4.57142857142857 });
    expect(bootstrapInterval(weighted, "mean")).toEqual({ low: 3.625872004852898, high: 4.965884861407248 });
  });

  test("it resamples issues, so runs alike within few issues give a wider interval than as many runs apart", () => {
    const width = ({ low, high }: { low: number; high: number }) => high - low;
    expect(width(bootstrapInterval(values(40, (i) => String(Math.floor(i / 10))), "median")!)).toBeGreaterThan(width(bootstrapInterval(values(40, String), "median")!));
    expect(bootstrapInterval(values(40, () => "one"), "median")).toBeNull();
  });

  test("a change is clear only from ten rows on both sides and with intervals apart; ones that touch are not", () => {
    const at = (value: number, basis: number, low: number, high: number) => ({ value, basis, interval: { low, high } });
    const rate = { unit: "rate", better: "higher" } as const;
    expect(clearChange(rate, at(0.4, 50, 0.3, 0.5), at(0.8, 50, 0.6, 0.9))).toMatchObject({ kind: "change", direction: "up", word: "better" });
    expect(clearChange(rate, at(0.4, 50, 0.3, 0.6), at(0.8, 50, 0.6, 0.9)).kind).toBe("no_clear_difference");
    expect(clearChange(rate, at(0.4, 9, 0.3, 0.5), at(0.8, 50, 0.6, 0.9)).kind).toBe("too_few");
    expect(clearChange(rate, { value: 0.4, basis: 50, interval: null }, at(0.8, 50, 0.6, 0.9)).kind).toBe("no_clear_difference");
  });
});

describe("prompt versions", () => {
  const run = (version: string | null, of: Partial<PromptRun> = {}): PromptRun => ({ version, role: "worker", host: "claude-code", model: "opus", issueKey: crypto.randomUUID(), outputTokens: 100, durationMs: 1000, amount: null, passedFirst: null, reviews: null, ...of });
  const runs = (count: number, version: string, of: Partial<PromptRun> = {}) => Array.from({ length: count }, () => run(version, of));

  test("semantic versions in their own order, then names that are none, then no version", () => {
    const versions = [null, "nightly", "0.1.0", "0.1.0-dev.398.gh651", "0.2.0", "0.1.0-dev.98.gh1", "a build"];
    expect(versions.toSorted(byVersion)).toEqual(["0.1.0-dev.98.gh1", "0.1.0-dev.398.gh651", "0.1.0", "0.2.0", "a build", "nightly", null]);
    expect(promptVersionsOf(versions.map((version) => run(version)))[0]!.versions.map((held) => [held.version, held.ordered])).toEqual([["0.1.0-dev.98.gh1", true], ["0.1.0-dev.398.gh651", true], ["0.1.0", true], ["0.2.0", true], ["a build", false], ["nightly", false], [null, false]]);
  });

  test("each role apart, a rate and an average on the runs that hold them alone, against the version before in the same role", () => {
    const [reviewer, worker] = promptVersionsOf([
      ...runs(40, "1.0.0", { passedFirst: false, reviews: 3 }),
      ...runs(40, "1.1.0", { passedFirst: true, reviews: 1, outputTokens: 50, durationMs: null, host: "codex" }),
      ...runs(5, "1.1.0"),
      ...runs(3, "1.1.0", { role: "reviewer" }),
      run(null),
    ]);
    expect(reviewer).toMatchObject({ role: "reviewer", runs: 3, versions: [{ firstPassRate: { value: null, basis: 0, interval: null, change: null } }] });
    expect(worker!.versions.map((held) => held.runs)).toEqual([40, 45, 1]);
    expect(worker!.versions[1]).toMatchObject({
      hosts: ["claude-code", "codex"],
      firstPassRate: { value: 1, basis: 40, change: { kind: "change", direction: "up", word: "better" } },
      outputTokens: { value: 50, basis: 45, change: { kind: "change", direction: "down", word: "fewer" } },
      durationMs: { basis: 5, change: { kind: "too_few" } },
      reviews: { value: 1, basis: 40, change: { kind: "change", direction: "down", word: "better" } },
    });
    expect(worker!.versions[2]!.outputTokens.change).toBeNull();
  });
});

describe("totals and weighted means", () => {
  const each = (count: number, value: number, issueOf = (i: number) => `issue ${i}`) => Array.from({ length: count }, (_, i) => ({ issueKey: issueOf(i), value }));
  const tokens = { unit: "tokens", better: "none" } as const;

  test("a total's interval widens when its rows are of few issues, and never goes under 0", () => {
    const apart = totalValue(each(100, 1));
    expect(apart).toMatchObject({ value: 100, basis: 100 });
    expect(apart.interval!.low).toBeCloseTo(100 - 19.6, 10);
    expect(apart.interval!.high).toBeCloseTo(100 + 19.6, 10);
    const together = totalValue(each(100, 1, (i) => `issue ${i % 4}`));
    expect(together.interval!.low).toBeCloseTo(100 - 98, 10);
    expect(totalValue(each(1, 5)).interval).toMatchObject({ low: 0 });
    expect(totalValue([])).toEqual({ value: 0, basis: 0, interval: null });
  });

  test("two totals change only where their intervals stand apart, however many rows they rest on", () => {
    expect(clearChange(tokens, totalValue(each(20, 100)), totalValue(each(20, 80)))).toEqual({ kind: "no_clear_difference" });
    expect(clearChange(tokens, totalValue(each(400, 100)), totalValue(each(200, 100)))).toMatchObject({ kind: "change", amount: -50, word: "fewer" });
    expect(clearChange(tokens, totalValue(each(400, 100)), totalValue(each(9, 100)))).toEqual({ kind: "too_few", before: 400, after: 9 });
  });

  test("a weighted mean counts each row by its weight, and has no value where every weight is 0", () => {
    expect(meanValue([{ issueKey: "a", value: 1, weight: 1 }, { issueKey: "b", value: 0, weight: 3 }]).value).toBe(0.25);
    expect(meanValue([{ issueKey: "a", value: 1, weight: 0 }])).toEqual({ value: null, basis: 1, interval: null });
  });
});

describe("the Flow tab's counts", () => {
  const days = daysBetween("2026-12-07", "2026-12-10");
  const timelines = [
    [{ day: "2026-12-01", state: "open" }, { day: "2026-12-08", state: "closed" }],
    [{ day: "2026-12-09", state: "open" }, { day: "2026-12-09", state: "closed" }, { day: "2026-12-10", state: "open" }],
  ] as const;

  test("a burn-up's scope grows as issues open, a reopened one leaves the closed again, and a day before the record held issues is not measured", () => {
    expect(burnUpOf(timelines, timeBuckets(days, "day"), "2026-12-08").map((b) => [b.from, b.closed, b.total])).toEqual([["2026-12-07", null, null], ["2026-12-08", 1, 1], ["2026-12-09", 2, 2], ["2026-12-10", 1, 2]]);
  });

  test("closes per day keep a measured 0 apart from a day not measured, neither with a strength", () => {
    expect(closesPerDayOf(timelines, days, "2026-12-08").days).toEqual([
      { day: "2026-12-07", closed: null, step: null },
      { day: "2026-12-08", closed: 1, step: 5 },
      { day: "2026-12-09", closed: 1, step: 5 },
      { day: "2026-12-10", closed: 0, step: null },
    ]);
  });

  test("runs fall in the weekday and block of the viewer's time zone", () => {
    const cellOf = (tzOffset: number) => {
      const { cells, block } = runHoursOf(["2026-12-20T23:30:00.000Z"], tzOffset);
      expect([cells.length, block]).toEqual([56, 3]);
      return cells.filter((c) => c.runs > 0);
    };
    expect(cellOf(0)).toEqual([{ weekday: 6, block: 7, runs: 1, step: 5 }]);
    expect(cellOf(60)).toEqual([{ weekday: 0, block: 0, runs: 1, step: 5 }]);
    expect(cellOf(-480)).toEqual([{ weekday: 6, block: 5, runs: 1, step: 5 }]);
  });
});

describe("the headline measures", () => {
  test("each says too few to compare when it rests on few, whatever it counts", () => {
    expect(Object.fromEntries(SUMMARY_MEASURES.map((m) => [m.key, m.basis.few]))).toEqual({
      firstCheckRate: "too few to compare",
      reopenRate: "too few to compare",
      closedTasks: "too few to compare",
      medianLeadMs: "too few to compare",
      tokensPerClosedIssue: "too few to compare",
      outputTokensPerRun: "too few to compare",
      waitingOnHuman: "too few to compare",
    });
  });
});

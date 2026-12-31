// The Insights page's numbers (dashboard-charts-design, "Server"): nearest-rank percentiles, the
// period's days and its parser, and the filters, computed in one place on the server.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { canStandUnder, placeAt, type DimensionValues, type InsightDimension, type InsightFilters, ModelList, NO_MODEL_LEVELS, NO_FILTERS, bootstrapInterval, clearChange, wilsonInterval, backlogOf, issuesChangedIn, CHANGE_THRESHOLDS, labelGroupOf, COMPARE_MEASURES, burnUpOf, meanValue, totalValue, daysBetween, comparedGranularity, defaultGranularity, FILTER_NONE, measureChange, highPercentile, MIN_SAMPLE, PERCENTILE_FLOOR, slotsOf, OUTLIER_LIST_LIMIT, parseBaselinePeriod, periodOverlap, isSetupFailure, listed, parseFilters, parsePeriod, type Period, passesFilters, PeriodError, percentile, sessionPassesFilters, conversationsLeftOut, summaryOf, timeBuckets, WEEK_DEFAULT_OVER_DAYS } from "../../../src/dashboard/record/insights.ts";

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

describe("the percentile floor", () => {
  const upTo = (count: number) => Array.from({ length: count }, (_, i) => i + 1);

  test("a 90th or 95th percentile exists only from 20 rows", () => {
    expect(PERCENTILE_FLOOR).toBe(20);
    expect([highPercentile(upTo(19), 90), highPercentile(upTo(19), 95)]).toEqual([null, null]);
    expect([highPercentile(upTo(20), 90), highPercentile(upTo(20), 95)]).toEqual([18, 19]);
  });
});

describe("a series' slot", () => {
  test("is its place in the names' alphabetical order, each name once and whatever order they come in", () => {
    expect([...slotsOf(["opus", "haiku", "sonnet", "opus"])]).toEqual([["haiku", 0], ["opus", 1], ["sonnet", 2]]);
    expect(slotsOf(["sonnet", "opus", "haiku"])).toEqual(slotsOf(["haiku", "opus", "sonnet"]));
  });
});

describe("Week, Day or Hour", () => {
  test("a period is by the hour up to three days, by the day up to 14, else by the week", () => {
    expect([1, 3, 4, 14, 15].map(defaultGranularity)).toEqual(["hour", "hour", "day", "day", "week"]);
  });

  test("compared periods are drawn as Period 2 is, but by the day when it is short enough for hours and another is not", () => {
    const threeDays = { from: "2026-12-19", to: "2026-12-21" };
    const fourDays = { from: "2026-12-18", to: "2026-12-21" };
    expect(comparedGranularity(threeDays, { baseline: threeDays, later: [threeDays] }, null)).toBe("hour");
    expect(comparedGranularity(fourDays, { baseline: threeDays, later: [] }, null)).toBe("day");
    expect(comparedGranularity(threeDays, { baseline: fourDays, later: [] }, null)).toBe("day");
  });

  test("All time is compared at the length it has in the record", () => {
    const today = "2026-12-21";
    const allTime = { from: null, to: today };
    const oneDay = { from: today, to: today };
    const thirtyDays = { from: "2026-11-21", to: "2026-12-20" };
    const from2020 = { from: "2020-01-01", to: "2026-12-20" };
    const twentyDaysAgo = "2026-12-02";
    const by = (recordStart: string | null, second: Period, baseline: Period, ...later: Period[]) => comparedGranularity(second, { baseline, later }, recordStart);
    expect([by(today, allTime, thirtyDays), by(today, allTime, from2020), by(today, allTime, oneDay)]).toEqual(["day", "day", "hour"]);
    expect([by(today, oneDay, allTime), by(today, oneDay, oneDay, allTime), by(today, thirtyDays, allTime)]).toEqual(["hour", "hour", "week"]);
    expect([by(twentyDaysAgo, allTime, oneDay), by(twentyDaysAgo, oneDay, allTime)]).toEqual(["week", "day"]);
    expect([by("2026-12-19", allTime, oneDay), by("2026-12-18", allTime, oneDay)]).toEqual(["hour", "day"]);
    expect(by(null, allTime, allTime)).toBe("hour");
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

  test("no parameters is the last 7 days, today included", () => {
    expect(named(null)).toEqual({ from: "2026-12-08", to: TODAY });
    expect(named("")).toEqual({ from: "2026-12-08", to: TODAY });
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

  test("a read leaves conversations out for a repo, for an effort filter, and for no other filter", () => {
    const filters = chosen({ role: ["worker"], model_id: ["a"] });
    expect(conversationsLeftOut({ filters })).toEqual([]);
    expect(conversationsLeftOut({ repo: "shop", filters })).toEqual(["repo"]);
    expect(conversationsLeftOut({ repo: "shop", filters: { ...filters, effort: [null] } })).toEqual(["repo", "effort"]);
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

  test("Period 1 is parsed as any period, the 7 days before the last 7 when none is named", () => {
    const today = "2026-12-21";
    expect(parseBaselinePeriod({ days: null, from: null, to: null }, today)).toEqual({ from: "2026-12-08", to: "2026-12-14" });
    expect(daysBetween("2026-12-08", "2026-12-14")).toHaveLength(7);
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

describe("the group of a label", () => {
  test.each([["area/dashboard", "area"], ["a/b/c", "a"], ["ui", null], ["/x", null], ["area/", null], ["Area: X", null]])("of the label %s is %p", (label, group) => {
    expect(labelGroupOf(label)).toBe(group);
  });
});

describe("a measure's summary", () => {
  test("quartiles only from the sample floor, below it each value; the 10th and 90th percentiles only from twenty", () => {
    const upTo = (n: number) => Array.from({ length: n }, (_, i) => n - i);
    expect(summaryOf(upTo(MIN_SAMPLE - 1), 2)).toEqual({ count: 9, notMeasured: 2, median: 5, mean: 5, q1: null, q3: null, p10: null, p90: null, values: [1, 2, 3, 4, 5, 6, 7, 8, 9] });
    expect(summaryOf(upTo(PERCENTILE_FLOOR - 1), 0)).toMatchObject({ q1: 5, q3: 15, p10: null, p90: null, values: null });
    expect(summaryOf(upTo(PERCENTILE_FLOOR), 0)).toMatchObject({ median: 10, mean: 10.5, p10: 2, p90: 18 });
    expect(summaryOf([], 1)).toMatchObject({ count: 0, median: null, mean: null, values: [] });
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
});

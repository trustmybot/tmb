// The Insights page's numbers (dashboard-charts-design, "Server"): nearest-rank percentiles, the
// histogram buckets, the period's days and its parser, the filters, and the top tools, computed in one place on the server.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { CHANGE_THRESHOLDS, COMPARE_MEASURES, daysBetween, FILTER_NONE, measureChange, parseBaselinePeriod, periodOverlap, HISTOGRAM_BUCKETS, histogram, parseFilters, parsePeriod, passesFilters, PeriodError, percentile, spreadOf, topWithOther } from "../../../src/dashboard/record/insights.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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

  test("an even count with ties: p50, p95 and max from the values only", () => {
    const spread = spreadOf([2, 2, 8, 4], 1);
    expect(spread).toMatchObject({ count: 4, p50: 2, p95: 8, max: 8, notMeasured: 1 });
    expect(spread.buckets.reduce((n, b) => n + b.count, 0)).toBe(4);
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
  test("each dimension's values, repeated, deduplicated, ~none for runs that name none", () => {
    const params = new URLSearchParams("role=worker&role=reviewer&role=worker&model=&effort=~none");
    expect(parseFilters((name) => params.getAll(name))).toEqual({ role: ["worker", "reviewer"], model: [], effort: [null] });
    expect(FILTER_NONE).toBe("~none");
  });

  test("a run passes when its value is among those chosen in every dimension but the one left out", () => {
    const filters = { role: ["worker"], model: [], effort: [null] };
    expect(passesFilters({ role: "worker", model: "a", effort: null }, filters)).toBe(true);
    expect(passesFilters({ role: "reviewer", model: "a", effort: null }, filters)).toBe(false);
    expect(passesFilters({ role: "worker", model: "a", effort: "high" }, filters)).toBe(false);
    expect(passesFilters({ role: "reviewer", model: "a", effort: null }, filters, "role")).toBe(true);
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
  const tokens = { unit: "tokens", better: "lower" } as const;
  const runs = { unit: "count", better: "none" } as const;
  const rate = { unit: "rate", better: "higher" } as const;

  test("every measure names its unit and which way is better, tokens among them, in one list", () => {
    const byKey = Object.fromEntries(COMPARE_MEASURES.map((m) => [m.key, m]));
    expect(byKey.totalTokens).toMatchObject({ unit: "tokens", better: "lower" });
    expect(byKey.tokensPerRun).toMatchObject({ unit: "tokens", better: "lower" });
    expect(byKey.firstPassRate).toMatchObject({ unit: "rate", better: "higher" });
    expect(byKey.agentRuns).toMatchObject({ unit: "count", better: "none" });
    expect(byKey.closedTasks).toMatchObject({ unit: "count", better: "none" });
    expect(byKey.medianRunDurationMs).toMatchObject({ unit: "duration", better: "lower" });
    expect(COMPARE_MEASURES).toHaveLength(12);
    expect(CHANGE_THRESHOLDS).toEqual({ percent: 5, points: 1 });
  });

  test("a count, tokens or a duration changes in percent of Period 1, called better or worse only past 5% in its own direction", () => {
    expect(measureChange(tokens, 100, 80)).toEqual({ kind: "change", amount: -20, scale: "percent", direction: "down", word: "better" });
    expect(measureChange(tokens, 100, 120)).toEqual({ kind: "change", amount: 20, scale: "percent", direction: "up", word: "worse" });
    expect(measureChange(tokens, 100, 105)).toMatchObject({ amount: 5, word: "about the same" });
    expect(measureChange(tokens, 100, 105.1)).toMatchObject({ word: "worse" });
    expect(measureChange(tokens, 100, 96)).toMatchObject({ direction: "down", word: "about the same" });
    expect(measureChange(tokens, 100, 100)).toEqual({ kind: "change", amount: 0, scale: "percent", direction: "flat", word: "about the same" });
    expect(measureChange({ unit: "duration", better: "lower" }, 1000, 2000)).toMatchObject({ amount: 100, word: "worse" });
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
    expect(measureChange(tokens, 100, 94.999999)).toMatchObject({ word: "better" });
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

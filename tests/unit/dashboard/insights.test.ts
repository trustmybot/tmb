// The Insights page's numbers (dashboard-charts-design, "Server"): nearest-rank percentiles, the
// histogram buckets, the range's days and the top tools, computed in one place on the server.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { HISTOGRAM_BUCKETS, histogram, percentile, rangeDays, spreadOf, topWithOther } from "../../../src/dashboard/record/insights.ts";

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

describe("rangeDays", () => {
  test("the days ending today, oldest first, across a month and a year", () => {
    expect(rangeDays("2026-01-02", 7)).toEqual(["2025-12-27", "2025-12-28", "2025-12-29", "2025-12-30", "2025-12-31", "2026-01-01", "2026-01-02"]);
    expect(rangeDays("2026-03-15", 30)).toHaveLength(30);
    expect(rangeDays("2026-03-15", 90).at(-1)).toBe("2026-03-15");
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

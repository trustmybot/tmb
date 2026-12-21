// The numbers the Insights page draws (dashboard-charts-design, "Server"): its ranges, its day
// buckets, and every percentile and histogram, computed here and nowhere else.

/** The ranges the Insights page offers, in days back from today, today included. */
export const INSIGHT_RANGES = [7, 30, 90] as const;
export type InsightRange = (typeof INSIGHT_RANGES)[number];
export const DEFAULT_INSIGHT_RANGE: InsightRange = 30;
/** How many equal-width buckets a histogram has, from its smallest value to its largest. */
export const HISTOGRAM_BUCKETS = 10;
/** How many tools the tool-call list names before it sums the rest as one "other" row. */
export const TOP_TOOLS = 8;
/**
 * The percentile method: nearest rank, the smallest value with at least p% of the values at or
 * below it, so a percentile is always a value that occurred.
 */
export const PERCENTILE_METHOD = "nearest-rank";

const DAY_MS = 86_400_000;

/** One histogram bucket: the values from `from` up to `to`, the last bucket including `to`. */
export type HistogramBucket = { from: number; to: number; count: number };

/** A measure's spread: its histogram with p50, p95 and max, over the values that exist, and how many rows lack it. */
export type Spread = { count: number; p50: number | null; p95: number | null; max: number | null; buckets: HistogramBucket[]; notMeasured: number };

/** The nearest-rank `p`th percentile of `values`; null when there are none. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1]!;
}

/**
 * `values` in HISTOGRAM_BUCKETS equal-width buckets from the smallest to the largest; one bucket
 * when every value is the same, none when there are no values.
 */
export function histogram(values: readonly number[]): HistogramBucket[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return [{ from: min, to: max, count: values.length }];
  const width = (max - min) / HISTOGRAM_BUCKETS;
  const buckets = Array.from({ length: HISTOGRAM_BUCKETS }, (_, i) => ({ from: min + i * width, to: i === HISTOGRAM_BUCKETS - 1 ? max : min + (i + 1) * width, count: 0 }));
  for (const value of values) buckets[Math.min(Math.floor((value - min) / width), HISTOGRAM_BUCKETS - 1)]!.count += 1;
  return buckets;
}

/** The spread of the values that exist; `notMeasured` rows lacked the measure and are in no bucket or percentile. */
export function spreadOf(values: readonly number[], notMeasured: number): Spread {
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: values.length === 0 ? null : Math.max(...values),
    buckets: histogram(values),
    notMeasured,
  };
}

/** The `days` calendar days, as YYYY-MM-DD, that end on `today`, oldest first. */
export function rangeDays(today: string, days: number): string[] {
  const end = Date.parse(`${today}T00:00:00.000Z`);
  return Array.from({ length: days }, (_, i) => new Date(end - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10));
}

/** The `top` entries with the most calls, most first then by name, and the rest summed as one "other" row. */
export function topWithOther(calls: ReadonlyMap<string, number>, top: number): { tools: Array<{ tool: string; calls: number }>; other: { tools: number; calls: number } } {
  const ranked = [...calls].map(([tool, n]) => ({ tool, calls: n })).sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));
  const rest = ranked.slice(top);
  return { tools: ranked.slice(0, top), other: { tools: rest.length, calls: rest.reduce((sum, t) => sum + t.calls, 0) } };
}

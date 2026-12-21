// The numbers the Insights page draws (dashboard-charts-design, "Server"): its period and filters,
// its day buckets, and every percentile and histogram, computed here and nowhere else.

/** The presets the Insights page offers, in days back from today, today included. */
export const INSIGHT_RANGES = [7, 30, 90] as const;
export type InsightRange = (typeof INSIGHT_RANGES)[number];
export const DEFAULT_INSIGHT_RANGE: InsightRange = 30;
/** The `days` value for All Time: every day from the record's first through today. */
export const ALL_TIME = "all";

/**
 * The days an Insights read is over, both inclusive, as YYYY-MM-DD in the browser's time zone;
 * `from` is null for All Time, which starts on the record's first day.
 */
export type Period = { from: string | null; to: string };

/** The period parameters a read takes: `days` (7, 30, 90 or all) or `from` and `to`, never both. */
export type PeriodParams = { days: string | null; from: string | null; to: string | null };

/** A period the parameters cannot name: the message says what was wrong. */
export class PeriodError extends Error {}

const DAY_MS = 86_400_000;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Whether `text` is a real calendar day written YYYY-MM-DD. */
export function isDay(text: string): boolean {
  if (!DAY_PATTERN.test(text)) return false;
  const ms = Date.parse(`${text}T00:00:00.000Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

/** `day` moved `by` calendar days. */
export function addDays(day: string, by: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + by * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The period the parameters name, `today` being today in the browser's time zone: the last 30
 * days when they name none. Throws PeriodError for a period they cannot name: a `days` that is no
 * preset, `days` with dates, one date without the other, an unparsable date, From after To, or a
 * date after today.
 */
export function parsePeriod(params: PeriodParams, today: string): Period {
  const days = params.days || null;
  const from = params.from || null;
  const to = params.to || null;
  if (days !== null && (from !== null || to !== null)) throw new PeriodError("send either days or from and to, not both");
  if (from === null && to === null) {
    if (days === null) return { from: addDays(today, 1 - DEFAULT_INSIGHT_RANGE), to: today };
    if (days === ALL_TIME) return { from: null, to: today };
    const preset = INSIGHT_RANGES.find((n) => String(n) === days);
    if (preset === undefined) throw new PeriodError(`days must be one of ${[...INSIGHT_RANGES, ALL_TIME].join(", ")}, got ${JSON.stringify(days)}`);
    return { from: addDays(today, 1 - preset), to: today };
  }
  if (from === null || to === null) throw new PeriodError("send both from and to, as YYYY-MM-DD");
  for (const [name, day] of [["from", from], ["to", to]] as const) {
    if (!isDay(day)) throw new PeriodError(`${name} must be a calendar day as YYYY-MM-DD, got ${JSON.stringify(day)}`);
    if (day > today) throw new PeriodError(`${name} ${day} is after today, ${today}`);
  }
  if (from > to) throw new PeriodError(`from ${from} is after to ${to}`);
  return { from, to };
}

/** The dimensions an Insights read filters its runs by, each a column of the run. */
export const INSIGHT_DIMENSIONS = ["role", "model", "effort"] as const;
export type InsightDimension = (typeof INSIGHT_DIMENSIONS)[number];
/** The filter value for runs that name no value in a dimension, such as a run with no effort. */
export const FILTER_NONE = "~none";

/** The values chosen per dimension, null for "names none"; an empty list keeps every run. */
export type InsightFilters = Record<InsightDimension, Array<string | null>>;

export const NO_FILTERS: InsightFilters = { role: [], model: [], effort: [] };

/** The filters the parameters name: each dimension's values, repeated, FILTER_NONE for none. */
export function parseFilters(valuesOf: (name: InsightDimension) => readonly string[]): InsightFilters {
  const chosen = (name: InsightDimension) => [...new Set(valuesOf(name).filter((v) => v !== ""))].map((v) => (v === FILTER_NONE ? null : v));
  return { role: chosen("role"), model: chosen("model"), effort: chosen("effort") };
}

/** A run's values in the filters' dimensions. */
export type DimensionValues = Record<InsightDimension, string | null>;

/** Whether a run's values are among those chosen in every dimension but `except`. */
export function passesFilters(values: DimensionValues, filters: InsightFilters, except?: InsightDimension): boolean {
  return INSIGHT_DIMENSIONS.every((d) => d === except || filters[d].length === 0 || filters[d].includes(values[d]));
}

/** One Insights read: its period and filters, the browser's offset from UTC, and the repo it narrows to. */
export type InsightScope = { period: Period; filters: InsightFilters; tzOffset: number; repo?: string };

/** How many equal-width buckets a histogram has, from its smallest value to its largest. */
export const HISTOGRAM_BUCKETS = 10;
/** How many tools the tool-call list names before it sums the rest as one "other" row. */
export const TOP_TOOLS = 8;
/**
 * The percentile method: nearest rank, the smallest value with at least p% of the values at or
 * below it, so a percentile is always a value that occurred.
 */
export const PERCENTILE_METHOD = "nearest-rank";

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

/** Every calendar day from `from` through `to`, as YYYY-MM-DD, oldest first; none when `from` is after `to`. */
export function daysBetween(from: string, to: string): string[] {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  const count = Math.round((Date.parse(`${to}T00:00:00.000Z`) - start) / DAY_MS) + 1;
  return Array.from({ length: Math.max(count, 0) }, (_, i) => new Date(start + i * DAY_MS).toISOString().slice(0, 10));
}

/** The `top` entries with the most calls, most first then by name, and the rest summed as one "other" row. */
export function topWithOther(calls: ReadonlyMap<string, number>, top: number): { tools: Array<{ tool: string; calls: number }>; other: { tools: number; calls: number } } {
  const ranked = [...calls].map(([tool, n]) => ({ tool, calls: n })).sort((a, b) => b.calls - a.calls || a.tool.localeCompare(b.tool));
  const rest = ranked.slice(top);
  return { tools: ranked.slice(0, top), other: { tools: rest.length, calls: rest.reduce((sum, t) => sum + t.calls, 0) } };
}

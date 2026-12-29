// The figures the reads share: periods and their columns, spreads, intervals, changes and token counts.
import type { UsageAmount, WithTally } from "./amounts.ts";

/** What a chart over time draws one column for. */
export type Granularity = "week" | "day" | "hour";

/** What one column covers, both ends inclusive: days as YYYY-MM-DD, or one hour of a day as YYYY-MM-DDTHH; `partial` marks a week the period's edge cut short. */
export type TimeBucket = { from: string; to: string; partial: boolean };

/** One histogram bucket: the values from `from` up to `to`, the last bucket including `to`. */
export type SpreadBucket = { from: number; to: number; count: number };

/** A measure's spread over the rows that have it, with nearest-rank p50 and p95, the p95 null on too few rows for one; `notMeasured` rows lack it and are in no bucket. */
export type Spread = { count: number; p50: number | null; p95: number | null; max: number | null; buckets: SpreadBucket[]; notMeasured: number };

/** What a measure's values come to: the quartiles are null on fewer than `minSample` of them, when `values` holds each one instead, smallest first, and the 10th and 90th percentiles on too few for one. `notMeasured` rows lack the measure and are in none of these. */
export type MeasureSummary = {
  count: number;
  notMeasured: number;
  median: number | null;
  mean: number | null;
  q1: number | null;
  q3: number | null;
  p10: number | null;
  p90: number | null;
  values: number[] | null;
};

/** The ends of a 95% confidence interval. */
export type Interval = { low: number; high: number };

/** What a compared measure counts: a count, tokens, an amount of money, a duration in milliseconds, or a rate as a share from 0 to 1. */
export type MeasureUnit = "count" | "tokens" | "amount" | "duration" | "rate";

/** Which way a measure gets better; "none" for a measure that is neither, such as how many runs there were. */
export type BetterDirection = "higher" | "lower" | "none";

/** What a value rests on, in words: for one, for many, and for too few of them. */
export type BasisWords = { one: string; many: string; few: string };

/** The word a change is called by. */
export type ChangeWord = "better" | "worse" | "about the same" | "more" | "fewer" | "less" | "up" | "down";

/** A measure's change from Period 1 to a later period, in percent of Period 1, or in percentage points for a rate; `too_few` names what each period rests on, `no_clear_difference` says their intervals overlap or one has none, and `currencies_differ` that two amounts cannot be compared. */
export type MeasureChange =
  | { kind: "no_baseline" }
  | { kind: "no_data" }
  | { kind: "too_few"; before: number; after: number }
  | { kind: "no_clear_difference" }
  | { kind: "currencies_differ" }
  | { kind: "change"; amount: number; scale: "percent" | "points"; direction: "up" | "down" | "flat"; word: ChangeWord };

/** A measure's value in one period, null when nothing was there to measure, the rows it rests on, for a token measure how many of those are main sessions, for a duration, its p90, null on too few rows for one, and, for an amount, what it covers. */
export type ComparedValue = { value: number | null; basis: number; sessions?: number; p90?: number | null; tally?: UsageAmount };

/** A value with the interval around it, null where too little tells one. */
export type IntervalValue = ComparedValue & { interval: Interval | null };

/** An amount with the interval around it, and what it covers. */
export type AmountValue = WithTally<IntervalValue>;

/** Why a read leaves main sessions out: a session's own cost is in no repo, and a session has no effort and no intent. */
export type SessionsLeftOut = "repo" | "effort" | "intent";

/** What every read of counted rows says of its figures: below this many rows, a figure is one of few. */
export type Sampled = { minSample: number };

/** What a read over time says of its columns. */
export type TimedRead = Sampled & { granularity: Granularity };

/** A run's or a day's token counts, summed over its models; never money (trustmybot/tmb#133). */
export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };

/** One model's tokens in a session or a day. */
export type ModelTokens = Tokens & { model: string };

/** What token figures rest on: the runs measured and not, and the main sessions measured and not, never summed together. */
export type TokenCounts = { runs: number; notMeasured: number; sessions: number; sessionsNotMeasured: number };

/** What a read with token figures says of main sessions: why they are left out, empty when they are counted. */
export type WithSessions = { sessionsLeftOut: SessionsLeftOut[] };

/** The first `rows` of a ranked list, and how many are past it. */
export type Listed<T> = { rows: T[]; more: number };

/** The days a period covers, both inclusive, as YYYY-MM-DD. */
export type DayRange = { from: string; to: string };

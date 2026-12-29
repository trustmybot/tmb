// The numbers the Insights page draws (dashboard-charts-design, "Server"): its period and filters,
// its day and week buckets, every percentile and histogram, and Compare Periods' measures and their change,
// computed here and nowhere else.
import { dayOfPlace, placeAt } from "../../local-times.ts";
import { MAX_HOURLY_DAYS, MAX_PERIODS, periodParamNames } from "../../compare-periods.ts";
import { isDay, UNKNOWN_GROUP } from "../../engine/index.ts";
import { type AmountSum, type HeldAmount, isEstimate, type TaskAmountTotal, taskAmountOf } from "./amounts.ts";
import { DAY_MS, MINUTE_MS } from "../../engine/index.ts";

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

/**
 * Period 1 of a comparison, as parsePeriod reads it; when the parameters name none, the 30 days
 * before the last 30, so that it sits right before Period 2's default.
 */
export function parseBaselinePeriod(params: PeriodParams, today: string): Period {
  if (!params.days && !params.from && !params.to) return { from: addDays(today, 1 - 2 * DEFAULT_INSIGHT_RANGE), to: addDays(today, -DEFAULT_INSIGHT_RANGE) };
  return parsePeriod(params, today);
}

/** The periods compared with Period 2, a read's own: Period 1, the baseline, and Periods 3 and on. */
export type ComparedWith = { baseline: Period; later: readonly Period[] };

/** The numbers of the periods, other than Period 2, that the parameters name. */
const comparedNumbers = (params: URLSearchParams): number[] =>
  [...params].flatMap(([name, value]) => (value === "" ? [] : [Number(/^p(\d+)_(?:days|from|to)$/.exec(name)?.[1] ?? 0)])).filter((number) => number === 1 || number > 2);

/** Whether the parameters name any period to compare with. */
export const namesComparedWith = (params: URLSearchParams): boolean => comparedNumbers(params).length > 0;

/**
 * Periods 1, 3 and on from their own parameters, `p1_days` or `p1_from` and `p1_to` and so on, each read as
 * parsePeriod reads `days`, `from` and `to`, and refused by its number: a period past MAX_PERIODS, and one that leaves out the period before it.
 */
export function parseComparedWith(params: URLSearchParams, today: string): ComparedWith {
  const read = (place: number, parse: (params: PeriodParams, today: string) => Period): Period => {
    const names = periodParamNames(place);
    try {
      return parse({ days: params.get(names.days), from: params.get(names.from), to: params.get(names.to) }, today);
    } catch (error) {
      if (error instanceof PeriodError) throw new PeriodError(`Period ${place + 1}: ${error.message.replace(/\b(days|from|to)\b/g, (name) => names[name as keyof typeof names])}`);
      throw error;
    }
  };
  const named = comparedNumbers(params);
  const last = Math.max(2, ...named);
  if (last > MAX_PERIODS) throw new PeriodError(`at most ${MAX_PERIODS} periods are compared, got Period ${last}`);
  const later = Array.from({ length: last - 2 }, (_, i) => i + 2).map((place) => {
    if (!named.includes(place + 1)) throw new PeriodError(`Period ${place + 1} names no days, though Period ${last} is asked for`);
    return read(place, parsePeriod);
  });
  return { baseline: read(0, parseBaselinePeriod), later };
}

/** The days two periods share, both inclusive; null when they share none. */
export function periodOverlap(a: { from: string; to: string }, b: { from: string; to: string }): { from: string; to: string } | null {
  const from = a.from > b.from ? a.from : b.from;
  const to = a.to < b.to ? a.to : b.to;
  return from <= to ? { from, to } : null;
}

/** The fewest rows a figure rests on before the page calls it few, or a comparison too few to compare. */
export const MIN_SAMPLE = 10;
/** The fewest rows a 90th or 95th percentile rests on: under it one or two rows would set it, so none is given. */
export const PERCENTILE_FLOOR = 20;
/** The upper far fence is the third quartile plus this many interquartile ranges; a duration above it is an outlier. */
export const OUTLIER_FENCE = 3;
/** The most rows a card lists, such as outlier runs, stopped runs, tasks or check commands; the rest are counted. */
export const OUTLIER_LIST_LIMIT = 5;
/** How many of the tasks with the most worker runs the page lists. */
export const TOP_RERUN_TASKS = 10;
/** The most tasks one period's strip of the Tokens per task card holds: the last to end. */
export const TASK_STRIP_LIMIT = 200;
/** How many of the newest gate refusals the page lists. */
export const NEWEST_REFUSALS = 20;
/**
 * What a failed check command prints when its worktree was not set up, and not the work, made it
 * fail: a command the shell cannot find, or a package that does not resolve. A relative path that
 * does not resolve is a mistake in the work, so it is left out.
 */
export const SETUP_FAILURE_PATTERNS: readonly RegExp[] = [
  /command not found/i,
  /^\S*sh: \d+: .+: not found$/m,
  /Cannot find (?:module|package) ['"](?!\.)/,
  /ModuleNotFoundError: No module named/,
];

/** Whether a failed check run failed on its worktree's setup: it has failed commands, and each one's output says so. */
export const isSetupFailure = (failedOutputs: readonly string[]): boolean =>
  failedOutputs.length > 0 && failedOutputs.every((output) => SETUP_FAILURE_PATTERNS.some((pattern) => pattern.test(output)));

/** The first `limit` of `rows`, and how many are past the list. */
export const listed = <T>(rows: readonly T[], limit: number = OUTLIER_LIST_LIMIT): { rows: T[]; more: number } => ({ rows: rows.slice(0, limit), more: Math.max(0, rows.length - limit) });

/** A period longer than this many days is drawn by the week when the read names no granularity. */
export const WEEK_DEFAULT_OVER_DAYS = 14;

/** What a chart over time draws one column for. */
export const GRANULARITIES = ["week", "day", "hour"] as const;
export type Granularity = (typeof GRANULARITIES)[number];

/** The granularity the `by` parameter names, null when it names none. Throws PeriodError for any other value. */
export function parseGranularity(by: string | null): Granularity | null {
  if (!by) return null;
  const named = GRANULARITIES.find((g) => g === by);
  if (named === undefined) throw new PeriodError(`by must be one of ${GRANULARITIES.join(", ")}, got ${JSON.stringify(by)}`);
  return named;
}

/** Throws PeriodError for a period too long to draw by the hour; All Time, whose length the parameters do not say, always is. */
export function checkGranularity(granularity: Granularity | null, periods: readonly Period[]): void {
  if (granularity !== "hour") return;
  if (periods.some(({ from, to }) => from === null || daysBetween(from, to).length > MAX_HOURLY_DAYS)) throw new PeriodError(`by=hour takes a period of ${MAX_HOURLY_DAYS} days at most`);
}

/** The granularity a period of `dayCount` days is drawn by when none is named. */
export const defaultGranularity = (dayCount: number): Granularity => (dayCount > WEEK_DEFAULT_OVER_DAYS ? "week" : "day");

/** What one column covers, both ends inclusive: days as YYYY-MM-DD, or one hour of a day as YYYY-MM-DDTHH; `partial` marks a week the period's edge cut short. */
export type TimeBucket = { from: string; to: string; partial: boolean };

export { dayOfPlace, placeAt };

const DAYS_IN_WEEK = 7;
const HOURS_IN_DAY = 24;

/** The Monday of the week `day` falls in. */
export function mondayOf(day: string): string {
  const daysSinceMonday = (new Date(`${day}T00:00:00.000Z`).getUTCDay() + 6) % DAYS_IN_WEEK;
  return addDays(day, -daysSinceMonday);
}

/** `days`, consecutive and oldest first, as one bucket per day, per hour of each, or per week from Monday. */
export function timeBuckets(days: readonly string[], granularity: Granularity): TimeBucket[] {
  if (granularity === "hour") {
    return days.flatMap((day) => Array.from({ length: HOURS_IN_DAY }, (_, hour) => `${day}T${String(hour).padStart(2, "0")}`)).map((hour) => ({ from: hour, to: hour, partial: false }));
  }
  if (granularity === "day") return days.map((day) => ({ from: day, to: day, partial: false }));
  const weeks = new Map<string, string[]>();
  for (const day of days) {
    const monday = mondayOf(day);
    const held = weeks.get(monday);
    if (held === undefined) weeks.set(monday, [day]);
    else held.push(day);
  }
  return [...weeks.values()].map((week) => ({ from: week[0]!, to: week[week.length - 1]!, partial: week.length < DAYS_IN_WEEK }));
}

/** An issue's changes of state, oldest first, each on its local day, or its local hour where the buckets are hours: the first is its opening, and any later opening is a reopening. */
export type IssueTimeline = ReadonlyArray<{ day: string; state: "open" | "closed" }>;

/** One bucket of the backlog: issues opened, reopened ones included, issues closed, and those open at its end; all null for a bucket that ended before the record held issues. */
export type BacklogBucket = TimeBucket & ({ opened: number; closed: number; open: number } | { opened: null; closed: null; open: null });

/** The issues opened and closed in each bucket and open at its end. A bucket that ended before `heldFrom`, the first day the record held an issue, is not measured: issues closed by then were never recorded. */
export function backlogOf(timelines: readonly IssueTimeline[], buckets: readonly TimeBucket[], heldFrom: string | null): BacklogBucket[] {
  const changes = timelines.flat().sort((a, b) => a.day.localeCompare(b.day));
  let next = 0;
  let open = 0;
  return buckets.map((bucket) => {
    const counts = { opened: 0, closed: 0 };
    for (; next < changes.length && changes[next]!.day <= bucket.to; next++) {
      const { day, state } = changes[next]!;
      open += state === "open" ? 1 : -1;
      if (day >= bucket.from) counts[state === "open" ? "opened" : "closed"] += 1;
    }
    return heldFrom === null || bucket.to < heldFrom ? { ...bucket, opened: null, closed: null, open: null } : { ...bucket, ...counts, open };
  });
}

/** How many issues were opened or closed at least once over the buckets `backlogOf` measures. */
export function issuesChangedIn(timelines: readonly IssueTimeline[], buckets: readonly TimeBucket[], heldFrom: string | null): number {
  const measured = buckets.filter((bucket) => heldFrom !== null && bucket.to >= heldFrom);
  const from = measured[0]?.from;
  const to = measured.at(-1)?.to;
  return from === undefined || to === undefined ? 0 : timelines.filter((timeline) => timeline.some(({ day }) => day >= from && day <= to)).length;
}

/** One bucket of a burn-up: the issues of the milestone opened by its end, and those of them closed then; null for a bucket that ended before the record held issues. */
export type BurnUpBucket = TimeBucket & ({ total: number; closed: number } | { total: null; closed: null });

/** A milestone's scope and closed issues at the end of each bucket, from the timelines of the issues it holds today. */
export function burnUpOf(timelines: readonly IssueTimeline[], buckets: readonly TimeBucket[], heldFrom: string | null): BurnUpBucket[] {
  const openedOn = timelines.flatMap((timeline) => timeline[0]?.day ?? []);
  return backlogOf(timelines, buckets, heldFrom).map(({ from, to, partial, open }) => {
    const total = openedOn.filter((day) => day <= to).length;
    return open === null ? { from, to, partial, total: null, closed: null } : { from, to, partial, total, closed: total - open };
  });
}

/** How many hours one block of the weekday by hour chart covers. */
export const HOUR_BLOCK = 3;

/** One weekday, Monday 0, and block of hours, from 0, with the runs started in it and the strength they are drawn in, null for none. */
export type HourCell = { weekday: number; block: number; runs: number; step: number | null };

/** The runs by weekday and block of `block` hours; `steps` holds the most runs each strength stands for. */
export type RunHours = { block: number; steps: number[]; cells: HourCell[] };

/** Every weekday and block of hours, those with no run at 0, from the instants runs started at `tzOffset` minutes east of UTC. */
export function runHoursOf(startedAt: readonly string[], tzOffset: number): RunHours {
  const blocks = HOURS_IN_DAY / HOUR_BLOCK;
  const runs = new Array<number>(DAYS_IN_WEEK * blocks).fill(0);
  for (const at of startedAt) {
    const local = new Date(Date.parse(at) + tzOffset * MINUTE_MS);
    if (Number.isNaN(local.getTime())) continue;
    runs[((local.getUTCDay() + 6) % DAYS_IN_WEEK) * blocks + Math.floor(local.getUTCHours() / HOUR_BLOCK)]! += 1;
  }
  const steps = heatSteps(runs);
  return { block: HOUR_BLOCK, steps, cells: runs.map((count, i) => ({ weekday: Math.floor(i / blocks), block: i % blocks, runs: count, step: heatStepOf(count, steps) })) };
}

/** The issues closed on each day, null for a day before the record held issues, with the strength each count is drawn in, null for none. */
export type ClosesPerDay = { steps: number[]; days: Array<{ day: string; closed: number | null; step: number | null }> };

export function closesPerDayOf(timelines: readonly IssueTimeline[], days: readonly string[], heldFrom: string | null): ClosesPerDay {
  const buckets = backlogOf(timelines, timeBuckets(days, "day"), heldFrom);
  const steps = heatSteps(buckets.map(({ closed }) => closed));
  return { steps, days: buckets.map(({ from, closed }) => ({ day: from, closed, step: heatStepOf(closed, steps) })) };
}

/** What a compared measure counts: a count, tokens, an amount of money, a duration in milliseconds, or a rate as a share from 0 to 1. */
export type MeasureUnit = "count" | "tokens" | "amount" | "duration" | "rate";
/** Which way a measure gets better; "none" for a measure that is neither, such as how many runs there were. */
export type BetterDirection = "higher" | "lower" | "none";

/**
 * How far a change must go before it is called better or worse, else "about the same": in percent of
 * Period 1 for a count, tokens or a duration, in percentage points for a rate.
 */
export const CHANGE_THRESHOLDS = { percent: 5, points: 1 } as const;

export type CompareMeasureKey =
  | "totalTokens"
  | "inputTokens"
  | "outputTokens"
  | "cacheReadTokens"
  | "cacheWriteTokens"
  | "cacheHitShare"
  | "agentRuns"
  | "tokensPerRun"
  | "totalAmount"
  | "amountPerRun"
  | "medianRunDurationMs"
  | "closedTasks"
  | "firstPassRate"
  | "checkPassRate"
  | "toolCallsPerRun";

/** What a value rests on, in words: for one, for many, and for fewer than MIN_SAMPLE of them. */
export type BasisWords = { one: string; many: string; few: string };

/** What a value on fewer than MIN_SAMPLE rows is called, whatever it counts. */
const TOO_FEW = "too few to compare";
const MEASURED_RUNS: BasisWords = { one: "measured run", many: "measured runs", few: TOO_FEW };
const PRICED_RUNS: BasisWords = { one: "priced run", many: "priced runs", few: TOO_FEW };

/** A measure Compare Periods shows: its name, unit, better direction and what its value rests on. */
export type CompareMeasure = { key: CompareMeasureKey; name: string; unit: MeasureUnit; better: BetterDirection; basis: BasisWords };

/** Every measure Compare Periods shows, in the order the table lists them: output tokens lead, since cache reads swamp any total. */
export const COMPARE_MEASURES: readonly CompareMeasure[] = [
  { key: "outputTokens", name: "Output tokens", unit: "tokens", better: "none", basis: MEASURED_RUNS },
  { key: "inputTokens", name: "Input tokens", unit: "tokens", better: "none", basis: MEASURED_RUNS },
  { key: "cacheReadTokens", name: "Cache read tokens", unit: "tokens", better: "none", basis: MEASURED_RUNS },
  { key: "cacheWriteTokens", name: "Cache write tokens", unit: "tokens", better: "none", basis: MEASURED_RUNS },
  { key: "totalTokens", name: "Total tokens", unit: "tokens", better: "none", basis: MEASURED_RUNS },
  { key: "tokensPerRun", name: "Total tokens per run", unit: "tokens", better: "none", basis: MEASURED_RUNS },
  { key: "totalAmount", name: "Amount", unit: "amount", better: "none", basis: PRICED_RUNS },
  { key: "amountPerRun", name: "Amount per run", unit: "amount", better: "none", basis: PRICED_RUNS },
  { key: "cacheHitShare", name: "Cache hit share", unit: "rate", better: "higher", basis: MEASURED_RUNS },
  { key: "agentRuns", name: "Agent runs", unit: "count", better: "none", basis: { one: "run", many: "runs", few: TOO_FEW } },
  { key: "medianRunDurationMs", name: "Median run duration", unit: "duration", better: "lower", basis: { one: "ended run", many: "ended runs", few: TOO_FEW } },
  { key: "closedTasks", name: "Closed tasks", unit: "count", better: "none", basis: { one: "closed task", many: "closed tasks", few: TOO_FEW } },
  { key: "firstPassRate", name: "First-pass review rate", unit: "rate", better: "higher", basis: { one: "reviewed pull request or task", many: "reviewed pull requests and tasks", few: TOO_FEW } },
  { key: "checkPassRate", name: "Check pass rate", unit: "rate", better: "higher", basis: { one: "check run", many: "check runs", few: TOO_FEW } },
  { key: "toolCallsPerRun", name: "Tool calls per run", unit: "count", better: "lower", basis: { one: "run with tool counts", many: "runs with tool counts", few: TOO_FEW } },
];

export type SummaryMeasureKey = "firstCheckRate" | "reopenRate" | "closedTasks" | "medianLeadMs" | "tokensPerClosedIssue" | "outputTokensPerRun" | "waitingOnHuman";

/** A headline measure of the Summary tab; `inAmount` is what a token measure is called, and rests on, as an amount. */
export type SummaryMeasure = { key: SummaryMeasureKey; name: string; unit: MeasureUnit; better: BetterDirection; basis: BasisWords; inAmount?: { name: string; basis: BasisWords } };

/** The Summary tab's headline measures, in the order its tiles stand. */
export const SUMMARY_MEASURES: readonly SummaryMeasure[] = [
  { key: "firstCheckRate", name: "First-time pass rate", unit: "rate", better: "higher", basis: { one: "task with a check run", many: "tasks with a check run", few: TOO_FEW } },
  { key: "reopenRate", name: "Reopen rate", unit: "rate", better: "lower", basis: { one: "task with a check run", many: "tasks with a check run", few: TOO_FEW } },
  { key: "closedTasks", name: "Tasks closed", unit: "count", better: "none", basis: { one: "closed task", many: "closed tasks", few: TOO_FEW } },
  { key: "medianLeadMs", name: "Median lead time", unit: "duration", better: "lower", basis: { one: "pull request", many: "pull requests", few: TOO_FEW } },
  { key: "tokensPerClosedIssue", name: "Output tokens per closed issue", unit: "tokens", better: "none", basis: { one: "closed issue with measured runs", many: "closed issues with measured runs", few: TOO_FEW }, inAmount: { name: "Amount per closed issue", basis: { one: "closed issue with priced runs", many: "closed issues with priced runs", few: TOO_FEW } } },
  { key: "outputTokensPerRun", name: "Median output tokens per run", unit: "tokens", better: "none", basis: MEASURED_RUNS, inAmount: { name: "Median amount per run", basis: PRICED_RUNS } },
  { key: "waitingOnHuman", name: "Waiting on the user", unit: "count", better: "lower", basis: { one: "item waiting now", many: "items waiting now", few: TOO_FEW } },
];

/** The word a change is called by. */
export type ChangeWord = "better" | "worse" | "about the same" | "more" | "fewer" | "less" | "up" | "down";

/**
 * A measure's change from Period 1 to a later period: none without a Period 1 value to measure from, none
 * without a value in the later one, none when either period rests on fewer than MIN_SAMPLE rows, naming both
 * counts, none where their intervals leave it open whether they differ, none between amounts in different currencies, else its amount, in percent of Period 1 or in percentage points for a rate,
 * its direction and its word.
 */
export type MeasureChange =
  | { kind: "no_baseline" }
  | { kind: "no_data" }
  | { kind: "too_few"; before: number; after: number }
  | { kind: "no_clear_difference" }
  | { kind: "currencies_differ" }
  | { kind: "change"; amount: number; scale: "percent" | "points"; direction: "up" | "down" | "flat"; word: ChangeWord };

/**
 * The change of `measure` from `before`, Period 1's value, to `after`, a later period's. A count, tokens, an
 * amount or a duration changes in percent of `before`, so a `before` of zero or none has no baseline; a rate
 * changes in percentage points. Within the threshold the change is "about the same"; past it, better
 * or worse in the measure's own direction, more or fewer for tokens, and more or less for an amount, which are neither good nor bad,
 * or up or down for any other measure with none.
 */
export function measureChange(measure: Pick<CompareMeasure, "unit" | "better">, before: number | null, after: number | null): MeasureChange {
  const rate = measure.unit === "rate";
  if (before === null || (!rate && before === 0)) return { kind: "no_baseline" };
  if (after === null) return { kind: "no_data" };
  const amount = rate ? (after - before) * 100 : ((after - before) / before) * 100;
  const direction = amount > 0 ? "up" : amount < 0 ? "down" : "flat";
  const threshold = rate ? CHANGE_THRESHOLDS.points : CHANGE_THRESHOLDS.percent;
  let word: ChangeWord = "about the same";
  const inputScale = Math.max(Math.abs(before), Math.abs(after));
  const tolerance = Number.EPSILON * inputScale * 100 / (rate ? 1 : Math.abs(before));
  if (Math.abs(amount) - threshold > tolerance) {
    if (measure.unit === "tokens") word = amount > 0 ? "more" : "fewer";
    else if (measure.unit === "amount") word = amount > 0 ? "more" : "less";
    else if (measure.better === "none") word = amount > 0 ? "up" : "down";
    else word = (amount > 0) === (measure.better === "higher") ? "better" : "worse";
  }
  return { kind: "change", amount, scale: rate ? "points" : "percent", direction, word };
}

/**
 * A measure's value in one period, null when nothing was there to measure, how many rows it rests on,
 * for a token measure how many of those are main sessions, and, for a duration, its 90th percentile, null under PERCENTILE_FLOOR.
 */
export type ComparedValue = { value: number | null; basis: number; sessions?: number; p90?: number | null };

/** The ends of a 95% confidence interval. */
export type Interval = { low: number; high: number };
/** The standard normal quantile of a two-sided 95% interval. */
export const INTERVAL_Z = 1.96;
/** The percentiles of the resampled values an interval of the same 95% runs between. */
const INTERVAL_PERCENTILES = { low: 2.5, high: 97.5 } as const;
/** How many times a bootstrap interval resamples, and the seed it draws from, fixed so that a reload shows the same interval. */
export const BOOTSTRAP_RESAMPLES = 2000;
export const BOOTSTRAP_SEED = 20261208;

/** The Wilson score interval of a rate; null of nothing. */
export function wilsonInterval(count: number, total: number): Interval | null {
  if (total === 0) return null;
  const share = count / total;
  const zz = INTERVAL_Z ** 2;
  const centre = share + zz / (2 * total);
  const reach = INTERVAL_Z * Math.sqrt((share * (1 - share)) / total + zz / (4 * total ** 2));
  const scale = 1 + zz / total;
  return { low: count === 0 ? 0 : (centre - reach) / scale, high: count === total ? 1 : (centre + reach) / scale };
}

/** A repeatable stream of numbers from 0 up to 1 (the mulberry32 generator). */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** One value of a measure and the issue its work was for, which a bootstrap keeps together; a mean counts it `weight` times, once when left out. */
export type IssueValue = { issueKey: string; value: number; weight?: number };

/** What a bootstrap estimates again on each resample. */
export type Estimate = "median" | "mean";

/**
 * The percentile bootstrap interval of a median or a mean, resampling whole issues, as the runs of
 * one issue are alike. Null on fewer than two issues, where nothing says how issues differ.
 */
export function bootstrapInterval(values: readonly IssueValue[], estimate: Estimate): Interval | null {
  const issueAt = new Map([...new Set(values.map((v) => v.issueKey))].sort().map((key, i) => [key, i]));
  if (issueAt.size < 2) return null;
  const sorted = values.map(({ issueKey, value, weight = 1 }) => ({ issue: issueAt.get(issueKey)!, value, weight })).sort((a, b) => a.value - b.value);
  const random = seededRandom(BOOTSTRAP_SEED);
  const drawn = new Uint32Array(issueAt.size);
  const estimates = Array.from({ length: BOOTSTRAP_RESAMPLES }, () => {
    drawn.fill(0);
    for (let i = 0; i < drawn.length; i++) drawn[Math.floor(random() * drawn.length)]! += 1;
    let count = 0;
    let weights = 0;
    let sum = 0;
    for (const { issue, value, weight } of sorted) {
      count += drawn[issue]!;
      weights += drawn[issue]! * weight;
      sum += drawn[issue]! * weight * value;
    }
    if (estimate === "mean") return weights === 0 ? 0 : sum / weights;
    let below = 0;
    return sorted.find(({ issue }) => (below += drawn[issue]!) >= count / 2)!.value;
  });
  return { low: percentile(estimates, INTERVAL_PERCENTILES.low)!, high: percentile(estimates, INTERVAL_PERCENTILES.high)! };
}

/** A value with the interval around it, null where too little tells one. */
export type IntervalValue = ComparedValue & { interval: Interval | null };

/** A rate, null when `recorded` says that the record holds no event of the kind it counts: such a rate was never measured, so it is no zero. */
export const rateValue = (count: number, total: number, recorded = true): IntervalValue => (recorded ? { value: total === 0 ? null : count / total, basis: total, interval: wilsonInterval(count, total) } : { value: null, basis: total, interval: null });
export const medianValue = (values: readonly IssueValue[]): IntervalValue => ({ value: percentile(values.map((v) => v.value), 50), basis: values.length, interval: bootstrapInterval(values, "median") });
export function meanValue(values: readonly IssueValue[]): IntervalValue {
  const weights = values.reduce((sum, v) => sum + (v.weight ?? 1), 0);
  return { value: weights === 0 ? null : values.reduce((sum, v) => sum + v.value * (v.weight ?? 1), 0) / weights, basis: values.length, interval: weights === 0 ? null : bootstrapInterval(values, "mean") };
}

/**
 * A period's total. Another such period would have held other issues, more or fewer of them, so its
 * interval takes the issues as arriving at random, each with what it used: the normal interval of a
 * compound Poisson total, whose variance is the sum of the squares of each issue's part.
 */
export function totalValue(values: readonly IssueValue[]): IntervalValue {
  const byIssue = new Map<string, number>();
  for (const { issueKey, value } of values) byIssue.set(issueKey, (byIssue.get(issueKey) ?? 0) + value);
  const parts = [...byIssue.values()];
  const total = parts.reduce((sum, part) => sum + part, 0);
  const reach = INTERVAL_Z * Math.sqrt(parts.reduce((sum, part) => sum + part ** 2, 0));
  return { value: total, basis: values.length, interval: values.length === 0 ? null : { low: Math.max(0, total - reach), high: total + reach } };
}

const overlap = (a: Interval, b: Interval) => a.low <= b.high && b.low <= a.high;

/** The change of `measure` between two groups, called only when both rest on MIN_SAMPLE rows or more and their intervals stand apart. */
export function clearChange(measure: Pick<CompareMeasure, "unit" | "better">, before: IntervalValue, after: IntervalValue): MeasureChange {
  if (before.basis < MIN_SAMPLE || after.basis < MIN_SAMPLE) return { kind: "too_few", before: before.basis, after: after.basis };
  const measured = before.value !== null && after.value !== null;
  if (measured && (before.interval === null || after.interval === null || overlap(before.interval, after.interval))) return { kind: "no_clear_difference" };
  return measureChange(measure, before.value, after.value);
}

/**
 * What a usage figure's amount adds up to and covers: a total per currency, never added together,
 * over the `priced` of its `runs` and the `pricedSessions` of its main `sessions`. What has no price
 * is in no total and never estimated; `partial` when something priced leaves tokens out. `estimates`
 * of the priced runs and `estimatedSessions` of the priced sessions have an amount that is an estimate.
 */
export type UsageAmount = TaskAmountTotal & { sessions: number; pricedSessions: number; estimatedSessions: number };
/** One run, or one main session, `session` naming which, that a usage figure counts, and its amount. */
export type AmountUse = { session: number | null; amount: HeldAmount | null };

export const isPriced = <A extends AmountSum>(amount: A | null): amount is A => amount !== null && amount.totals.length > 0;
export const useOfRun = (amount: HeldAmount | null): AmountUse => ({ session: null, amount });

/** The amount of a figure over `uses`: the one rule for what an amount covers. A main session with several uses counts once, and is priced in part when only some of them are. */
export function usageAmountOf(uses: readonly AmountUse[]): UsageAmount {
  const { totals, partial } = taskAmountOf(uses.map((use) => use.amount));
  const priced = uses.filter((use) => isPriced(use.amount));
  const runsIn = (held: readonly AmountUse[]) => held.filter((use) => use.session === null).length;
  const sessionsIn = (held: readonly AmountUse[]) => new Set(held.flatMap((use) => use.session ?? []));
  const pricedSessions = sessionsIn(priced);
  const estimates = priced.filter((use) => isEstimate(use.amount!));
  const partlyPriced = uses.some((use) => use.session !== null && !isPriced(use.amount) && pricedSessions.has(use.session));
  return { totals, partial: partial || partlyPriced, runs: runsIn(uses), priced: runsIn(priced), estimates: runsIn(estimates), sessions: sessionsIn(uses).size, pricedSessions: pricedSessions.size, estimatedSessions: sessionsIn(estimates).size };
}

export const inOneCurrency = (amount: Pick<UsageAmount, "totals">) => amount.totals.length === 1;

/** Each amount as the one number a statistic takes, its low end, null for one not priced; all null when they are in several currencies, which are never compared. */
export function amountValues(amounts: ReadonlyArray<AmountSum | null>): Array<number | null> {
  const one = new Set(amounts.flatMap((amount) => amount?.totals.map(({ currency }) => currency) ?? [])).size === 1;
  return amounts.map((amount) => (one ? (amount?.totals[0]?.low ?? null) : null));
}

/** A statistic of an amount, over the priced rows in one currency, and what it covers. */
export type WithTally<S> = S & { tally: UsageAmount };
export type AmountValue = WithTally<IntervalValue>;

/** The priced rows as values a bootstrap takes, each by its issue. */
export const amountIssueValues = (rows: ReadonlyArray<{ issueKey: string; amount: AmountSum | null }>): IssueValue[] =>
  amountValues(rows.map((row) => row.amount)).flatMap((value, i) => (value === null ? [] : [{ issueKey: rows[i]!.issueKey, value }]));

const medianAmount = (runs: ReadonlyArray<{ issueKey: string; amount: HeldAmount | null }>): AmountValue => ({ ...medianValue(amountIssueValues(runs)), tally: usageAmountOf(runs.map((run) => useOfRun(run.amount))) });

/** The change between two amounts as clearChange calls it, none when they are not in one currency. */
export function amountChange(before: AmountValue, after: AmountValue): MeasureChange {
  const currencies = new Set([...before.tally.totals, ...after.tally.totals].map(({ currency }) => currency));
  return currencies.size > 1 ? { kind: "currencies_differ" } : clearChange({ unit: "amount", better: "none" }, before, after);
}

/** The columns of a run its filter values are read from. */
export const RUN_DIMENSIONS = ["role", "model", "effort"] as const;
export type RunDimension = (typeof RUN_DIMENSIONS)[number];
/** What a model ID is at each level, widest first: its family and its model, such as Claude and Opus, then the ID itself. */
export const MODEL_LEVELS = ["family", "model", "model_id"] as const;
export type ModelLevel = (typeof MODEL_LEVELS)[number];
/** The dimensions a run has by its model, so a main session that used none has no value in them. */
const OF_MODEL = [...MODEL_LEVELS, "effort"] as const;
/** The Model menu's dimensions, who served the run and then its model's, highest first: a choice in one narrows the values each later one offers. */
export const MODEL_DIMENSIONS = ["vendor", ...OF_MODEL] as const;
/** The dimensions an Insights read filters its runs by: vendor is who served the run, model_id is the model it names, family and model are what the record's list of models says of that ID, billing is the name of how it was billed, the others are columns of the run. */
export const INSIGHT_DIMENSIONS = ["role", ...MODEL_DIMENSIONS, "billing"] as const;
export type InsightDimension = (typeof INSIGHT_DIMENSIONS)[number];
export const isModelLevel = (dimension: InsightDimension): dimension is ModelLevel => (MODEL_LEVELS as readonly InsightDimension[]).includes(dimension);
/** The filter value for runs that name no value in a dimension, such as a run with no effort. */
export const FILTER_NONE = "~none";

/** The filter by what a row's issue is for, which reaches rows that are no run too. */
const INTENT_FILTER = "intent";
const FILTER_NAMES = [...INSIGHT_DIMENSIONS, INTENT_FILTER] as const;
export type FilterName = (typeof FILTER_NAMES)[number];

/** The values chosen per filter, null for "names none"; an empty list keeps every run. */
export type InsightFilters = Record<FilterName, Array<string | null>>;

export const NO_FILTERS: InsightFilters = { role: [], vendor: [], family: [], model: [], model_id: [], effort: [], billing: [], intent: [] };

/** Whether any filter has a value chosen. */
export const hasFilters = (filters: InsightFilters): boolean => FILTER_NAMES.some((name) => filters[name].length > 0);

/** The values one repeated parameter names, null for FILTER_NONE. */
export const parseChosen = (values: readonly string[]): Array<string | null> => [...new Set(values.filter((v) => v !== ""))].map((v) => (v === FILTER_NONE ? null : v));

/** The filters the parameters name: each one's values, repeated, FILTER_NONE for none. */
export function parseFilters(valuesOf: (name: FilterName) => readonly string[]): InsightFilters {
  const chosen = (name: FilterName) => parseChosen(valuesOf(name));
  return { role: chosen("role"), vendor: chosen("vendor"), family: chosen("family"), model: chosen("model"), model_id: chosen("model_id"), effort: chosen("effort"), billing: chosen("billing"), intent: chosen("intent") };
}

/** A run's values in the filters' dimensions. */
export type DimensionValues = Record<InsightDimension, string | null>;

/** A run's values at the levels of its model, each null when it names no model. */
export type ModelLevels = Pick<DimensionValues, ModelLevel>;
export const NO_MODEL_LEVELS: ModelLevels = { family: null, model: null, model_id: null };
/** The levels of a model ID, a part the record's list of models does not tell being UNKNOWN_GROUP. */
export type NamedModel = Record<ModelLevel, string>;

/** The record's list of models, as rows of its `models` table. */
export class ModelList {
  private readonly named: ReadonlyMap<string, NamedModel>;

  constructor(rows: ReadonlyArray<{ id: string; family: string | null; model: string | null }>) {
    this.named = new Map(rows.map(({ id, family, model }) => [id, { family: family || UNKNOWN_GROUP, model: model || UNKNOWN_GROUP, model_id: id }]));
  }

  levelsOf(id: string): NamedModel {
    return this.named.get(id) ?? { family: UNKNOWN_GROUP, model: UNKNOWN_GROUP, model_id: id };
  }

  /** The levels of every model that has `value` at `level`. */
  having(level: ModelLevel, value: string | null): readonly ModelLevels[] {
    if (value === null) return [NO_MODEL_LEVELS];
    return level === "model_id" ? [this.levelsOf(value)] : [...this.named.values()].filter((held) => held[level] === value);
  }
}

/** Whether a run's values are among those chosen in every dimension but `except`; its intent is told apart, by keepsIntents. */
export function passesFilters(values: DimensionValues, filters: InsightFilters, except?: FilterName): boolean {
  return INSIGHT_DIMENSIONS.every((d) => d === except || filters[d].length === 0 || filters[d].includes(values[d]));
}

/** Why a read leaves main sessions out: a session's own cost is in no repo, and a session has no effort and no intent. */
export type SessionsLeftOut = "repo" | "effort" | "intent";

/** Whether the intents chosen keep main sessions, which work on no one issue: only "No intent" does. */
const intentKeepsSessions = ({ intent }: InsightFilters) => intent.length === 0 || intent.includes(null);

/** What in the scope leaves main sessions out of its token figures; empty when they are counted. */
export function sessionsLeftOut(scope: Pick<InsightScope, "repo" | "filters">): SessionsLeftOut[] {
  return [...(scope.repo === undefined ? [] : ["repo" as const]), ...(scope.filters.effort.length === 0 ? [] : ["effort" as const]), ...(intentKeepsSessions(scope.filters) ? [] : ["intent" as const])];
}

/** A session's values in the filters' dimensions: its role, who served it, how it was billed, and every model its cost names. */
export type SessionValues = { role: string; vendor: string | null; billing: string; models: readonly NamedModel[] };

/** A session's filter values, one set per model its cost names, or one that names none. */
export const sessionDimensionValues = ({ role, vendor, billing, models }: SessionValues): DimensionValues[] => (models.length === 0 ? [NO_MODEL_LEVELS] : models).map((levels) => ({ role, vendor, ...levels, effort: null, billing }));

/** Whether the filters, but `except`'s, keep a session: by its role, its vendor, its billing and any one of its models; an effort filter, or an intent, keeps no session, and a choice of family, model or model ID, or of none recorded, keeps none that used no tokens. */
export function sessionPassesFilters(session: SessionValues, filters: InsightFilters, except?: FilterName): boolean {
  if (except !== "intent" && !intentKeepsSessions(filters)) return false;
  if (except !== "effort" && filters.effort.length > 0) return false;
  if (session.models.length === 0 && OF_MODEL.some((d) => d !== except && filters[d].length > 0)) return false;
  return sessionDimensionValues(session).some((values) => passesFilters(values, { ...filters, effort: [] }, except));
}

/** Whether the choices above `dimension` leave `values` among those it offers; nothing narrows the role or the billing. */
export function offeredUnder(values: Partial<DimensionValues>, dimension: InsightDimension, filters: InsightFilters): boolean {
  const above = MODEL_DIMENSIONS.slice(0, Math.max(0, MODEL_DIMENSIONS.findIndex((d) => d === dimension)));
  return above.every((d) => filters[d].length === 0 || values[d] === undefined || filters[d].includes(values[d]));
}

/** Whether a chosen value no run or session holds can still stand under the choices above it: a model by what the record's list says of it, unless the list has none such; any vendor may serve any. */
export function canStandUnder(value: string | null, dimension: InsightDimension, filters: InsightFilters, models: ModelList): boolean {
  if (!isModelLevel(dimension)) return true;
  const having = models.having(dimension, value);
  return having.length === 0 || having.some((levels) => offeredUnder(levels, dimension, filters));
}

/** One Insights read: its period and filters, the browser's offset from UTC, the repo it narrows to, and what a chart over time draws a column for, by the period's length when left out. */
export type InsightScope = { period: Period; filters: InsightFilters; tzOffset: number; repo?: string; granularity?: Granularity | null };

/** How many equal-width buckets a histogram has, from its smallest value to its largest. */
export const HISTOGRAM_BUCKETS = 10;
/** How many tools the tool-call list names before it sums the rest as one "other" row. */
export const TOP_TOOLS = 8;
/**
 * The percentile method: nearest rank, the smallest value with at least p% of the values at or
 * below it, so a percentile is always a value that occurred.
 */
export const PERCENTILE_METHOD = "nearest-rank";

/** The bucket a value from `min` to `max` falls in. */
const bucketIndex = (value: number, min: number, max: number) => (min === max ? 0 : Math.min(Math.floor((value - min) / ((max - min) / HISTOGRAM_BUCKETS)), HISTOGRAM_BUCKETS - 1));

/** The rows each bucket of a histogram of their values holds, the buckets as `histogram` makes them. */
export function rowsPerBucket<T>(rows: readonly T[], valueOf: (row: T) => number): T[][] {
  const values = rows.map(valueOf);
  const [min, max] = [Math.min(...values), Math.max(...values)];
  const held: T[][] = histogram(values).map(() => []);
  rows.forEach((row, i) => held[bucketIndex(values[i]!, min, max)]!.push(row));
  return held;
}

/** One histogram bucket: the values from `from` up to `to`, the last bucket including `to`. */
export type HistogramBucket = { from: number; to: number; count: number };

/** A measure's spread: its histogram with p50, p95, null under PERCENTILE_FLOOR, and max, over the values that exist, and how many rows lack it. */
export type Spread = { count: number; p50: number | null; p95: number | null; max: number | null; buckets: HistogramBucket[]; notMeasured: number };

/** The nearest-rank `p`th percentile of `values`; null when there are none. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1]!;
}

/** A percentile near an end of `values`, the 10th, 90th or 95th; null under PERCENTILE_FLOOR of them. */
export const highPercentile = (values: readonly number[], p: 10 | 90 | 95): number | null => (values.length < PERCENTILE_FLOOR ? null : percentile(values, p));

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
  for (const value of values) buckets[bucketIndex(value, min, max)]!.count += 1;
  return buckets;
}

/** The spread of the values that exist; `notMeasured` rows lacked the measure and are in no bucket or percentile. */
export function spreadOf(values: readonly number[], notMeasured: number): Spread {
  return {
    count: values.length,
    p50: percentile(values, 50),
    p95: highPercentile(values, 95),
    max: values.length === 0 ? null : Math.max(...values),
    buckets: histogram(values),
    notMeasured,
  };
}

/** One ended run: what a duration card needs to name it and link to it. */
export type TimedRun = { runId: string; taskId: string | null; taskTitle: string | null; startedAt: string; durationMs: number };

/**
 * The spread of run durations: the median and p90, null under PERCENTILE_FLOOR, over every ended run; the histogram over those up
 * to `fence`, the upper far fence; and the `outlierCount` runs above it, the longest OUTLIER_LIST_LIMIT named.
 */
export type DurationSpread = {
  count: number;
  p50: number | null;
  p90: number | null;
  fence: number | null;
  buckets: HistogramBucket[];
  outliers: TimedRun[];
  outlierCount: number;
  notMeasured: number;
};

/** The upper far fence of `values`: the third quartile plus OUTLIER_FENCE interquartile ranges; null when there are none. */
export function upperFarFence(values: readonly number[]): number | null {
  const q1 = percentile(values, 25);
  const q3 = percentile(values, 75);
  return q1 === null || q3 === null ? null : q3 + OUTLIER_FENCE * (q3 - q1);
}

export function durationSpreadOf(runs: readonly TimedRun[], notMeasured: number): DurationSpread {
  const values = runs.map((run) => run.durationMs);
  const fence = upperFarFence(values);
  const outliers = runs.filter((run) => fence !== null && run.durationMs > fence).sort((a, b) => b.durationMs - a.durationMs || a.runId.localeCompare(b.runId));
  return {
    count: values.length,
    p50: percentile(values, 50),
    p90: highPercentile(values, 90),
    fence,
    buckets: histogram(values.filter((ms) => fence !== null && ms <= fence)),
    outliers: outliers.slice(0, OUTLIER_LIST_LIMIT),
    outlierCount: outliers.length,
    notMeasured,
  };
}

/** Each name's slot, its place in their alphabetical order: a chart draws a series by it, so the look follows the name and not the answer. */
export const slotsOf = (names: Iterable<string>): Map<string, number> => new Map([...new Set(names)].sort((a, b) => a.localeCompare(b)).map((name, slot) => [name, slot]));

/** What one role used in one run, or in one main session, `session` naming which and null for a run. */
export type RoleUse = AmountUse & { role: string; outputTokens: number };
/** One role's output tokens and amount, each with its part of every role's, null of nothing or of several currencies, over its measured runs and main sessions. */
export type RoleTokens = { role: string; slot: number; runs: number; sessions: number; outputTokens: number; share: number | null; amount: UsageAmount; amountShare: number | null };

/** An amount's part of `whole`; null when it has none, or when `whole` is in several currencies. */
export const amountShareOf = (amount: UsageAmount, whole: UsageAmount): number | null => {
  const [part, total] = [amount.totals[0]?.low, whole.totals[0]?.low];
  return part === undefined || !total || !inOneCurrency(whole) ? null : part / total;
};

/** The output tokens and the amount of each role, most tokens first; a main session with several uses counts once. */
export function roleTokensOf(uses: readonly RoleUse[], slots: ReadonlyMap<string, number>): RoleTokens[] {
  const total = uses.reduce((sum, use) => sum + use.outputTokens, 0);
  const whole = usageAmountOf(uses);
  return [...Map.groupBy(uses, (use) => use.role)]
    .map(([role, held]) => {
      const outputTokens = held.reduce((sum, use) => sum + use.outputTokens, 0);
      const amount = usageAmountOf(held);
      return {
        role,
        slot: slots.get(role)!,
        runs: amount.runs,
        sessions: amount.sessions,
        outputTokens,
        share: total === 0 ? null : outputTokens / total,
        amount,
        amountShare: amountShareOf(amount, whole),
      };
    })
    .sort((a, b) => b.outputTokens - a.outputTokens || a.slot - b.slot);
}

/** The label group the work mix is read by when none is named, and the one its heatmap always reads. */
export const DEFAULT_LABEL_GROUP = "area";
/** How many of the issues that used the most the page lists, and whose share of the tokens it gives. */
export const TOP_ISSUES = 10;
/** How many steps of strength a heatmap's cells take, each an equal part of the way to the largest. */
export const HEAT_STEPS = 5;

/** The group of a label, the part before its first slash; null for a label of no group. */
export function labelGroupOf(label: string): string | null {
  const slash = label.indexOf("/");
  return slash > 0 && slash < label.length - 1 ? label.slice(0, slash) : null;
}

/** An issue as the work mix groups it: its type and labels as they stand now. */
export type WorkIssue = { id: string; title: string; type: string | null; labels: readonly string[] };
/** A run as the work mix counts it: the issue of its task, null for none, its tokens and time, null when not measured, and its amount. */
export type WorkRun = { issueId: string | null; outputTokens: number | null; totalTokens: number | null; durationMs: number | null; amount: HeldAmount | null };
/** What a group of runs adds up to: tokens over its measured runs, null when it has none, run time over its ended ones, its part of every run's output tokens, its amount over its priced ones, and that amount's part of every run's. */
export type WorkTally = { runs: number; notMeasured: number; issues: number; outputTokens: number | null; totalTokens: number | null; durationMs: number | null; notEnded: number; share: number | null; amount: UsageAmount; amountShare: number | null };
/** One label or type, null for the issues that have none, at its slot among the names the record holds. */
export type WorkName = { name: string | null; slot: number };
/** Output tokens per measured issue, or the amount per issue with a priced run: the median, the quartiles and the mean, all null on fewer than MIN_SAMPLE such runs. */
export type PerIssue = { issues: number; median: number | null; q1: number | null; q3: number | null; mean: number | null };
/** An area and type with runs; `step` is its strength by tokens and `amountStep` by amount, from 1 to HEAT_STEPS, null when it has none to show. */
export type WorkCell = WorkTally & { area: string | null; type: string | null; step: number | null; amountStep: number | null };

export type WorkMix = {
  /** Every run's amount: of tasks, with no issue, and of pull request reviews. */
  amount: UsageAmount;
  labelGroup: string;
  /** Every label group the record holds, the default one always among them. */
  labelGroups: string[];
  /** The runs of tasks, each once. */
  taskRuns: WorkTally;
  /** The runs with neither a task nor a review. */
  withoutIssue: WorkTally;
  /** The reviews of a whole pull request, in no other group; `issues` are those of the tasks judged. `notInPullRequest` of them judged work in no pull request yet. */
  pullRequestReviews: WorkTally & { notInPullRequest: number };
  /** The task runs whose issue has a label of the group, an area, and a type. */
  coverage: { labelled: number; withArea: number; typed: number };
  /** The issues counted under each of their several labels of the group, and under each of their several areas. */
  counted: { severalLabels: number; severalAreas: number };
  labels: Array<WorkName & WorkTally>;
  types: Array<WorkName & WorkTally & { perIssue: PerIssue; perIssueAmount: PerIssue }>;
  areaByType: { areas: WorkName[]; types: WorkName[]; cells: WorkCell[]; steps: number[]; amountSteps: number[] };
  /** Every issue with a run, most output tokens first, those not measured last; `labels` are its labels of the group. */
  issues: Array<WorkTally & { id: string; title: string; type: string | null; labels: string[] }>;
  /** The first TOP_ISSUES measured issues' part of every run's output tokens. */
  topIssues: { count: number; share: number | null };
  /** The same of the TOP_ISSUES issues with the largest amount, by their part of every run's amount. */
  topIssuesByAmount: { count: number; share: number | null };
};

export const sumOf = (values: ReadonlyArray<number | null>): number | null => {
  const measured = values.filter((value) => value !== null);
  return measured.length === 0 ? null : measured.reduce((sum, value) => sum + value, 0);
};

function perIssueOf(runs: ReadonlyArray<{ issueId: string | null; value: number | null }>): PerIssue {
  const measured = Map.groupBy(runs.filter((run) => run.value !== null), (run) => run.issueId);
  const values = [...measured.values()].map((held) => sumOf(held.map((run) => run.value))!);
  const measuredRuns = [...measured.values()].reduce((sum, held) => sum + held.length, 0);
  if (measuredRuns < MIN_SAMPLE) return { issues: values.length, median: null, q1: null, q3: null, mean: null };
  return { issues: values.length, median: percentile(values, 50), q1: percentile(values, 25), q3: percentile(values, 75), mean: sumOf(values)! / values.length };
}

/** The upper bounds of HEAT_STEPS equal steps up to the largest of `values`; none when nothing is above 0. */
export function heatSteps(values: ReadonlyArray<number | null>): number[] {
  const max = Math.max(0, ...values.filter((value) => value !== null));
  return max === 0 ? [] : Array.from({ length: HEAT_STEPS }, (_, i) => (max * (i + 1)) / HEAT_STEPS);
}

/** The step `value` falls in, from 1; null when there is none to show. */
export const heatStepOf = (value: number | null, steps: readonly number[]): number | null => (value === null || value === 0 || steps.length === 0 ? null : Math.min(steps.findIndex((upTo) => value <= upTo) + 1 || steps.length, steps.length));

/**
 * Where the runs' tokens and time went. `issues` are all the record holds in the scope, whatever the
 * period, so that groups and slots do not change with it. An issue with several labels of a group
 * counts under each; one with none, or no type, under null.
 */
export function workMixOf(taskRuns: readonly WorkRun[], apart: { withoutIssue: readonly WorkRun[]; pullRequestReviews: readonly WorkRun[]; reviewedIssues: number; notInPullRequest: number }, issues: readonly WorkIssue[], labelGroup: string): WorkMix {
  const everyRun = [...taskRuns, ...apart.withoutIssue, ...apart.pullRequestReviews];
  const amountOf = (runs: readonly WorkRun[]) => usageAmountOf(runs.map((run) => useOfRun(run.amount)));
  const whole = amountOf(everyRun);
  const total = sumOf(everyRun.map((run) => run.outputTokens));
  const shareOf = (tokens: number | null) => (tokens === null || total === null || total === 0 ? null : tokens / total);
  const tally = (runs: readonly WorkRun[]): WorkTally => {
    const outputTokens = sumOf(runs.map((run) => run.outputTokens));
    const amount = amountOf(runs);
    return {
      runs: runs.length,
      notMeasured: runs.filter((run) => run.outputTokens === null).length,
      issues: new Set(runs.flatMap((run) => run.issueId ?? [])).size,
      outputTokens,
      totalTokens: sumOf(runs.map((run) => run.totalTokens)),
      durationMs: sumOf(runs.map((run) => run.durationMs)),
      notEnded: runs.filter((run) => run.durationMs === null).length,
      share: shareOf(outputTokens),
      amount,
      amountShare: amountShareOf(amount, whole),
    };
  };
  const issueOf = new Map(issues.map((issue) => [issue.id, issue]));
  const heldIn = (group: string, issue: WorkIssue) => [...new Set(issue.labels.filter((label) => labelGroupOf(label) === group))];
  const labelsOf = (group: string) => (run: WorkRun) => heldIn(group, issueOf.get(run.issueId!)!);
  const typesOf = (run: WorkRun) => issueOf.get(run.issueId!)!.type ?? [];
  const orNone = (names: readonly string[]): Array<string | null> => (names.length === 0 ? [null] : [...names]);
  const slotIn = (names: Iterable<string>) => {
    const slots = slotsOf(names);
    return (name: string | null) => (name === null ? slots.size : slots.get(name)!);
  };
  const labelSlot = slotIn(issues.flatMap((issue) => heldIn(labelGroup, issue)));
  const areaSlot = slotIn(issues.flatMap((issue) => heldIn(DEFAULT_LABEL_GROUP, issue)));
  const typeSlot = slotIn(issues.flatMap((issue) => issue.type ?? []));
  const grouped = (namesOf: (run: WorkRun) => string | readonly string[]) => {
    const groups = new Map<string | null, WorkRun[]>();
    for (const run of taskRuns) for (const name of orNone([namesOf(run)].flat())) groups.set(name, [...(groups.get(name) ?? []), run]);
    return groups;
  };
  const mostFirst = <T extends WorkTally>(a: T, b: T) => (b.outputTokens ?? -1) - (a.outputTokens ?? -1);
  const bySlot = (a: WorkName, b: WorkName) => a.slot - b.slot;

  const ranked = [...Map.groupBy(taskRuns, (run) => run.issueId!)]
    .map(([id, runs]) => {
      const issue = issueOf.get(id)!;
      return { id, title: issue.title, type: issue.type, labels: heldIn(labelGroup, issue), ...tally(runs) };
    })
    .sort((a, b) => mostFirst(a, b) || a.id.localeCompare(b.id));
  const top = ranked.filter((issue) => issue.outputTokens !== null).slice(0, TOP_ISSUES);
  const drawnAmount = (tally: WorkTally) => (inOneCurrency(whole) ? (tally.amount.totals[0]?.low ?? null) : null);
  const topByAmount = ranked.filter((issue) => drawnAmount(issue) !== null).sort((a, b) => drawnAmount(b)! - drawnAmount(a)!).slice(0, TOP_ISSUES);

  const areas = grouped(labelsOf(DEFAULT_LABEL_GROUP));
  const cells = [...areas].flatMap(([area, runs]) => [...Map.groupBy(runs, (run) => issueOf.get(run.issueId!)!.type)].map(([type, held]) => ({ area, type, ...tally(held) })));
  const steps = heatSteps(cells.map((cell) => cell.outputTokens));
  const amountSteps = heatSteps(cells.map(drawnAmount));
  const types = grouped(typesOf);
  const several = (group: string) => ranked.filter((issue) => heldIn(group, issueOf.get(issue.id)!).length > 1).length;

  const perIssue = (runs: readonly WorkRun[]) => {
    const amounts = amountValues(runs.map((run) => run.amount));
    return { perIssue: perIssueOf(runs.map(({ issueId, outputTokens }) => ({ issueId, value: outputTokens }))), perIssueAmount: perIssueOf(runs.map(({ issueId }, i) => ({ issueId, value: amounts[i]! }))) };
  };

  return {
    amount: whole,
    labelGroup,
    labelGroups: [...new Set([DEFAULT_LABEL_GROUP, ...issues.flatMap((issue) => issue.labels.flatMap((label) => labelGroupOf(label) ?? []))])].sort((a, b) => Number(b === DEFAULT_LABEL_GROUP) - Number(a === DEFAULT_LABEL_GROUP) || a.localeCompare(b)),
    taskRuns: tally(taskRuns),
    withoutIssue: tally(apart.withoutIssue),
    pullRequestReviews: { ...tally(apart.pullRequestReviews), issues: apart.reviewedIssues, notInPullRequest: apart.notInPullRequest },
    coverage: {
      labelled: taskRuns.filter((run) => labelsOf(labelGroup)(run).length > 0).length,
      withArea: taskRuns.length - (areas.get(null)?.length ?? 0),
      typed: taskRuns.length - (types.get(null)?.length ?? 0),
    },
    counted: { severalLabels: several(labelGroup), severalAreas: several(DEFAULT_LABEL_GROUP) },
    labels: [...grouped(labelsOf(labelGroup))].map(([name, runs]) => ({ name, slot: labelSlot(name), ...tally(runs) })).sort((a, b) => mostFirst(a, b) || bySlot(a, b)),
    types: [...types].map(([name, runs]) => ({ name, slot: typeSlot(name), ...tally(runs), ...perIssue(runs) })).sort((a, b) => mostFirst(a, b) || bySlot(a, b)),
    areaByType: {
      areas: [...areas.keys()].map((name) => ({ name, slot: areaSlot(name) })).sort(bySlot),
      types: [...types.keys()].map((name) => ({ name, slot: typeSlot(name) })).sort(bySlot),
      cells: cells.map((cell) => ({ ...cell, step: heatStepOf(cell.outputTokens, steps), amountStep: heatStepOf(drawnAmount(cell), amountSteps) })),
      steps,
      amountSteps,
    },
    issues: ranked,
    topIssues: { count: top.length, share: shareOf(sumOf(top.map((issue) => issue.outputTokens))) },
    topIssuesByAmount: { count: topByAmount.length, share: sumOf(topByAmount.map((issue) => issue.amountShare)) },
  };
}

/**
 * What the values of a measure come to: the median and the mean beside it, the quartiles from
 * MIN_SAMPLE values, the 10th and 90th percentiles from PERCENTILE_FLOOR, and, under MIN_SAMPLE, every
 * value on its own, smallest first. `notMeasured` rows lack the measure and are in none of these.
 */
export type Summary = {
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

export function summaryOf(values: readonly number[], notMeasured: number): Summary {
  const few = values.length < MIN_SAMPLE;
  return {
    count: values.length,
    notMeasured,
    median: percentile(values, 50),
    mean: values.length === 0 ? null : sumOf(values)! / values.length,
    q1: few ? null : percentile(values, 25),
    q3: few ? null : percentile(values, 75),
    p10: highPercentile(values, 10),
    p90: highPercentile(values, 90),
    values: few ? [...values].sort((a, b) => a - b) : null,
  };
}

/** What the models read groups its runs by. */
type RunGrouping = "vendor" | ModelLevel;

/** A run as the models read counts it; its tokens and time are null when not measured, `vendor` is who served it, and `issueKey` names its issue, else the feature branch it judged, else itself. */
export type ModelRun = Pick<DimensionValues, RunGrouping> & { host: string | null; role: string; taskId: string | null; issueKey: string; outputTokens: number | null; totalTokens: number | null; durationMs: number | null; amount: HeldAmount | null };
/** Tokens, time and amount per run, or per task. */
export type ModelMeasures = { outputTokens: Summary; totalTokens: Summary; durationMs: Summary; amount: WithTally<Summary> };
/** The runs of one role on one host by one model, family or vendor; `name` is null for runs that name no model or no vendor. Tasks are those of its runs, a task with a run not measured being not measured itself, and `withoutTask` runs have none. */
export type ModelGroup = { host: string | null; role: string; name: string | null; slot: number; runs: number; few: boolean; perRun: ModelMeasures; tasks: number; withoutTask: number; perTask: ModelMeasures };
/** A vendor's, a family's or a model's part of one role's runs, and of their output tokens, on every host, each host named; the name is null for runs whose vendor, or model, is not recorded, the tokens when no run of it was measured. */
export type RunShare = { name: string | null; slot: number; runs: number; share: number; outputTokens: number | null; tokenShare: number | null; hosts: Array<string | null> };
/** `outputTokens` sums the `measured` of the runs. */
export type RoleShares = { role: string; runs: number; measured: number; outputTokens: number | null; vendors: RunShare[]; families: RunShare[]; models: RunShare[] };
/** A main session's use of one model, as one of the units of a SessionGroup. */
export type ModelSession = { host: string; role: string; model: string; outputTokens: number; totalTokens: number; amount: HeldAmount | null };
/** The main sessions of one role on one host that used a model, apart from every run. */
export type SessionGroup = { host: string; role: string; name: string; slot: number; sessions: number; outputTokens: Summary; totalTokens: Summary; amount: WithTally<Summary> };

export type ModelsMix = {
  runs: number;
  /** Every run's amount. */
  amount: UsageAmount;
  /** The runs whose tokens were not measured, and those with no end. */
  notMeasured: number;
  notEnded: number;
  /** Each role's runs by vendor, by family and by model, most first. */
  shares: RoleShares[];
  modelIds: ModelGroup[];
  models: ModelGroup[];
  families: ModelGroup[];
  vendors: ModelGroup[];
  sessions: SessionGroup[];
};

const MODEL_MEASURES = ["outputTokens", "totalTokens", "durationMs"] as const;

export const byNameNoneLast = (a: string | null, b: string | null) => Number(a === null) - Number(b === null) || (a ?? "").localeCompare(b ?? "");

const summaryOfHeld = (held: ReadonlyArray<number | null>): Summary => {
  const values = held.filter((value) => value !== null);
  return summaryOf(values, held.length - values.length);
};

/** The spread of the rows' amounts, over `uses`, the runs or main sessions they are made of. */
export const amountSummary = (amounts: ReadonlyArray<AmountSum | null>, uses: readonly AmountUse[]): WithTally<Summary> => ({ ...summaryOfHeld(amountValues(amounts)), tally: usageAmountOf(uses) });

const measuresOf = (rows: ReadonlyArray<Pick<ModelRun, (typeof MODEL_MEASURES)[number]> & { amount: AmountSum | null }>, runs: ReadonlyArray<Pick<ModelRun, "amount">>): ModelMeasures => ({
  outputTokens: summaryOfHeld(rows.map((row) => row.outputTokens)),
  totalTokens: summaryOfHeld(rows.map((row) => row.totalTokens)),
  durationMs: summaryOfHeld(rows.map((row) => row.durationMs)),
  amount: amountSummary(rows.map((row) => row.amount), runs.map((run) => useOfRun(run.amount))),
});

/** Each task as the sum of its runs, null in a measure that any of them lacks, and in amount when any has no price. */
const taskSums = (runs: readonly ModelRun[]) =>
  [...Map.groupBy(runs.filter((run) => run.taskId !== null), (run) => run.taskId).values()].map((held) => {
    const whole = (measure: (typeof MODEL_MEASURES)[number]) => (held.some((run) => run[measure] === null) ? null : sumOf(held.map((run) => run[measure])));
    return { outputTokens: whole("outputTokens"), totalTokens: whole("totalTokens"), durationMs: whole("durationMs"), amount: held.every((run) => isPriced(run.amount)) ? taskAmountOf(held.map((run) => run.amount)) : null };
  });

/**
 * How the runs divide by model ID, by model, by family and by who served them, each role and each host apart.
 * `recorded` are all the names of each kind the record holds in the scope, whatever the period, so that a slot does not change with it.
 */
export function modelsMixOf(runs: readonly ModelRun[], sessions: readonly ModelSession[], recorded: Readonly<Record<RunGrouping, readonly string[]>>): ModelsMix {
  const slotIn = (names: readonly string[]) => {
    const slots = slotsOf(names);
    return (name: string | null) => (name === null ? slots.size : slots.get(name)!);
  };
  const slotOf = { vendor: slotIn(recorded.vendor), family: slotIn(recorded.family), model: slotIn(recorded.model), model_id: slotIn(recorded.model_id) };

  const groupsBy = (grouping: RunGrouping): ModelGroup[] =>
    [...Map.groupBy(runs, (run) => JSON.stringify([run.role, run.host, run[grouping]])).values()]
      .map((held) => {
        const tasks = taskSums(held);
        const name = held[0]![grouping];
        return {
          host: held[0]!.host,
          role: held[0]!.role,
          name,
          slot: slotOf[grouping](name),
          runs: held.length,
          few: held.length < MIN_SAMPLE,
          perRun: measuresOf(held, held),
          tasks: tasks.length,
          withoutTask: held.filter((run) => run.taskId === null).length,
          perTask: measuresOf(tasks, held.filter((run) => run.taskId !== null)),
        };
      })
      .sort((a, b) => a.role.localeCompare(b.role) || byNameNoneLast(a.host, b.host) || b.runs - a.runs || a.slot - b.slot);

  const outputOf = (held: readonly ModelRun[]) => sumOf(held.map((run) => run.outputTokens));
  const sharesBy = (held: readonly ModelRun[], grouping: RunGrouping): RunShare[] => {
    const whole = outputOf(held);
    return [...Map.groupBy(held, (run) => run[grouping])]
      .map(([name, of]) => {
        const outputTokens = outputOf(of);
        return { name, slot: slotOf[grouping](name), runs: of.length, share: of.length / held.length, outputTokens, tokenShare: outputTokens === null || !whole ? null : outputTokens / whole, hosts: [...new Set(of.map((run) => run.host))].sort(byNameNoneLast) };
      })
      .sort((a, b) => b.runs - a.runs || a.slot - b.slot);
  };

  return {
    runs: runs.length,
    amount: usageAmountOf(runs.map((run) => useOfRun(run.amount))),
    notMeasured: runs.filter((run) => run.outputTokens === null).length,
    notEnded: runs.filter((run) => run.durationMs === null).length,
    shares: [...Map.groupBy(runs, (run) => run.role)]
      .map(([role, held]) => ({ role, runs: held.length, measured: held.filter((run) => run.outputTokens !== null).length, outputTokens: outputOf(held), vendors: sharesBy(held, "vendor"), families: sharesBy(held, "family"), models: sharesBy(held, "model") }))
      .sort((a, b) => a.role.localeCompare(b.role)),
    modelIds: groupsBy("model_id"),
    models: groupsBy("model"),
    families: groupsBy("family"),
    vendors: groupsBy("vendor"),
    sessions: [...Map.groupBy(sessions, ({ host, role, model }) => JSON.stringify([role, host, model])).values()]
      .map((held) => ({
        host: held[0]!.host,
        role: held[0]!.role,
        name: held[0]!.model,
        slot: slotOf.model_id(held[0]!.model),
        sessions: held.length,
        outputTokens: summaryOf(held.map((session) => session.outputTokens), 0),
        totalTokens: summaryOf(held.map((session) => session.totalTokens), 0),
        amount: amountSummary(held.map((session) => session.amount), held.map((session, i) => ({ session: i, amount: session.amount }))),
      }))
      .sort((a, b) => a.role.localeCompare(b.role) || a.host.localeCompare(b.host) || b.sessions - a.sessions || a.slot - b.slot),
  };
}

/** One host's runs of one role, null for runs that name no host, at its slot among the hosts the record holds. */
export type HostGroup = { host: string | null; slot: number; runs: number; share: number; outputTokens: Summary; durationMs: Summary; amount: WithTally<Summary> };
/** A checked task under the host of the worker run its first check run judged. */
export type HostTask = { host: string | null; passed: boolean };
/** The tasks of one host whose first check run passed, of those that have one. */
export type HostPassRate = { host: string | null; slot: number; passed: number; tasks: number; interval: Interval | null };

export type HostsMix = {
  runs: number;
  /** Every run's amount. */
  amount: UsageAmount;
  /** The runs whose tokens were not measured, and those with no end. */
  notMeasured: number;
  notEnded: number;
  /** Each role's runs by host, most first: roles do different work, so their figures are never pooled. */
  roles: Array<{ role: string; runs: number; hosts: HostGroup[] }>;
  firstChecks: HostPassRate[];
};

/**
 * How the runs of each role, and the first check runs of tasks, divide by host. `recorded` are all
 * the hosts the record holds in the scope, whatever the period, so that a slot does not change with it.
 */
export function hostsMixOf(runs: ReadonlyArray<Pick<ModelRun, "host" | "role" | "outputTokens" | "durationMs" | "amount">>, tasks: readonly HostTask[], recorded: Iterable<string>): HostsMix {
  const slots = slotsOf(recorded);
  const slotOf = (host: string | null) => (host === null ? slots.size : slots.get(host)!);
  return {
    runs: runs.length,
    amount: usageAmountOf(runs.map((run) => useOfRun(run.amount))),
    notMeasured: runs.filter((run) => run.outputTokens === null).length,
    notEnded: runs.filter((run) => run.durationMs === null).length,
    roles: [...Map.groupBy(runs, (run) => run.role)]
      .map(([role, ofRole]) => ({
        role,
        runs: ofRole.length,
        hosts: [...Map.groupBy(ofRole, (run) => run.host)]
          .map(([host, held]) => ({ host, slot: slotOf(host), runs: held.length, share: held.length / ofRole.length, outputTokens: summaryOfHeld(held.map((run) => run.outputTokens)), durationMs: summaryOfHeld(held.map((run) => run.durationMs)), amount: amountSummary(held.map((run) => run.amount), held.map((run) => useOfRun(run.amount))) }))
          .sort((a, b) => b.runs - a.runs || a.slot - b.slot),
      }))
      .sort((a, b) => a.role.localeCompare(b.role)),
    firstChecks: [...Map.groupBy(tasks, (task) => task.host)]
      .map(([host, held]) => {
        const passed = held.filter((task) => task.passed).length;
        return { host, slot: slotOf(host), passed, tasks: held.length, interval: wilsonInterval(passed, held.length) };
      })
      .sort((a, b) => a.slot - b.slot),
  };
}

/** The runs' values of one measure, those that have it. */
const issueValues = <M extends string>(runs: ReadonlyArray<{ issueKey: string } & Record<M, number | null>>, measure: M): IssueValue[] =>
  runs.flatMap((run) => (run[measure] === null ? [] : [{ issueKey: run.issueKey, value: run[measure] }]));

/** A model's median output tokens per run in Period 1 and in a later period, and the change between them; `amount` is the same of its amount per run. */
export type ModelChange = { host: string | null; role: string; name: string | null; slot: number; before: IntervalValue; after: IntervalValue; change: MeasureChange; amount: { before: AmountValue; after: AmountValue; change: MeasureChange } };

/**
 * The change from `before` to each of `afters` of every model any of them ran, on its host and in its role, as clearChange
 * calls it: one list per later period, all of the same models in the first's order. `recorded` gives the slots, as for modelsMixOf.
 */
export function modelChangesOf(before: readonly ModelRun[], afters: ReadonlyArray<readonly ModelRun[]>, recorded: Iterable<string>): ModelChange[][] {
  const slots = slotsOf(recorded);
  const byModel = (runs: readonly ModelRun[]) => Map.groupBy(runs, ({ role, host, model_id }) => JSON.stringify([role, host, model_id]));
  const held = { before: byModel(before), afters: afters.map(byModel) };
  const models = [...new Set([...held.afters, held.before].flatMap((runs) => [...runs.keys()]))].map((key) => {
    const was = held.before.get(key) ?? [];
    const { host, role, model_id: model } = [was, ...held.afters.map((runs) => runs.get(key) ?? [])].find((runs) => runs.length > 0)![0]!;
    return held.afters.map((runs): ModelChange => {
      const is = runs.get(key) ?? [];
      const values = { before: medianValue(issueValues(was, "outputTokens")), after: medianValue(issueValues(is, "outputTokens")) };
      const amounts = { before: medianAmount(was), after: medianAmount(is) };
      return { host, role, name: model, slot: model === null ? slots.size : slots.get(model)!, ...values, change: clearChange({ unit: "tokens", better: "none" }, values.before, values.after), amount: { ...amounts, change: amountChange(amounts.before, amounts.after) } };
    });
  });
  models.sort(([a], [b]) => a!.role.localeCompare(b!.role) || byNameNoneLast(a!.host, b!.host) || b!.after.basis - a!.after.basis || a!.slot - b!.slot);
  return afters.map((_, i) => models.map((changes) => changes[i]!));
}

/** What the Prompts tab measures of a tmb version, and which way each gets better. */
export const PROMPT_MEASURES = {
  firstPassRate: { unit: "rate", better: "higher" },
  outputTokens: { unit: "tokens", better: "none" },
  amount: { unit: "amount", better: "none" },
  durationMs: { unit: "duration", better: "lower" },
  reviews: { unit: "count", better: "lower" },
} as const satisfies Record<string, Pick<CompareMeasure, "unit" | "better">>;
export type PromptMeasure = keyof typeof PROMPT_MEASURES;

/**
 * A run as the prompts read counts it, with the tmb version it ran on. `passedFirst` holds whether
 * the task's first check run passed, and `reviews` how many reviews its pull request or task took until
 * the first pass, each on the role's first run on that work alone, so that work counts once per
 * role, under the version that began it.
 */
export type PromptRun = { version: string | null; role: string; host: string | null; model: string | null; issueKey: string; outputTokens: number | null; durationMs: number | null; amount: HeldAmount | null; passedFirst: boolean | null; reviews: number | null };
/** One measure of a version, and its change from the version before it, null for the first and for a version with no place in the order. */
export type PromptValue = IntervalValue & { change: MeasureChange | null };
/** One role's runs on one tmb version; `version` is null for runs that recorded none, and `ordered` false for a name with no place in the order. */
export type PromptVersion = { version: string | null; ordered: boolean; runs: number; hosts: Array<string | null>; models: Array<string | null> } & Record<Exclude<PromptMeasure, "amount">, PromptValue> & { amount: WithTally<PromptValue> };
export type PromptRole = { role: string; runs: number; versions: PromptVersion[] };

/** Whether a version is a semantic version, which has a place in the order of versions. */
export function isOrderedVersion(version: string | null): version is string {
  if (version === null) return false;
  try {
    return Bun.semver.order(version, version) === 0;
  } catch {
    return false;
  }
}

/** The order of versions: semantic versions oldest first, then the names that are none, then no version. */
export function byVersion(a: string | null, b: string | null): number {
  const ordered = [isOrderedVersion(a), isOrderedVersion(b)];
  if (ordered[0] !== ordered[1]) return ordered[0] ? -1 : 1;
  return (ordered[0] ? Bun.semver.order(a!, b!) : 0) || byNameNoneLast(a, b);
}

/** The runs of each role by the tmb version they ran on, in version order. */
export function promptVersionsOf(runs: readonly PromptRun[]): PromptRole[] {
  type Values = Record<PromptMeasure, IntervalValue> & { amount: AmountValue };
  const valuesOf = (held: readonly PromptRun[]): Values => {
    const checked = held.filter((run) => run.passedFirst !== null);
    return {
      firstPassRate: rateValue(checked.filter((run) => run.passedFirst).length, checked.length),
      outputTokens: medianValue(issueValues(held, "outputTokens")),
      amount: medianAmount(held),
      durationMs: medianValue(issueValues(held, "durationMs")),
      reviews: meanValue(issueValues(held, "reviews")),
    };
  };
  return [...Map.groupBy(runs, (run) => run.role)]
    .map(([role, ofRole]) => {
      let previous: Values | null = null;
      const versions = [...Map.groupBy(ofRole, (run) => run.version)]
        .sort(([a], [b]) => byVersion(a, b))
        .map(([version, held]): PromptVersion => {
          const values = valuesOf(held);
          const before = isOrderedVersion(version) ? previous : null;
          previous = values;
          const valueOf = (measure: Exclude<PromptMeasure, "amount">): PromptValue => ({ ...values[measure], change: before === null ? null : clearChange(PROMPT_MEASURES[measure], before[measure], values[measure]) });
          return {
            version,
            ordered: isOrderedVersion(version),
            runs: held.length,
            hosts: [...new Set(held.map((run) => run.host))].sort(byNameNoneLast),
            models: [...new Set(held.map((run) => run.model))].sort(byNameNoneLast),
            firstPassRate: valueOf("firstPassRate"),
            outputTokens: valueOf("outputTokens"),
            amount: { ...values.amount, change: before === null ? null : amountChange(before.amount, values.amount) },
            durationMs: valueOf("durationMs"),
            reviews: valueOf("reviews"),
          };
        });
      return { role, runs: ofRole.length, versions };
    })
    .sort((a, b) => a.role.localeCompare(b.role));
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

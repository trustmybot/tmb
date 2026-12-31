// The numbers the Insights page draws (dashboard-charts-design, "Server"): its period and filters,
// its day and week buckets, every percentile, and Compare Periods' measures and their change,
// computed here and nowhere else.
import { dayOfPlace, placeAt } from "../../local-times.ts";
import { DEFAULT_PERIOD_DAYS, MAX_PERIODS, periodParamNames } from "../../compare-periods.ts";
import { isDay, UNKNOWN_GROUP } from "../../engine/index.ts";
import type { AmountSum, AmountValue, BacklogBucket, BasisWords, BurnUpBucket, ChangeWord, CompareMeasure, Granularity, Interval, IntervalValue, Listed, MeasureChange, MeasureSummary, ConversationsLeftOut, TimeBucket, UsageAmount, WithTally } from "../answers/index.ts";
import { type HeldAmount, isEstimate, taskAmountOf } from "./amounts.ts";
import { DAY_MS } from "../../engine/index.ts";

/** The presets the Insights page offers, in days back from today, today included. */
export const INSIGHT_RANGES = [7, 30, 90] as const;
export type InsightRange = (typeof INSIGHT_RANGES)[number];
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
 * The period the parameters name, `today` being today in the browser's time zone: the default
 * when they name none. Throws PeriodError for a period they cannot name: a `days` that is no
 * preset, `days` with dates, one date without the other, an unparsable date, From after To, or a
 * date after today.
 */
export function parsePeriod(params: PeriodParams, today: string): Period {
  const days = params.days || null;
  const from = params.from || null;
  const to = params.to || null;
  if (days !== null && (from !== null || to !== null)) throw new PeriodError("send either days or from and to, not both");
  if (from === null && to === null) {
    if (days === null) return { from: addDays(today, 1 - DEFAULT_PERIOD_DAYS), to: today };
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
 * Period 1 of a comparison, as parsePeriod reads it; when the parameters name none, as many
 * days as the default has, right before it.
 */
export function parseBaselinePeriod(params: PeriodParams, today: string): Period {
  if (!params.days && !params.from && !params.to) return { from: addDays(today, 1 - 2 * DEFAULT_PERIOD_DAYS), to: addDays(today, -DEFAULT_PERIOD_DAYS) };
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
/** The most rows a card lists, such as outlier runs, stopped runs, tasks or check commands; the rest are counted. */
export const OUTLIER_LIST_LIMIT = 5;
/** How many of the tasks with the most worker runs the page lists. */
export const TOP_RERUN_TASKS = 10;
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
export const listed = <T>(rows: readonly T[], limit: number = OUTLIER_LIST_LIMIT): Listed<T> => ({ rows: rows.slice(0, limit), more: Math.max(0, rows.length - limit) });

/** The longest period, in days, that is drawn by the hour. */
export const MAX_HOURLY_DAYS = 3;
/** A period longer than this many days is drawn by the week. */
export const WEEK_DEFAULT_OVER_DAYS = 14;

/** The most days before the record's first one, ten years of them, that a compared period draws so that its columns line up with the others'; with more, it is drawn from the record's first day. */
export const MAX_COMPARED_DAYS_BEFORE_RECORD = 3660;

/** What a chart over time draws one column for, by the length of its period. */
export function defaultGranularity(days: number): Granularity {
  if (days <= MAX_HOURLY_DAYS) return "hour";
  return days > WEEK_DEFAULT_OVER_DAYS ? "week" : "day";
}

/** The first day of a period: All Time's is the record's first, or its last day alone when the record starts no earlier. */
export const firstDayOf = ({ from, to }: Period, recordStart: string | null): string => from ?? (recordStart !== null && recordStart < to ? recordStart : to);

/** What several periods are all drawn by: hours when each is short enough for them, else days or weeks by Period 2's length. All Time has its length in a record that starts on `recordStart`. */
export function comparedGranularity(second: Period, { baseline, later }: ComparedWith, recordStart: string | null): Granularity {
  const byLength = (period: Period) => defaultGranularity(dayCount(firstDayOf(period, recordStart), period.to));
  const ofSecond = byLength(second);
  return ofSecond === "hour" && ![baseline, ...later].every((period) => byLength(period) === "hour") ? "day" : ofSecond;
}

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

/** A milestone's scope and closed issues at the end of each bucket, from the timelines of the issues it holds today. */
export function burnUpOf(timelines: readonly IssueTimeline[], buckets: readonly TimeBucket[], heldFrom: string | null): BurnUpBucket[] {
  const openedOn = timelines.flatMap((timeline) => timeline[0]?.day ?? []);
  return backlogOf(timelines, buckets, heldFrom).map(({ from, to, partial, open }) => {
    const total = openedOn.filter((day) => day <= to).length;
    return open === null ? { from, to, partial, total: null, closed: null } : { from, to, partial, total, closed: total - open };
  });
}

/**
 * How far a change must go before it is called better or worse, else "about the same": in percent of
 * Period 1 for a count, tokens or a duration, in percentage points for a rate.
 */
export const CHANGE_THRESHOLDS = { percent: 5, points: 1 } as const;

/** What a value on fewer than MIN_SAMPLE rows is called, whatever it counts. */
const TOO_FEW = "too few to compare";
const MEASURED_RUNS: BasisWords = { one: "measured run", many: "measured runs", few: TOO_FEW };
const PRICED_RUNS: BasisWords = { one: "priced run", many: "priced runs", few: TOO_FEW };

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
  const issues = Uint32Array.from(sorted, (v) => v.issue);
  const amounts = Float64Array.from(sorted, (v) => v.value);
  const weights = Float64Array.from(sorted, (v) => v.weight);
  const valuesPerIssue = new Uint32Array(issueAt.size);
  for (const issue of issues) valuesPerIssue[issue]! += 1;
  const random = seededRandom(BOOTSTRAP_SEED);
  const drawn = new Uint32Array(issueAt.size);
  const medianOfDrawn = (count: number): number => {
    let at = 0;
    for (let below = drawn[issues[0]!]!; below < count / 2; below += drawn[issues[at]!]!) at += 1;
    return amounts[at]!;
  };
  const meanOfDrawn = (): number => {
    let total = 0;
    let sum = 0;
    for (let i = 0; i < issues.length; i++) {
      const weight = drawn[issues[i]!]! * weights[i]!;
      total += weight;
      sum += weight * amounts[i]!;
    }
    return total === 0 ? 0 : sum / total;
  };
  const estimates = Array.from({ length: BOOTSTRAP_RESAMPLES }, () => {
    drawn.fill(0);
    let count = 0;
    for (let i = 0; i < drawn.length; i++) {
      const issue = Math.floor(random() * drawn.length);
      drawn[issue]! += 1;
      count += valuesPerIssue[issue]!;
    }
    return estimate === "mean" ? meanOfDrawn() : medianOfDrawn(count);
  });
  return { low: percentile(estimates, INTERVAL_PERCENTILES.low)!, high: percentile(estimates, INTERVAL_PERCENTILES.high)! };
}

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

/** Whether two intervals share any value: only values whose intervals share none are told apart. */
export const overlap = (a: Interval, b: Interval) => a.low <= b.high && b.low <= a.high;

/** The change of `measure` between two groups, called only when both rest on MIN_SAMPLE rows or more and their intervals stand apart. */
export function clearChange(measure: Pick<CompareMeasure, "unit" | "better">, before: IntervalValue, after: IntervalValue): MeasureChange {
  if (before.basis < MIN_SAMPLE || after.basis < MIN_SAMPLE) return { kind: "too_few", before: before.basis, after: after.basis };
  const measured = before.value !== null && after.value !== null;
  if (measured && (before.interval === null || after.interval === null || overlap(before.interval, after.interval))) return { kind: "no_clear_difference" };
  return measureChange(measure, before.value, after.value);
}

/** Who used what a usage figure counts: a conversation, by its id, or else a run. `session` names a session outside any conversation, a worker's with a cost of its own, which counts once as a run. */
export type UsageUnit = { conversation: string | null; session?: string };

/** One use of a unit that a usage figure counts, and its amount; `isEmpty` when it used no tokens, so its missing price leaves none out. */
export type AmountUse = UsageUnit & { amount: HeldAmount | null; isEmpty?: boolean };

export const isPriced = <A extends AmountSum>(amount: A | null): amount is A => amount !== null && amount.totals.length > 0;
export const useOfRun = (amount: HeldAmount | null): AmountUse => ({ conversation: null, amount });

/** The amount of a figure over `uses`: the one rule for what an amount covers. A conversation with several uses counts once, and is priced in part when only some of those with tokens are. */
export function usageAmountOf(uses: readonly AmountUse[]): UsageAmount {
  const { totals, partial } = taskAmountOf(uses.map((use) => use.amount));
  const priced = uses.filter((use) => isPriced(use.amount));
  const conversationsIn = (held: readonly AmountUse[]) => new Set(held.flatMap((use) => use.conversation ?? [])).size;
  const runsIn = (held: readonly AmountUse[]) => {
    const ofRuns = held.filter((use) => use.conversation === null);
    return ofRuns.filter((use) => use.session === undefined).length + new Set(ofRuns.flatMap((use) => use.session ?? [])).size;
  };
  const keyOf = ({ conversation, session }: UsageUnit) => conversation ?? session;
  const pricedKeys = new Set(priced.flatMap((use) => keyOf(use) ?? []));
  const estimates = priced.filter((use) => isEstimate(use.amount!));
  const partlyPriced = uses.some((use) => {
    const key = keyOf(use);
    return key !== undefined && use.isEmpty !== true && !isPriced(use.amount) && pricedKeys.has(key);
  });
  return { totals, partial: partial || partlyPriced, runs: runsIn(uses), priced: runsIn(priced), estimates: runsIn(estimates), conversations: conversationsIn(uses), pricedConversations: conversationsIn(priced), estimatedConversations: conversationsIn(estimates) };
}

export const inOneCurrency = (amount: Pick<UsageAmount, "totals">) => amount.totals.length === 1;

/** Each amount as the one number a statistic takes, its low end, null for one not priced; all null when they are in several currencies, which are never compared. */
export function amountValues(amounts: ReadonlyArray<AmountSum | null>): Array<number | null> {
  const one = new Set(amounts.flatMap((amount) => amount?.totals.map(({ currency }) => currency) ?? [])).size === 1;
  return amounts.map((amount) => (one ? (amount?.totals[0]?.low ?? null) : null));
}

/** The priced rows as values a bootstrap takes, each by its issue. */
export const amountIssueValues = (rows: ReadonlyArray<{ issueKey: string; amount: AmountSum | null }>): IssueValue[] =>
  amountValues(rows.map((row) => row.amount)).flatMap((value, i) => (value === null ? [] : [{ issueKey: rows[i]!.issueKey, value }]));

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
/** The dimensions a run has by its model, so a conversation that used none has no value in them. */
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

/** Whether the intents chosen keep conversations, which work on no one issue: only "No intent" does. */
const intentKeepsConversations = ({ intent }: InsightFilters) => intent.length === 0 || intent.includes(null);

/** What in the scope leaves conversations out of its token figures; empty when they are counted. */
export function conversationsLeftOut(scope: Pick<InsightScope, "repo" | "filters">): ConversationsLeftOut[] {
  return [...(scope.repo === undefined ? [] : ["repo" as const]), ...(scope.filters.effort.length === 0 ? [] : ["effort" as const]), ...(intentKeepsConversations(scope.filters) ? [] : ["intent" as const])];
}

/** A session's values in the filters' dimensions: its role, who served it, how it was billed, and every model its cost names. */
export type SessionValues = { role: string; vendor: string | null; billing: string; models: readonly NamedModel[] };

/** A session's filter values, one set per model its cost names, or one that names none. */
export const sessionDimensionValues = ({ role, vendor, billing, models }: SessionValues): DimensionValues[] => (models.length === 0 ? [NO_MODEL_LEVELS] : models).map((levels) => ({ role, vendor, ...levels, effort: null, billing }));

/** Whether the filters, but `except`'s, keep a session: by its role, its vendor, its billing and any one of its models; an effort filter, or an intent, keeps no session, and a choice of family, model or model ID, or of none recorded, keeps none that used no tokens. */
export function sessionPassesFilters(session: SessionValues, filters: InsightFilters, except?: FilterName): boolean {
  if (except !== "intent" && !intentKeepsConversations(filters)) return false;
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
export type InsightScope = { period: Period; filters: InsightFilters; tzOffset: number; repo?: string; granularity?: Granularity };

/**
 * The percentile method: nearest rank, the smallest value with at least p% of the values at or
 * below it, so a percentile is always a value that occurred.
 */
export const PERCENTILE_METHOD = "nearest-rank";

/** The nearest-rank `p`th percentile of `values`; null when there are none. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1]!;
}

/** A percentile near an end of `values`, the 10th, 90th or 95th; null under PERCENTILE_FLOOR of them. */
export const highPercentile = (values: readonly number[], p: 10 | 90 | 95): number | null => (values.length < PERCENTILE_FLOOR ? null : percentile(values, p));

/** Each name's slot, its place in their alphabetical order: a chart draws a series by it, so the look follows the name and not the answer. */
export const slotsOf = (names: Iterable<string>): Map<string, number> => new Map([...new Set(names)].sort((a, b) => a.localeCompare(b)).map((name, slot) => [name, slot]));

/** An amount's part of `whole`; null when it has none, or when `whole` is in several currencies. */
export const amountShareOf = (amount: UsageAmount, whole: UsageAmount): number | null => {
  const [part, total] = [amount.totals[0]?.low, whole.totals[0]?.low];
  return part === undefined || !total || !inOneCurrency(whole) ? null : part / total;
};

/** The label group that names the areas of an issue. */
export const DEFAULT_LABEL_GROUP = "area";
/** The group of a label, the part before its first slash; null for a label of no group. */
export function labelGroupOf(label: string): string | null {
  const slash = label.indexOf("/");
  return slash > 0 && slash < label.length - 1 ? label.slice(0, slash) : null;
}

/** An issue as its runs and tasks are grouped by it: its type and labels as they stand now. */
export type LabelledIssue = { id: string; type: string | null; labels: readonly string[] };
export const sumOf = (values: ReadonlyArray<number | null>): number | null => {
  const measured = values.filter((value) => value !== null);
  return measured.length === 0 ? null : measured.reduce((sum, value) => sum + value, 0);
};

export function summaryOf(values: readonly number[], notMeasured: number): MeasureSummary {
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

export const byNameNoneLast = (a: string | null, b: string | null) => Number(a === null) - Number(b === null) || (a ?? "").localeCompare(b ?? "");

const summaryOfHeld = (held: ReadonlyArray<number | null>): MeasureSummary => {
  const values = held.filter((value) => value !== null);
  return summaryOf(values, held.length - values.length);
};

/** The spread of the rows' amounts, over `uses`, the runs or conversations they are made of. */
export const amountSummary = (amounts: ReadonlyArray<AmountSum | null>, uses: readonly AmountUse[]): WithTally<MeasureSummary> => ({ ...summaryOfHeld(amountValues(amounts)), tally: usageAmountOf(uses) });

/** How many days run from `from` through `to`. */
export const dayCount = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / DAY_MS) + 1;

/** Every calendar day from `from` through `to`, as YYYY-MM-DD, oldest first; none when `from` is after `to`. */
export function daysBetween(from: string, to: string): string[] {
  const start = Date.parse(`${from}T00:00:00.000Z`);
  return Array.from({ length: Math.max(dayCount(from, to), 0) }, (_, i) => new Date(start + i * DAY_MS).toISOString().slice(0, 10));
}

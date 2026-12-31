// How the Insights page writes its numbers: durations in hours, minutes and seconds, token counts
// short with the exact count beside them, days and weeks by their dates, hours by the clock, shares as
// percents, and what a figure rests on.
import type { BasisWords, Granularity, Interval, TimeBucket } from '../../api/index.ts';
import { exactCount, shortCount } from '../../shared/index.ts';
import { clockHour, DAY_MS, HOUR_MS, MINUTE_MS, SECOND_MS } from '../../ui/index.ts';

export { exactCount, shortCount };

/** From here on a duration reads in days. */
const LEAST_IN_DAYS_MS = 2 * DAY_MS;
/** Under this many days a tenth of one still tells two durations apart. */
const WHOLE_DAYS_FROM = 10;

/** The days fully gone by, as a wait of 22 days and 18 hours has not lasted 23. */
function daysWords(ms: number): string {
  const days = ms / DAY_MS;
  return `${exactCount(days < WHOLE_DAYS_FROM ? Math.floor(days * 10) / 10 : Math.floor(days))} days`;
}

/** A duration in words: "22 days", "2.5 days", "1 h 5 min", "5 min 20 s", "42 s", "350 ms". */
export function durationWords(ms: number): string {
  if (ms >= LEAST_IN_DAYS_MS) return daysWords(ms);
  if (ms < SECOND_MS) return `${Math.round(ms)} ms`;
  if (ms < MINUTE_MS) return `${Math.round(ms / SECOND_MS)} s`;
  if (ms < HOUR_MS) {
    const seconds = Math.round(ms / SECOND_MS);
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    if (minutes === 60) return '1 h';
    return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
  }
  const minutes = Math.round(ms / MINUTE_MS);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** A share from 0 to 1 as a whole percent: "60%". */
export const percentWords = (share: number) => `${Math.round(share * 100)}%`;

/** The interval around a figure: "95% interval 52% to 78%". */
export const intervalWords = (interval: Interval, format: (value: number) => string = percentWords) => `95% interval ${format(interval.low)} to ${format(interval.high)}`;

/** A calendar day, YYYY-MM-DD, as "Dec 21". */
export const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A word for a count, singular for one: plural(3, 'run') is "3 runs". */
export const plural = (count: number, noun: string, many = `${noun}s`) => `${exactCount(count)} ${count === 1 ? noun : many}`;

/** What a figure on fewer than the sample size's rows is called. */
export const TOO_FEW = 'too few to compare';

/** What a figure rests on: "12 measured runs", or "3 measured runs, too few to compare" under the sample size a reader can lean on. */
export const sampleWords = (count: number, basis: BasisWords, minSample: number) => `${plural(count, basis.one, basis.many)}${count < minSample ? `, ${basis.few}` : ''}`;

/** What a figure that needs rows to have a value rests on: with none there is no figure, so nothing to call few. */
export const measuredWords = (count: number, basis: BasisWords, minSample: number) => (count === 0 ? plural(0, basis.one, basis.many) : sampleWords(count, basis, minSample));

/** What a figure rests on, saying so when it is enough rows for a median and too few for the high percentile named: "12 ended runs, too few to compare at the 90th percentile". */
export const percentileBasis = (words: string, few: string, percentile: { name: string; value: number | null; count: number; minSample: number }) =>
  percentile.value === null && percentile.count >= percentile.minSample ? `${words}, ${few} at the ${percentile.name} percentile` : words;

/** The runs and conversations a token figure counts, kept apart. */
export type UnitCounts = { runs: number; conversations: number };

/** Runs and conversations, each named: "158 runs and 16 conversations"; a kind with none is left out, runs last. */
export function unitWords({ runs, conversations }: UnitCounts, adjective = ''): string {
  const parts = conversations === 0 || runs > 0 ? [plural(runs, `${adjective}run`)] : [];
  if (conversations > 0) parts.push(plural(conversations, `${adjective}conversation`));
  return parts.join(' and ');
}

/** What a token figure rests on: "158 measured runs and 16 measured conversations", with TOO_FEW when both together are under the sample size. */
export const measuredUnitWords = (counts: UnitCounts, minSample: number) => {
  const total = counts.runs + counts.conversations;
  return `${unitWords(counts, 'measured ')}${total > 0 && total < minSample ? `, ${TOO_FEW}` : ''}`;
};

const partialSuffix = (bucket: TimeBucket) => (bucket.partial ? ' (partial)' : '');

/** The day of an hour bucket's place and its clock hour, YYYY-MM-DDTHH; no hour for a day's. */
const placeParts = (place: string): { day: string; hour?: number } => {
  const [day, hour] = place.split('T');
  return { day: day!, ...(hour !== undefined && { hour: Number(hour) }) };
};

/** A column's days: "Dec 21", or for a week "Dec 14 to Dec 20", one the period cut short marked partial; an hour with its day, "Dec 21, 09:00 to 10:00". */
export function bucketName(bucket: TimeBucket): string {
  const { day, hour } = placeParts(bucket.from);
  if (hour !== undefined) return `${dayLabel(day)}, ${clockHour(hour)} to ${clockHour(hour + 1)}`;
  return `${dayLabel(bucket.from)}${bucket.from === bucket.to ? '' : ` to ${dayLabel(bucket.to)}`}${partialSuffix(bucket)}`;
}

/** The words under a column, short: "Dec 21", or an hour's clock hour, with its day on a line of its own at the first hour of each. */
export function bucketAxis(bucket: TimeBucket): { text: string; note?: string } {
  const { day, hour } = placeParts(bucket.from);
  if (hour !== undefined) return { text: clockHour(hour), ...(hour === 0 ? { note: dayLabel(day) } : {}) };
  return { text: dayLabel(day), ...(bucket.partial ? { note: 'partial' } : {}) };
}

/** A column's days as a table and a CSV write them: "2026-12-14 to 2026-12-20", an hour as "2026-12-14 09:00". */
export const bucketCell = (bucket: TimeBucket) => `${bucket.from.replace(/T(\d{2})$/, ' $1:00')}${bucket.from === bucket.to ? '' : ` to ${bucket.to}`}${partialSuffix(bucket)}`;

const BUCKET_PREPOSITION: Record<Granularity, string> = { week: 'in the week', day: 'on', hour: 'on' };

/** A column's place in a finding: "on Dec 21", "in the week Dec 14 to Dec 20", "on Dec 21, 09:00 to 10:00". */
export const bucketPhrase = (bucket: TimeBucket, granularity: Granularity) => `${BUCKET_PREPOSITION[granularity]} ${bucketName(bucket)}`;

/** What a column covers, as a header names it. */
export const GRANULARITY_NAME: Record<Granularity, string> = { week: 'Week', day: 'Day', hour: 'Hour' };

/** The units a figure's sample is counted in. */
export const RUNS: BasisWords = { one: 'run', many: 'runs', few: TOO_FEW };
export const TASKS: BasisWords = { one: 'task', many: 'tasks', few: TOO_FEW };
export const PULL_REQUESTS: BasisWords = { one: 'pull request', many: 'pull requests', few: TOO_FEW };
export const CHECKED_TASKS: BasisWords = { one: 'task with a check run', many: 'tasks with a check run', few: TOO_FEW };

/** What a figure's place says when it has no value. */
export const NOT_MEASURED = 'not measured';
export const NOT_PRICED = 'not priced';

export const typeName = (type: string | null) => (type === null ? 'no type' : type.charAt(0).toUpperCase() + type.slice(1));

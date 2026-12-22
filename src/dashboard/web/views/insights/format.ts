// How the Insights page writes its numbers: durations in hours, minutes and seconds, token counts
// short with the exact count beside them, days and weeks by their dates, shares as
// percents, and what a figure rests on.
import type { BasisWords, Granularity, Interval, TimeBucket } from '../../api/index.ts';

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;

/** Round times on a clock, for the axis of a duration. */
export const ROUND_DURATIONS = [1, 5, 15, 30].map((n) => n * SECOND_MS).concat([1, 2, 5, 10, 15, 30].map((n) => n * MINUTE_MS), [1, 2, 5, 10, 24, 100, 1000].map((n) => n * HOUR_MS));

/** A duration in words: "1 h 5 min", "5 min 20 s", "42 s", "350 ms". */
export function durationWords(ms: number): string {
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

const UNITS = [
  { size: 1e9, suffix: 'B' },
  { size: 1e6, suffix: 'M' },
  { size: 1e3, suffix: 'k' },
] as const;

const shortNumber = (value: number) => (value < 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value)));

/** A count in short form: 340, 1.2k, 340k, 1.2M; the exact count is for the tooltip and the table. */
export function shortCount(value: number): string {
  const sign = value < 0 ? '-' : '';
  const n = Math.abs(value);
  const unitIndex = UNITS.findIndex((unit) => n >= unit.size);
  if (unitIndex === -1) {
    const whole = Math.round(n);
    return whole >= 1000 ? `${sign}1k` : `${sign}${whole}`;
  }
  const unit = UNITS[unitIndex]!;
  const scaled = shortNumber(n / unit.size);
  const bigger = UNITS[unitIndex - 1];
  if (bigger && Number(scaled) >= 1000) return `${sign}1${bigger.suffix}`;
  return `${sign}${scaled}${unit.suffix}`;
}

/** A count with every digit, grouped: 1,234,567. */
export const exactCount = (value: number) => value.toLocaleString('en-US');

/** A count short, with the exact count after it when the short form rounds: "1.2M (1,234,567)". */
export const countWithExact = (value: number) => {
  const short = shortCount(value);
  const exact = exactCount(value);
  return short === exact ? short : `${short} (${exact})`;
};

/** A share from 0 to 1 as a whole percent: "60%". */
export const percentWords = (share: number) => `${Math.round(share * 100)}%`;

/** What stands for the interval of a median or an average whose rows are all of one issue. */
export const NO_INTERVAL = 'none, one issue';

/** The interval around a figure: "95% interval 52% to 78%". */
export const intervalWords = (interval: Interval, format: (value: number) => string = percentWords) => `95% interval ${format(interval.low)} to ${format(interval.high)}`;

/** A calendar day, YYYY-MM-DD, as "Dec 21". */
export const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A word for a count, singular for one: plural(3, 'run') is "3 runs". */
export const plural = (count: number, noun: string, many = `${noun}s`) => `${exactCount(count)} ${count === 1 ? noun : many}`;

/** What a figure rests on: "12 measured runs", or "3 measured runs, few runs" under the sample size a reader can lean on. */
export const sampleWords = (count: number, basis: BasisWords, minSample: number) => `${plural(count, basis.one, basis.many)}${count < minSample ? `, ${basis.few}` : ''}`;

/** What a figure that needs rows to have a value rests on: with none there is no figure, so nothing to call few. */
export const measuredWords = (count: number, basis: BasisWords, minSample: number) => (count === 0 ? plural(0, basis.one, basis.many) : sampleWords(count, basis, minSample));

/** What a figure rests on, saying so when it is enough rows for a median and too few for the high percentile named: "12 ended runs, few runs for a 90th percentile". */
export const percentileBasis = (words: string, few: string, percentile: { name: string; value: number | null; count: number; minSample: number }) =>
  percentile.value === null && percentile.count >= percentile.minSample ? `${words}, ${few} for a ${percentile.name} percentile` : words;

/** The runs and main sessions a token figure counts, kept apart. */
export type UnitCounts = { runs: number; sessions: number };

/** Runs and main sessions, each named: "158 runs and 16 main sessions"; a kind with none is left out, runs last. */
export function unitWords({ runs, sessions }: UnitCounts, adjective = ''): string {
  const parts = sessions === 0 || runs > 0 ? [plural(runs, `${adjective}run`)] : [];
  if (sessions > 0) parts.push(plural(sessions, `${adjective}main session`));
  return parts.join(' and ');
}

/** What too few runs and main sessions are called. */
export const fewUnits = ({ runs, sessions }: UnitCounts) => (sessions === 0 ? 'few runs' : runs === 0 ? 'few sessions' : 'few runs and sessions');

/** What a token figure rests on: "158 measured runs and 16 measured main sessions", with the few words when both together are under the sample size. */
export const measuredUnitWords = (counts: UnitCounts, minSample: number) => {
  const total = counts.runs + counts.sessions;
  return `${unitWords(counts, 'measured ')}${total > 0 && total < minSample ? `, ${fewUnits(counts)}` : ''}`;
};

const partialSuffix = (bucket: TimeBucket) => (bucket.partial ? ' (partial)' : '');

/** A column's days: "Dec 21", or for a week "Dec 14 to Dec 20", one the period cut short marked partial. */
export const bucketName = (bucket: TimeBucket) => `${dayLabel(bucket.from)}${bucket.from === bucket.to ? '' : ` to ${dayLabel(bucket.to)}`}${partialSuffix(bucket)}`;

/** A column's days as a table and a CSV write them: "2026-12-14 to 2026-12-20". */
export const bucketCell = (bucket: TimeBucket) => `${bucket.from}${bucket.from === bucket.to ? '' : ` to ${bucket.to}`}${partialSuffix(bucket)}`;

/** A column's place in a finding: "on Dec 21", "in the week Dec 14 to Dec 20". */
export const bucketPhrase = (bucket: TimeBucket, granularity: Granularity) => `${granularity === 'day' ? 'on' : 'in the week'} ${bucketName(bucket)}`;

/** What a column covers, as a header names it. */
export const GRANULARITY_NAME: Record<Granularity, string> = { week: 'Week', day: 'Day' };

// The period the Insights page reads: a preset or a From and To date, both days inclusive in the
// browser's time zone, kept in the address as the reads take it, `days` or `from` and `to`, and
// named in words.

export const DAYS_PARAM = 'days';
export const FROM_PARAM = 'from';
export const TO_PARAM = 'to';

/** The address's names for one period: Period 2, and the single period, keep `days`, `from` and `to`. */
export type PeriodNames = { days: string; from: string; to: string };
export const PERIOD_NAMES: PeriodNames = { days: DAYS_PARAM, from: FROM_PARAM, to: TO_PARAM };
/** Compare Periods' Period 1, the baseline, under its own names, which the compare read takes too. */
export const BASELINE_NAMES: PeriodNames = { days: 'p1_days', from: 'p1_from', to: 'p1_to' };

export type PresetKey = '7' | '30' | '90' | 'all';
export type PeriodChoice = PresetKey | 'custom';

/** The presets in the order the page offers them; each but Custom Dates is a `days` value. */
export const PERIOD_CHOICES: readonly { value: PeriodChoice; label: string; days?: number }[] = [
  { value: '7', label: 'Last 7 Days', days: 7 },
  { value: '30', label: 'Last 30 Days', days: 30 },
  { value: '90', label: 'Last 90 Days', days: 90 },
  { value: 'all', label: 'All Time' },
  { value: 'custom', label: 'Custom Dates' },
];

export const DEFAULT_PRESET: PresetKey = '30';

export type InsightPeriod = { preset: PresetKey } | { preset: 'custom'; from: string; to: string };

export const DEFAULT_PERIOD: InsightPeriod = { preset: DEFAULT_PRESET };

const DAY_MS = 86_400_000;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function validDay(text: string): boolean {
  if (!DAY_PATTERN.test(text)) return false;
  const ms = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

export const addDays = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * DAY_MS).toISOString().slice(0, 10);

const daysIn = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;

/** Today in the browser's time zone, as YYYY-MM-DD. */
export function localToday(now: Date = new Date()): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/**
 * Why a From and To pair is refused, in words, or null when it names a period: both whole calendar
 * days, neither after today, From not after To.
 */
export function datesRefusal(from: string, to: string, today: string): string | null {
  if (!validDay(from)) return 'From is not a full date. Enter a day, month and year.';
  if (!validDay(to)) return 'To is not a full date. Enter a day, month and year.';
  if (from > to) return `From, ${dayWords(from)}, is after To, ${dayWords(to)}. Choose a From on or before To.`;
  if (to > today) return `To, ${dayWords(to)}, is in the future. Choose today, ${dayWords(today)}, or earlier.`;
  return null;
}

/** The period the address names under `names`: a valid From and To, else a preset, else `fallback`. */
export function periodOf(params: URLSearchParams, today: string, names: PeriodNames = PERIOD_NAMES, fallback: InsightPeriod = DEFAULT_PERIOD): InsightPeriod {
  const from = params.get(names.from);
  const to = params.get(names.to);
  if (from !== null && to !== null && datesRefusal(from, to, today) === null) return { preset: 'custom', from, to };
  const days = params.get(names.days);
  const preset = PERIOD_CHOICES.find((c) => c.value === days && c.value !== 'custom');
  return preset ? { preset: preset.value as PresetKey } : fallback;
}

/** The parameters a read and the address take for `period` under `names`, in that order. */
export const periodParams = (period: InsightPeriod, names: PeriodNames = PERIOD_NAMES): Array<[string, string]> =>
  period.preset === 'custom'
    ? [
        [names.from, period.from],
        [names.to, period.to],
      ]
    : [[names.days, period.preset]];

/** The address's changes once `period` is chosen under `names`: every period parameter it does not use dropped. */
export function periodChanges(period: InsightPeriod, names: PeriodNames = PERIOD_NAMES): Record<string, string | null> {
  const changes: Record<string, string | null> = { [names.days]: null, [names.from]: null, [names.to]: null };
  for (const [key, value] of periodParams(period, names)) changes[key] = value;
  return changes;
}

/** Compare Periods' default Period 1: the 30 days before the default Period 2, the last 30. */
export const defaultBaseline = (today: string): InsightPeriod => ({ preset: 'custom', from: addDays(today, -59), to: addDays(today, -30) });

/** The days a period spans, From null for All Time, whose first day only the reads know. */
export function periodSpan(period: InsightPeriod, today: string): { from: string | null; to: string } {
  if (period.preset === 'custom') return { from: period.from, to: period.to };
  if (period.preset === 'all') return { from: null, to: today };
  return { from: addDays(today, 1 - Number(period.preset)), to: today };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const dayMonth = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;

/** A day in words: "14 Dec 2026". */
export const dayWords = (day: string) => `${dayMonth(day)} ${day.slice(0, 4)}`;

/** Two days in words, the year once when they share it: "1 Dec to 14 Dec 2026". */
export function spanWords(from: string, to: string): string {
  if (from === to) return dayWords(to);
  return from.slice(0, 4) === to.slice(0, 4) ? `${dayMonth(from)} to ${dayWords(to)}` : `${dayWords(from)} to ${dayWords(to)}`;
}

/** The page's line naming the period in force: "The last 7 days, 8 Dec to 14 Dec 2026". */
export function periodWords(period: InsightPeriod, today: string): string {
  const span = periodSpan(period, today);
  if (period.preset === 'all') return `All time, through ${dayWords(today)}`;
  const dates = spanWords(span.from!, span.to);
  return period.preset === 'custom' ? dates : `The last ${period.preset} days, ${dates}`;
}

/** The period as a control names it: "last 7 days", "all time", "1 Dec to 14 Dec 2026". */
export function periodName(period: InsightPeriod): string {
  if (period.preset === 'all') return 'all time';
  if (period.preset === 'custom') return spanWords(period.from, period.to);
  return `last ${period.preset} days`;
}

/** Period 1 as Period 2's control names it: "the 30 before" when it is as long as Period 2 and ends the day before it, else its own name. */
export function baselineName(period1: InsightPeriod, period2: InsightPeriod, today: string): string {
  const first = periodSpan(period1, today);
  const second = periodSpan(period2, today);
  if (first.from === null || second.from === null || first.to !== addDays(second.from, -1)) return periodName(period1);
  const days = daysIn(second.from, second.to);
  if (daysIn(first.from, first.to) !== days) return periodName(period1);
  if (days === 1) return 'the day before';
  return period2.preset === 'custom' ? `the ${days} days before` : `the ${days} before`;
}

/** The period as a phrase after a finding: "in the last 7 days", "from 1 Dec to 14 Dec 2026", "over all time". */
export function periodPhrase(period: InsightPeriod): string {
  if (period.preset === 'all') return 'over all time';
  if (period.preset === 'custom') return period.from === period.to ? `on ${dayWords(period.to)}` : `from ${spanWords(period.from, period.to)}`;
  return `in the last ${period.preset} days`;
}

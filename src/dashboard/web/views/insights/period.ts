// The period the Insights page reads: a preset or a From and To date, both days inclusive in the
// browser's time zone, kept in the address as `days`, a preset's key, or as `from` and `to`, and
// named in words; and the ranges its calendar offers and hands back.
import { DEFAULT_PERIOD_DAYS, MAX_PERIODS, periodParamNames, type PeriodParamNames } from '../../../../compare-periods.ts';
import { addDays, dayWords, daysIn, type DaySpan, firstOfMonth, type PresetRange, quarterNumber, quarterSpan, lastOfMonth, type ListedPresetGroup, localToday, addMonths, monthOf, type PickedPeriod, spanWords, weekStart } from '../../ui/index.ts';

export { addDays, dayWords, localToday, MAX_PERIODS, spanWords };

export const DAYS_PARAM = 'days';
export const FROM_PARAM = 'from';
export const TO_PARAM = 'to';

/** Period 2's names in the address, and the single period's. */
export const PERIOD_NAMES = periodParamNames(1);
/** Period 1's, the baseline's. */
export const BASELINE_NAMES = periodParamNames(0);
/** The names of Periods 3 and on. */
const LATER_NAMES = Array.from({ length: MAX_PERIODS - 2 }, (_, i) => periodParamNames(i + 2));
/** The names of every period the address can hold beside Period 2. */
const COMPARED_NAMES = [BASELINE_NAMES, ...LATER_NAMES];

/** The `days` values the reads take too; the address holds any preset's key there. */
export const PRESETS = ['7', '30', '90', 'all'] as const;
export type PresetKey = (typeof PRESETS)[number];
const isPreset = (value: string | null): value is PresetKey => PRESETS.some((preset) => preset === value);

export const DEFAULT_PRESET: PresetKey = `${DEFAULT_PERIOD_DAYS}`;

/** `savedAs` is the key of the preset the dates come from, such as `last-week` or `2026-q4`: the address keeps it, so the dates follow today, and the reads take the dates. */
export type InsightPeriod = { preset: PresetKey } | { preset: 'custom'; from: string; to: string; savedAs?: string };

export const DEFAULT_PERIOD: InsightPeriod = { preset: DEFAULT_PRESET };

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function validDay(text: string): boolean {
  if (!DAY_PATTERN.test(text)) return false;
  const ms = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === text;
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

/** The period the address names under `names`: a valid From and To, else a preset's key, else null. */
function namedPeriod(params: URLSearchParams, today: string, names: PeriodParamNames): InsightPeriod | null {
  const from = params.get(names.from);
  const to = params.get(names.to);
  if (from !== null && to !== null && datesRefusal(from, to, today) === null) return { preset: 'custom', from, to };
  const days = params.get(names.days);
  if (isPreset(days)) return { preset: days };
  const span = days === null ? null : keyedSpan(days, today);
  return span && days !== null && datesRefusal(span.from, span.to, today) === null ? { preset: 'custom', ...span, savedAs: days } : null;
}

/** The period the address names under `names`, or `fallback`. */
export const periodOf = (params: URLSearchParams, today: string, names: PeriodParamNames = PERIOD_NAMES, fallback: InsightPeriod = DEFAULT_PERIOD): InsightPeriod => namedPeriod(params, today, names) ?? fallback;

/** Whether the address names a period, single or compared, rather than leaving the default. */
export const namesPeriod = (params: URLSearchParams, today: string): boolean => modeOf(params) === 'compare' || namedPeriod(params, today, PERIOD_NAMES) !== null;

/** Periods 3 and on that the address names, in order; one it names wrongly is left out, and the rest move up. */
const laterPeriods = (params: URLSearchParams, today: string): InsightPeriod[] => LATER_NAMES.map((names) => namedPeriod(params, today, names)).filter((period) => period !== null);

/** The parameters a read takes for `period` under `names`, in that order. */
export const periodParams = (period: InsightPeriod, names: PeriodParamNames = PERIOD_NAMES): Array<[string, string]> =>
  period.preset === 'custom'
    ? [
        [names.from, period.from],
        [names.to, period.to],
      ]
    : [[names.days, period.preset]];

/** The address's changes once `period` is chosen under `names`: every period parameter it does not use dropped. */
export function periodChanges(period: InsightPeriod, names: PeriodParamNames = PERIOD_NAMES): Record<string, string | null> {
  const saved = period.preset === 'custom' && period.savedAs !== undefined ? { [names.days]: period.savedAs } : Object.fromEntries(periodParams(period, names));
  return { ...noPeriod(names), ...saved };
}

/** The address's changes that drop the period under `names`. */
export const noPeriod = (names: PeriodParamNames): Record<string, null> => ({ [names.days]: null, [names.from]: null, [names.to]: null });

/** The parameters of the periods compared, but Period 2, which every read takes as its own. */
export const comparedParams = (compared: readonly InsightPeriod[]): Array<[string, string]> => compared.flatMap((period, place) => (place === 1 ? [] : periodParams(period, periodParamNames(place))));

/** Compare Periods' default Period 1: as many days as the default Period 2 has, right before it. */
export const defaultBaseline = (today: string): InsightPeriod => ({ preset: 'custom', from: addDays(today, 1 - 2 * DEFAULT_PERIOD_DAYS), to: addDays(today, -DEFAULT_PERIOD_DAYS) });

export const COMPARE_PARAM = 'compare';
const COMPARE_ON = '1';

export type InsightMode = 'single' | 'compare';

/** The mode the address names: Compare Periods only with compare=1, else the single period. */
export const modeOf = (params: URLSearchParams): InsightMode => (params.get(COMPARE_PARAM) === COMPARE_ON ? 'compare' : 'single');

/** The address's changes for `mode`: Single Period drops every period but its own with the mode. */
export const modeChanges = (mode: InsightMode): Record<string, string | null> => (mode === 'compare' ? { [COMPARE_PARAM]: COMPARE_ON } : { [COMPARE_PARAM]: null, ...Object.assign({}, ...COMPARED_NAMES.map(noPeriod)) });

/** Period 1, the baseline, as the address names it; the default baseline when it names none. */
export const baselineOf = (params: URLSearchParams, today: string): InsightPeriod => periodOf(params, today, BASELINE_NAMES, defaultBaseline(today));

/** Every period the address compares, in order; none in Single Period. */
export const comparedPeriods = (params: URLSearchParams, today: string): InsightPeriod[] => (modeOf(params) === 'compare' ? [baselineOf(params, today), periodOf(params, today), ...laterPeriods(params, today)] : []);

/** The address's changes for the periods saved on the calendar: one is the single period, two or more are Compare Periods with the first as the baseline. */
export function savedChanges(periods: readonly InsightPeriod[]): Record<string, string | null> {
  const [first, ...others] = periods;
  if (first === undefined) return {};
  if (others.length === 0) return { ...modeChanges('single'), ...periodChanges(first) };
  return { ...modeChanges('single'), ...modeChanges('compare'), ...Object.assign({}, ...periods.map((period, place) => periodChanges(period, periodParamNames(place)))) };
}

/** The address's changes that drop every period, so that the default stands. */
export const defaultChanges = (): Record<string, string | null> => ({ ...modeChanges('single'), ...noPeriod(PERIOD_NAMES) });

/** The days a period spans, From null for All Time, whose first day only the reads know. */
export function periodSpan(period: InsightPeriod, today: string): { from: string | null; to: string } {
  if (period.preset === 'custom') return { from: period.from, to: period.to };
  if (period.preset === 'all') return { from: null, to: today };
  return { from: addDays(today, 1 - Number(period.preset)), to: today };
}

type RangeItem = { key: string; label: string; span: (today: string) => DaySpan };

const lastDays = (days: number) => (today: string) => ({ from: addDays(today, 1 - days), to: today });
const weekBack = (weeks: number) => (today: string) => {
  const monday = addDays(weekStart(today), -7 * weeks);
  return { from: monday, to: addDays(monday, 6) };
};

const DAYS_ITEMS: readonly RangeItem[] = [
  { key: '7', label: 'Last 7 days', span: lastDays(7) },
  { key: '14', label: 'Last 14 days', span: lastDays(14) },
  { key: '30', label: 'Last 30 days', span: lastDays(30) },
  { key: '90', label: 'Last 90 days', span: lastDays(90) },
];

const ALL_TIME: RangeItem = { key: 'all', label: 'All time', span: (today) => ({ from: null, to: today }) };

const WEEK_ITEMS: readonly RangeItem[] = [
  { key: 'this-week', label: 'This week', span: (today) => ({ from: weekStart(today), to: today }) },
  { key: 'last-week', label: 'Last week', span: weekBack(1) },
  { key: 'two-weeks-ago', label: 'Two weeks ago', span: weekBack(2) },
];

const MONTH_ITEMS: readonly RangeItem[] = [
  { key: 'this-month', label: 'This month', span: (today) => ({ from: firstOfMonth(monthOf(today)), to: today }) },
  {
    key: 'last-month',
    label: 'Last month',
    span: (today) => {
      const month = addMonths(monthOf(today), -1);
      return { from: firstOfMonth(month), to: lastOfMonth(month) };
    },
  },
];

const PRESET_GROUP_ITEMS: Record<ListedPresetGroup, readonly RangeItem[]> = { Days: DAYS_ITEMS, Week: WEEK_ITEMS, Month: MONTH_ITEMS };

/** The ranges the calendar's Days, Week and Month offer, none past today, then All time, of no group, which starts on `firstDay`, the record's first day, null until known. */
export const presetRanges = (today: string, firstDay: string | null): PresetRange[] =>
  [...(Object.keys(PRESET_GROUP_ITEMS) as ListedPresetGroup[]).flatMap((group) => PRESET_GROUP_ITEMS[group].map((item) => ({ group, ...item }))), { group: null, ...ALL_TIME }].map(({ group, key, label, span }) => {
    const { from, to } = span(today);
    return { group, key, label, span: { from: from ?? firstDay, to } };
  });

/** A quarter's key in the address: "2026-q4". */
const QUARTER_KEY = /^(\d{4})-q([1-4])$/;
const quarterKey = (day: string) => `${day.slice(0, 4)}-q${quarterNumber(day)}`;

/** The days of the preset `key` names on `today`: one of the calendar's ranges or a quarter; null for any other key and for All time. */
function keyedSpan(key: string, today: string): { from: string; to: string } | null {
  const quarter = QUARTER_KEY.exec(key);
  if (quarter) return quarterSpan(Number(quarter[1]), Number(quarter[2]), today);
  const span = presetRanges(today, null).find((range) => range.key === key)?.span;
  return span && span.from !== null ? { from: span.from, to: span.to } : null;
}

/** A period as the calendar holds it, the preset it was saved from kept. */
export function pickedOf(period: InsightPeriod): PickedPeriod {
  if (period.preset !== 'custom') return { preset: period.preset };
  const { from, to, savedAs } = period;
  if (savedAs === undefined) return { from, to };
  return QUARTER_KEY.test(savedAs) ? { from, to, quarter: true } : { preset: savedAs };
}

/** The period a pick on the calendar stands for on `today`, the preset chosen kept. */
export function periodOfPick(picked: PickedPeriod, today: string): InsightPeriod {
  if ('from' in picked) return { preset: 'custom', from: picked.from, to: picked.to, ...(picked.quarter && { savedAs: quarterKey(picked.from) }) };
  if (isPreset(picked.preset)) return { preset: picked.preset };
  const span = keyedSpan(picked.preset, today);
  if (!span) throw new Error(`no preset is named "${picked.preset}"`);
  return { preset: 'custom', ...span, savedAs: picked.preset };
}

/** The page's line naming the period in force: "The last 7 days, 8 Dec to 14 Dec 2026". */
export function periodWords(period: InsightPeriod, today: string): string {
  const span = periodSpan(period, today);
  if (period.preset === 'all') return `All time, through ${dayWords(today)}`;
  const dates = spanWords(span.from!, span.to);
  return period.preset === 'custom' ? dates : `The last ${period.preset} days, ${dates}`;
}

/** The preset `key` names, as said within a sentence: "last week", "Q4 2026". */
function presetName(key: string): string {
  const quarter = QUARTER_KEY.exec(key);
  if (quarter) return `Q${quarter[2]} ${quarter[1]}`;
  const item = [...Object.values(PRESET_GROUP_ITEMS).flat(), ALL_TIME].find((range) => range.key === key);
  if (!item) throw new Error(`no preset is named "${key}"`);
  return item.label.replace(/^\w/, (c) => c.toLowerCase());
}

/** The period as a control names it: a preset by its name, "last 7 days", "last week", "Q4 2026"; other days by their dates, "1 Dec to 14 Dec 2026". */
export function periodName(period: InsightPeriod): string {
  if (period.preset !== 'custom') return presetName(period.preset);
  return period.savedAs === undefined ? spanWords(period.from, period.to) : presetName(period.savedAs);
}

/** Period 1 as Period 2's control names it: "the 30 before" when it is as long as Period 2 and ends the day before it, else its own name, as a preset always has. */
export function baselineName(period1: InsightPeriod, period2: InsightPeriod, today: string): string {
  if (period1.preset === 'custom' && period1.savedAs !== undefined) return periodName(period1);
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

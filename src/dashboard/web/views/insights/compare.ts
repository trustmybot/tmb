// Compare Periods: the mode and Period 1 in the address, the compare read, and its answer in words
// and as the rows and day-aligned columns the page draws. The read decides each change's amount and
// word; these only write them.
import type { ComparedMeasure, InsightCompare, MeasureChange, MeasureUnit } from '../../api/index.ts';
import { type FilterChoice, repoRead } from '../../shared/index.ts';
import type { ColumnCategory, Series } from '../../ui/index.ts';
import { filterParams } from './filters.ts';
import { durationWords, exactCount, plural, shortCount } from './format.ts';
import { BASELINE_NAMES, defaultBaseline, type InsightPeriod, PERIOD_NAMES, periodChanges, periodOf, periodParams, spanWords } from './period.ts';

export const COMPARE_PARAM = 'compare';
const COMPARE_ON = '1';

export type InsightMode = 'single' | 'compare';

export const MODE_CHOICES: readonly { value: InsightMode; label: string }[] = [
  { value: 'single', label: 'Single Period' },
  { value: 'compare', label: 'Compare Periods' },
];

/** The mode the address names: Compare Periods only with compare=1, else the single period. */
export const modeOf = (params: URLSearchParams): InsightMode => (params.get(COMPARE_PARAM) === COMPARE_ON ? 'compare' : 'single');

/** The address's changes for `mode`: Single Period drops Period 1 with the mode. */
export const modeChanges = (mode: InsightMode): Record<string, string | null> =>
  mode === 'compare' ? { [COMPARE_PARAM]: COMPARE_ON } : { [COMPARE_PARAM]: null, [BASELINE_NAMES.days]: null, [BASELINE_NAMES.from]: null, [BASELINE_NAMES.to]: null };

/** Period 1, the baseline, as the address names it; the 30 days before the last 30 when it names none. */
export const baselineOf = (params: URLSearchParams, today: string): InsightPeriod => periodOf(params, today, BASELINE_NAMES, defaultBaseline(today));

/** The address's changes that put Period 2 in Period 1's place and Period 1 in Period 2's. */
export const swapChanges = (period1: InsightPeriod, period2: InsightPeriod): Record<string, string | null> => ({
  ...periodChanges(period2, BASELINE_NAMES),
  ...periodChanges(period1, PERIOD_NAMES),
});

/** The path of the compare read: Period 2 and Period 1, the time zone offset, the filters and the repo. */
export const compareRead = (period1: InsightPeriod, period2: InsightPeriod, filters: FilterChoice, tzOffset: number, repo: string | null) =>
  repoRead(`insights/compare?${new URLSearchParams([...periodParams(period2), ...periodParams(period1, BASELINE_NAMES), ['tz_offset', String(tzOffset)], ...filterParams(filters)])}`, repo);

export const PERIOD_1 = 'Period 1 (baseline)';
export const PERIOD_2 = 'Period 2';

const MINUS = '\u2212';

/** A share from 0 to 1 as a percent with one decimal: "62.5%". */
const shareWords = (share: number) => `${(Math.round(share * 1000) / 10).toLocaleString('en-US')}%`;

/** A measure's value in words for its unit; "No data" when there was nothing to measure. */
export function valueWords(value: number | null, unit: MeasureUnit): string {
  if (value === null) return 'No data';
  if (unit === 'rate') return shareWords(value);
  if (unit === 'duration') return durationWords(value);
  if (unit === 'tokens') return shortCount(value);
  return Number.isInteger(value) ? exactCount(value) : (Math.round(value * 10) / 10).toLocaleString('en-US');
}

/** The change as the page writes it: the signed amount, the word, and the arrow it shows. */
export type ChangeLook = { amount: string; word: string; arrow: 'up' | 'down' | 'flat' | 'none' };

/** The signed amount with one decimal, in % or in percentage points: "+12.5%", "−3 pp". */
function signedAmount(amount: number, scale: 'percent' | 'points'): string {
  const rounded = Math.round(Math.abs(amount) * 10) / 10;
  const sign = rounded === 0 ? '' : amount > 0 ? '+' : MINUS;
  return `${sign}${rounded.toLocaleString('en-US')}${scale === 'percent' ? '%' : ' pp'}`;
}

export function changeLook(change: MeasureChange): ChangeLook {
  if (change.kind === 'no_baseline') return { amount: '', word: 'no baseline', arrow: 'none' };
  if (change.kind === 'no_data') return { amount: '', word: 'no data in Period 2', arrow: 'none' };
  return { amount: signedAmount(change.amount, change.scale), word: change.word, arrow: change.direction };
}

/** Which way the measure gets better, in words. */
export const betterWords = (measure: Pick<ComparedMeasure, 'better'>) =>
  measure.better === 'higher' ? 'Higher is better' : measure.better === 'lower' ? 'Lower is better' : 'Neither way is better';

/** What a value rests on: "12 measured runs", "1 measured run". */
export const basisWords = (count: number, basis: ComparedMeasure['basis']) => plural(count, basis.one, basis.many);

/** The line above the table when the periods share days; null when they share none. */
export function overlapWords(read: Pick<InsightCompare, 'overlap'>): string | null {
  const { overlap } = read;
  if (overlap === null) return null;
  const days = Math.round((Date.parse(`${overlap.to}T00:00:00Z`) - Date.parse(`${overlap.from}T00:00:00Z`)) / 86_400_000) + 1;
  return `The two periods overlap: they share ${plural(days, 'day')}, ${spanWords(overlap.from, overlap.to)}. What happened on those days counts in both.`;
}

/** A line per period with no data at all, naming it and its days. */
export function noDataWords(read: Pick<InsightCompare, 'period1' | 'period2'>): string[] {
  return [
    [PERIOD_1, read.period1],
    [PERIOD_2, read.period2],
  ].flatMap(([name, p]) => {
    const period = p as InsightCompare['period1'];
    return period.hasData ? [] : [`${name as string}, ${spanWords(period.from, period.to)}, has no data under these filters.`];
  });
}

/** The table's rows, each with the values its columns show and sort by. */
export function compareRows(read: InsightCompare): Array<Record<string, unknown>> {
  return read.measures.map((m, order) => ({
    key: m.key,
    measure: m.name,
    order,
    measureRow: m,
    period1: m.period1.value,
    period2: m.period2.value,
    change: m.change.kind === 'change' ? m.change.amount : null,
  }));
}

export const SERIES_PERIOD_1 = 'period1';
export const SERIES_PERIOD_2 = 'period2';

/** The chart's two series, named with their days; Period 1 first, so it takes the solid pattern and Period 2 the hatch. */
export const daySeries = (read: Pick<InsightCompare, 'period1' | 'period2'>): Series[] => [
  { key: SERIES_PERIOD_1, label: `${PERIOD_1}, ${spanWords(read.period1.from, read.period1.to)}` },
  { key: SERIES_PERIOD_2, label: `${PERIOD_2}, ${spanWords(read.period2.from, read.period2.to)}` },
];

/** Tokens per day of both periods aligned by day number, day 1 being each period's first; a day past a period's end has no value. */
export function dayAligned(read: Pick<InsightCompare, 'period1' | 'period2'>): ColumnCategory[] {
  const length = Math.max(read.period1.tokensPerDay.length, read.period2.tokensPerDay.length);
  return Array.from({ length }, (_, i) => ({
    key: `day-${i + 1}`,
    label: `Day ${i + 1}`,
    values: { [SERIES_PERIOD_1]: read.period1.tokensPerDay[i]?.tokens, [SERIES_PERIOD_2]: read.period2.tokensPerDay[i]?.tokens },
  }));
}

/** The chart's rows for its table and CSV: each day number with each period's day and tokens. */
export function dayTable(read: Pick<InsightCompare, 'period1' | 'period2'>) {
  const length = Math.max(read.period1.tokensPerDay.length, read.period2.tokensPerDay.length);
  const cell = (d?: { day: string; tokens: number }) => (d === undefined ? ['', ''] : [d.day, d.tokens]);
  return {
    columns: ['Day', 'Period 1 day', 'Period 1 tokens', 'Period 2 day', 'Period 2 tokens'],
    rows: Array.from({ length }, (_, i) => [i + 1, ...cell(read.period1.tokensPerDay[i]), ...cell(read.period2.tokensPerDay[i])]),
  };
}

/** The chart's finding in words, for its image label. */
export function dayChartLabel(read: Pick<InsightCompare, 'period1' | 'period2'>): string {
  const total = (p: InsightCompare['period1']) => p.tokensPerDay.reduce((sum, d) => sum + d.tokens, 0);
  return `Tokens per day by day number: ${PERIOD_1} ${exactCount(total(read.period1))} tokens over ${plural(read.period1.tokensPerDay.length, 'day')}, ${PERIOD_2} ${exactCount(total(read.period2))} tokens over ${plural(read.period2.tokensPerDay.length, 'day')}.`;
}

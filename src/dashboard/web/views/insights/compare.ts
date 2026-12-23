// Compare Periods: the mode and Period 1 in the address, the compare read, and its answer in words
// and as the rows and aligned columns the page draws. The read decides each change's amount and
// word; these only write them.
import type { ComparedMeasure, ComparedValue, Granularity, InsightCompare, MeasureChange, MeasureUnit, UsageAmount } from '../../api/index.ts';
import { type FilterChoice, repoRead } from '../../shared/index.ts';
import type { ColumnCategory, LegendEntry, Series } from '../../ui/index.ts';
import { filterParams, sessionsLeftOutWords } from './filters.ts';
import { bucketCell, durationWords, exactCount, GRANULARITY_NAME, measuredUnitWords, measuredWords, plural, sampleWords, shortCount } from './format.ts';
import { AMOUNT_COLUMNS, amountCells, amountFigure, amountTip, coverageWords, DEFAULT_MEASURE, periodsState, type UsageMeasure, usageView, type Viewed } from './measure.ts';
import type { CardModel } from './mappings.ts';
import { BASELINE_NAMES, baselineName, defaultBaseline, type InsightPeriod, PERIOD_NAMES, periodChanges, periodName, periodOf, periodParams, spanWords } from './period.ts';
import { granularityParams } from './reads.ts';

export const COMPARE_PARAM = 'compare';
const COMPARE_ON = '1';

export type InsightMode = 'single' | 'compare';

/** The mode the address names: Compare Periods only with compare=1, else the single period. */
export const modeOf = (params: URLSearchParams): InsightMode => (params.get(COMPARE_PARAM) === COMPARE_ON ? 'compare' : 'single');

/** The address's changes for `mode`: Single Period drops Period 1 with the mode. */
export const modeChanges = (mode: InsightMode): Record<string, string | null> =>
  mode === 'compare' ? { [COMPARE_PARAM]: COMPARE_ON } : { [COMPARE_PARAM]: null, [BASELINE_NAMES.days]: null, [BASELINE_NAMES.from]: null, [BASELINE_NAMES.to]: null };

/** Period 1, the baseline, as the address names it; the 30 days before the last 30 when it names none. */
export const baselineOf = (params: URLSearchParams, today: string): InsightPeriod => periodOf(params, today, BASELINE_NAMES, defaultBaseline(today));

/** The most periods the reads take: Period 1, the baseline, and Period 2. */
export const MAX_PERIODS = 2;

/** The address's changes for the periods saved on the calendar: one is the single period, two are Compare Periods with the first as the baseline. */
export function savedChanges([first, second]: readonly InsightPeriod[]): Record<string, string | null> {
  if (first === undefined) return {};
  if (second === undefined) return { ...modeChanges('single'), ...periodChanges(first, PERIOD_NAMES) };
  return { ...modeChanges('compare'), ...periodChanges(first, BASELINE_NAMES), ...periodChanges(second, PERIOD_NAMES) };
}

/** What the period button says while folded: "Last 30 days · by week", "Compare: last 30 days with the 30 before · by week"; no "by" until the granularity is known. */
export function periodSummary(mode: InsightMode, period1: InsightPeriod, period2: InsightPeriod, today: string, by: Granularity | undefined): string {
  const name = periodName(period2);
  const chosen = mode === 'compare' ? `Compare: ${name} with ${baselineName(period1, period2, today)}` : name.replace(/^\w/, (c) => c.toUpperCase());
  return by === undefined ? chosen : `${chosen} · by ${by}`;
}

/** The path of the compare read: Period 2 and Period 1, the time zone offset, the filters, the granularity chosen and the repo. */
export const compareRead = (period1: InsightPeriod, period2: InsightPeriod, filters: FilterChoice, tzOffset: number, repo: string | null, by: Granularity | null = null) =>
  repoRead(`insights/compare?${new URLSearchParams([...periodParams(period2), ...periodParams(period1, BASELINE_NAMES), ['tz_offset', String(tzOffset)], ...filterParams(filters), ...granularityParams(by)])}`, repo);

export const PERIOD_1 = 'Period 1 (baseline)';
export const PERIOD_2 = 'Period 2';

const MINUS = '\u2212';

/** A share from 0 to 1 as a percent with one decimal: "62.5%". */
const shareWords = (share: number) => `${(Math.round(share * 1000) / 10).toLocaleString('en-US')}%`;

/** A measure's value in words for its unit, an amount in the currency `tally` names; "No data" when there was nothing to measure. */
export function valueWords(value: number | null, unit: MeasureUnit, tally?: UsageAmount): string {
  if (tally !== undefined) return amountFigure(value, tally).replace(/^no /, 'No ').replace(/^several /, 'Several ');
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

export const NO_CLEAR_DIFFERENCE = 'no clear difference';

/** What a value rests on, in words, a token measure's runs and main sessions told apart, and an amount's by how many are priced. */
export function valueBasis(value: ComparedValue, basis: ComparedMeasure['basis'], minSample: number): string {
  const { sessions = 0, tally } = value;
  if (tally !== undefined) return `${coverageWords(tally)}${value.basis > 0 && value.basis < minSample ? `, ${basis.few}` : ''}`;
  if (sessions > 0) return measuredUnitWords({ runs: value.basis - sessions, sessions }, minSample);
  return (value.value === null ? measuredWords : sampleWords)(value.basis, basis, minSample);
}

const RUNS_AND_SESSIONS = 'runs and main sessions';

/** Both periods' counts behind a change too few to compare: "too few: 4 and 1 measured runs", naming main sessions when either count holds some; null for any other change. */
export function tooFewWords({ change, basis, period1, period2 }: Pick<ComparedMeasure, 'change' | 'basis' | 'period1' | 'period2'>): string | null {
  if (change.kind !== 'too_few') return null;
  const withSessions = (period1.sessions ?? 0) + (period2.sessions ?? 0) > 0;
  return `too few: ${exactCount(change.before)} and ${withSessions ? `${exactCount(change.after)} ${period1.tally ? 'priced' : 'measured'} ${RUNS_AND_SESSIONS}` : plural(change.after, basis.one, basis.many)}`;
}

export function changeLook(change: MeasureChange): ChangeLook {
  if (change.kind === 'no_baseline') return { amount: '', word: 'no baseline', arrow: 'none' };
  if (change.kind === 'no_data') return { amount: '', word: 'no data in Period 2', arrow: 'none' };
  if (change.kind === 'too_few' || change.kind === 'no_clear_difference') return { amount: '', word: NO_CLEAR_DIFFERENCE, arrow: 'none' };
  if (change.kind === 'currencies_differ') return { amount: '', word: 'not in one currency', arrow: 'none' };
  return { amount: signedAmount(change.amount, change.scale), word: change.word, arrow: change.direction };
}

/** Which way the measure gets better, in words. */
export const betterWords = (measure: Pick<ComparedMeasure, 'better'>) =>
  measure.better === 'higher' ? 'Higher is better' : measure.better === 'lower' ? 'Lower is better' : 'Neither way is better';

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

/** What stands behind a value in the table, for its tooltip: its exact figure and the measure not drawn. */
export function valueTip(read: Pick<InsightCompare, 'measures'>, measure: ComparedMeasure, period: 'period1' | 'period2'): string | undefined {
  const { value, tally } = measure[period];
  const perRun = measure.key === 'tokensPerRun' || measure.key === 'amountPerRun';
  const counterpart = (key: ComparedMeasure['key']) => read.measures.find((m) => m.key === key)?.[period];
  const tokensTip = (tokens: number | null | undefined) => (tokens == null ? 'tokens not measured' : `${exactCount(Math.round(tokens))} tokens`);
  if (tally !== undefined) return `${coverageWords(tally)}, ${tokensTip(counterpart(perRun ? 'tokensPerRun' : 'totalTokens')?.value)}`;
  if (measure.unit !== 'tokens') return undefined;
  const amount = counterpart(perRun ? 'amountPerRun' : 'totalAmount');
  if (amount?.tally === undefined) return tokensTip(value);
  const amountWords = `${amountFigure(amount.value, amount.tally)}, ${coverageWords(amount.tally)}`;
  return `${tokensTip(value)}; amount ${perRun ? 'per run' : 'of every kind of token'}: ${amountWords}`;
}

/** The table's rows, each with the values its columns show and sort by: the token measures, or in their place the amount ones. */
export function compareRows(read: InsightCompare, measure: UsageMeasure = DEFAULT_MEASURE): Array<Record<string, unknown>> {
  return read.measures.filter(({ unit }) => unit !== (measure === 'tokens' ? 'amount' : 'tokens')).map((m, order) => ({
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

type Periods = Pick<InsightCompare, 'period1' | 'period2' | 'granularity' | 'minSample'>;
type ComparedBucket = InsightCompare['period1']['buckets'][number];

/** The chart's two series, named with their days; Period 1 first, so it takes the solid pattern and Period 2 the hatch. */
export const periodSeries = (read: Pick<Periods, 'period1' | 'period2'>): Series[] => [
  { key: SERIES_PERIOD_1, label: `${PERIOD_1}, ${spanWords(read.period1.from, read.period1.to)}`, slot: 0 },
  { key: SERIES_PERIOD_2, label: `${PERIOD_2}, ${spanWords(read.period2.from, read.period2.to)}`, slot: 1 },
];

/** Whether any run or main session of the period was measured. */
const anyMeasured = (period: InsightCompare['period1']) => period.runs + period.sessions > 0;

const outputTotal = (period: InsightCompare['period1']) => period.buckets.reduce((sum, b) => sum + (b.outputTokens ?? 0), 0);

/** Each period's output tokens, or its amount, with the runs and main sessions they rest on, beside its name in the legend. */
export function periodLegend(read: Periods, measure: UsageMeasure = DEFAULT_MEASURE): LegendEntry[] {
  const valueOf = (period: InsightCompare['period1']) => measure === 'amount' ? amountTip(period.amount).replace(/^amount /, '') : `${anyMeasured(period) ? shortCount(outputTotal(period)) : 'No data'} on ${measuredUnitWords(period, read.minSample)}`;
  const [first, second] = periodSeries(read);
  return [
    { series: first!, value: valueOf(read.period1) },
    { series: second!, value: valueOf(read.period2) },
  ];
}

/** How many runs, and how many main sessions, of each period had no usage measured, in words; null when every one was measured. */
export function notMeasuredWords(read: Pick<Periods, 'period1' | 'period2'>): string | null {
  const { period1, period2 } = read;
  const line = (units: string, first: number, second: number) =>
    first + second === 0 ? [] : [`${units} not measured, left out of every token figure: ${exactCount(first)} in Period 1, ${exactCount(second)} in Period 2.`];
  const lines = [...line('Runs', period1.notMeasured, period2.notMeasured), ...line('Main sessions', period1.sessionsNotMeasured, period2.sessionsNotMeasured)];
  return lines.length === 0 ? null : lines.join(' ');
}

const bucketPairs = (read: Pick<Periods, 'period1' | 'period2'>): Array<[ComparedBucket | undefined, ComparedBucket | undefined]> =>
  Array.from({ length: Math.max(read.period1.buckets.length, read.period2.buckets.length) }, (_, i) => [read.period1.buckets[i], read.period2.buckets[i]]);

/** The view of the chart of both periods, in whichever currency either is. */
export const periodsView = ({ period1, period2 }: Pick<Periods, 'period1' | 'period2'>, measure: UsageMeasure) => usageView(measure, period1.amount.totals.length > 0 ? period1.amount : period2.amount);

/**
 * Output tokens, or the amount, of both periods aligned by day or week number, 1 being each period's first; one past
 * a period's end, or with no run or main session measured, has no value. A number is partial when either period's week is.
 */
export function alignedBuckets(read: Periods, measure: UsageMeasure = DEFAULT_MEASURE): ColumnCategory[] {
  const view = periodsView(read, measure);
  const name = GRANULARITY_NAME[read.granularity];
  return bucketPairs(read).map(([first, second], i) => {
    const partial = first?.partial || second?.partial;
    const text = `${name} ${i + 1}`;
    return {
      key: `${read.granularity}-${i + 1}`,
      label: partial ? `${text} (partial)` : text,
      axis: { text, ...(partial ? { note: 'partial' } : {}) },
      values: { [SERIES_PERIOD_1]: (first && view.valueOf(first)) ?? undefined, [SERIES_PERIOD_2]: (second && view.valueOf(second)) ?? undefined },
      tips: { ...(first ? { [SERIES_PERIOD_1]: view.other(first) } : {}), ...(second ? { [SERIES_PERIOD_2]: view.other(second) } : {}) },
    };
  });
}

/** The chart's rows for its table and CSV: each day or week number with each period's days, output tokens, measured runs, measured main sessions, and amount with what it covers. */
export function alignedTable(read: Periods) {
  const name = GRANULARITY_NAME[read.granularity];
  const cells = (b?: ComparedBucket) => (b === undefined ? ['', '', '', '', '', ''] : [bucketCell(b), b.outputTokens ?? 'not measured', b.runs, b.sessions, ...amountCells(b.amount)]);
  const headers = (period: string) => [`${period} ${name.toLowerCase()}`, `${period} output tokens`, `${period} measured runs`, `${period} measured main sessions`, ...AMOUNT_COLUMNS.map((column) => `${period} ${column.toLowerCase()}`)];
  return {
    columns: [name, ...headers('Period 1'), ...headers('Period 2')],
    rows: bucketPairs(read).map(([first, second], i) => [i + 1, ...cells(first), ...cells(second)]),
  };
}

/** The chart's finding in words, for its image label. */
export function alignedLabel(read: Periods, measure: UsageMeasure = DEFAULT_MEASURE): string {
  const noun = read.granularity;
  if (measure === 'amount') return `Amount per ${noun} by ${noun} number: ${PERIOD_1} ${amountTip(read.period1.amount)}, ${PERIOD_2} ${amountTip(read.period2.amount)}.`;
  const words = (period: InsightCompare['period1']) =>
    `${anyMeasured(period) ? exactCount(outputTotal(period)) : 'no measured'} output tokens over ${plural(period.buckets.length, noun)} on ${measuredUnitWords(period, read.minSample)}`;
  return `Output tokens per ${noun} by ${noun} number: ${PERIOD_1} ${words(read.period1)}, ${PERIOD_2} ${words(read.period2)}.`;
}

export interface PeriodsModel extends CardModel, Viewed {
  categories: ColumnCategory[];
  series: Series[];
}

/** The chart of the drawn measure over both periods, as its card shows it. */
export function periodsChart(read: InsightCompare, measure: UsageMeasure): PeriodsModel {
  const view = periodsView(read, measure);
  const notMeasured = notMeasuredWords(read);
  const state = periodsState(read.period1.amount, read.period2.amount);
  return {
    view,
    series: periodSeries(read),
    categories: alignedBuckets(read, measure),
    legend: periodLegend(read, measure),
    label: alignedLabel(read, measure),
    table: alignedTable(read),
    subtitle: `${view.title} in each ${read.granularity} of each period, ${read.granularity} 1 being its first`,
    empty: false,
    note: notMeasured ?? undefined,
    leftOut: sessionsLeftOutWords(read.sessionsLeftOut),
    ...(measure === 'amount' ? { ...state, coverage: state.empty ? state.coverage : undefined } : {}),
  };
}

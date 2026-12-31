// Compare Periods: the compare read, and its answer in words and as the rows and aligned columns the page
// draws, each period under its number and each change from Period 1. The read decides each change's amount and
// word; these only write them.
import type { ComparedBucket, ComparedMeasure, ComparedPeriod, ComparedValue, InsightCompare, MeasureChange, MeasureUnit, UsageAmount } from '../../api/index.ts';
import { type FilterChoice, repoRead } from '../../shared/index.ts';
import { type ChartTable, type ColumnCategory, daysIn, type LegendEntry, type OrdinarySeries, periodColour, type Series } from '../../ui/index.ts';
import { filterParams, conversationsLeftOutWords } from './filters.ts';
import { bucketCell, durationWords, exactCount, GRANULARITY_NAME, measuredUnitWords, measuredWords, plural, sampleWords, shortCount, TOO_FEW } from './format.ts';
import { AMOUNT_COLUMNS, amountCells, amountFigure, coverageWords, DEFAULT_MEASURE, markedAmountTip, markedFigure, periodsState, sourcedCoverage, type UsageMeasure, usageView, type Viewed } from './measure.ts';
import type { CardModel } from './mappings.ts';
import { baselineName, comparedParams, dayWords, type InsightPeriod, periodName, periodParams, spanWords } from './period.ts';

/** The most characters the period button gives the periods' names before it counts them. */
const SUMMARY_NAMES_LENGTH = 64;
const LIST = new Intl.ListFormat('en-GB');

/** A stretch of the period button's words; one that names a period compared has its place, none when the periods are only counted. */
export type SummaryPart = { words: string; place?: number };

const wordsOf = (parts: readonly SummaryPart[]) => parts.map(({ words }) => words).join('');

function comparedNames([first, ...others]: readonly InsightPeriod[], today: string): SummaryPart[] {
  const baseline = (words: string): SummaryPart[] => [{ words: ' with ' }, { words, place: 0 }];
  if (others.length === 1) return [{ words: periodName(others[0]!), place: 1 }, ...baseline(baselineName(first!, others[0]!, today))];
  let place = 0;
  const names = [...LIST.formatToParts(others.map(periodName)).map(({ type, value }): SummaryPart => (type === 'element' ? { words: value, place: ++place } : { words: value })), ...baseline(periodName(first!))];
  return wordsOf(names).length <= SUMMARY_NAMES_LENGTH ? names : [{ words: `${others.length} periods with ${periodName(first!)}` }];
}

/** What the period button says while collapsed: "Last 30 days", "Compare: last 30 days with the 30 before"; more than two periods are counted once their names are too long. */
export function periodSummaryParts(period: InsightPeriod, compared: readonly InsightPeriod[], today: string): SummaryPart[] {
  return compared.length === 0 ? [{ words: periodName(period).replace(/^\w/, (c) => c.toUpperCase()) }] : [{ words: 'Compare: ' }, ...comparedNames(compared, today)];
}

export const periodSummary = (...chosen: Parameters<typeof periodSummaryParts>): string => wordsOf(periodSummaryParts(...chosen));

/** The path of the compare read: every period, the time zone offset, the filters and the repo. */
export const compareRead = (compared: readonly InsightPeriod[], filters: FilterChoice, tzOffset: number, repo: string | null) =>
  repoRead(`insights/compare?${new URLSearchParams([...periodParams(compared[1]!), ...comparedParams(compared), ['tz_offset', String(tzOffset)], ...filterParams(filters)])}`, repo);

/** A period as its number names it, from its place among those compared. */
export const periodLabel = (place: number) => `Period ${place + 1}`;
/** The same, saying which one is the baseline. */
export const periodTitle = (place: number) => (place === 0 ? `${periodLabel(place)} (baseline)` : periodLabel(place));

/** The table with the colour of the period each column's header names; a header that names none has none. */
export const withPeriodColours = (table: ChartTable): ChartTable => ({
  ...table,
  columnColours: table.columns.map((column) => {
    const number = /\bPeriod (\d+)\b/.exec(column)?.[1];
    return number === undefined ? undefined : periodColour(Number(number) - 1);
  }),
});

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

/** What a value rests on, in words, a token measure's runs and conversations told apart, and an amount's by how many are priced. */
export function valueBasis(value: ComparedValue, basis: ComparedMeasure['basis'], minSample: number): string {
  const { conversations = 0, tally } = value;
  if (tally !== undefined) return `${sourcedCoverage(tally)}${value.basis > 0 && value.basis < minSample ? `, ${basis.few}` : ''}`;
  if (conversations > 0) return measuredUnitWords({ runs: value.basis - conversations, conversations }, minSample);
  return (value.value === null ? measuredWords : sampleWords)(value.basis, basis, minSample);
}

/** `place` is that of the period the change leads to. */
export function changeLook(change: MeasureChange, place = 1): ChangeLook {
  if (change.kind === 'no_baseline') return { amount: '', word: 'no baseline', arrow: 'none' };
  if (change.kind === 'no_data') return { amount: '', word: `no data in ${periodLabel(place)}`, arrow: 'none' };
  if (change.kind === 'too_few') return { amount: '', word: TOO_FEW, arrow: 'none' };
  if (change.kind === 'no_clear_difference') return { amount: '', word: NO_CLEAR_DIFFERENCE, arrow: 'none' };
  if (change.kind === 'currencies_differ') return { amount: '', word: 'not in one currency', arrow: 'none' };
  return { amount: signedAmount(change.amount, change.scale), word: change.word, arrow: change.direction };
}

/** The change on one line: "+12.5% better", "no clear difference". */
export function changeText(change: MeasureChange, place = 1): string {
  const { amount, word } = changeLook(change, place);
  return [amount, word].filter(Boolean).join(' ');
}

/** Which way the measure gets better, in words. */
export const betterWords = (measure: Pick<ComparedMeasure, 'better'>) =>
  measure.better === 'higher' ? 'Higher is better' : measure.better === 'lower' ? 'Lower is better' : 'Neither way is better';

/** The line above the table when the periods share days; null when they share none. */
export function overlapWords({ periods, overlaps }: { periods: readonly unknown[]; overlaps: InsightCompare['overlaps'] }): string | null {
  if (overlaps.length === 0) return null;
  const sharedDays = ({ from, to }: InsightCompare['overlaps'][number]) => `share ${plural(daysIn(from, to), 'day')}, ${spanWords(from, to)}`;
  if (periods.length === 2) return `The two periods overlap: they ${sharedDays(overlaps[0]!)}. What happened on those days counts in both.`;
  return `Some periods overlap: ${overlaps.map((shared) => `Periods ${shared.periods.join(' and ')} ${sharedDays(shared)}`).join('; ')}. What happened on those days counts in each.`;
}

/** A line per period with no data at all, naming it and its days. */
export const noDataWords = ({ periods }: Pick<InsightCompare, 'periods'>): string[] =>
  periods.flatMap((period, place) => (period.hasData ? [] : [`${periodTitle(place)}, ${spanWords(period.from, period.to)}, has no data under these filters.`]));

/** What stands behind the value of the period at `place` in the table, for its tooltip: its exact figure and the measure not drawn. */
export function valueTip(read: Pick<InsightCompare, 'measures'>, measure: ComparedMeasure, place: number): string | undefined {
  const { value, tally } = measure.periods[place]!;
  const perRun = measure.key === 'tokensPerRun' || measure.key === 'amountPerRun';
  const counterpart = (key: ComparedMeasure['key']) => read.measures.find((m) => m.key === key)?.periods[place];
  const tokensTip = (tokens: number | null | undefined) => (tokens == null ? 'tokens not measured' : `${exactCount(Math.round(tokens))} tokens`);
  if (tally !== undefined) return `${coverageWords(tally)}, ${tokensTip(counterpart(perRun ? 'tokensPerRun' : 'totalTokens')?.value)}`;
  if (measure.unit !== 'tokens') return undefined;
  const amount = counterpart(perRun ? 'amountPerRun' : 'totalAmount');
  if (amount?.tally === undefined) return tokensTip(value);
  const amountWords = `${markedFigure(amount.value, amount.tally)}, ${coverageWords(amount.tally)}`;
  return `${tokensTip(value)}; amount ${perRun ? 'per run' : 'of every kind of token'}: ${amountWords}`;
}

/** The key of the period at `place` in a row and a chart. */
export const periodKey = (place: number): `period${number}` => `period${place + 1}`;

export type CompareRow = { key: string; measure: string; order: number; measureRow: ComparedMeasure; change: number | null; [period: `period${number}`]: number | null };

/** The table's rows, each with the values its columns show and sort by: the token measures, or in their place the amount ones. */
export function compareRows(read: InsightCompare, measure: UsageMeasure = DEFAULT_MEASURE): CompareRow[] {
  return read.measures.filter(({ unit }) => unit !== (measure === 'tokens' ? 'amount' : 'tokens')).map((m, order) => ({
    key: m.key,
    measure: m.name,
    order,
    measureRow: m,
    ...Object.fromEntries(m.periods.map(({ value }, place) => [periodKey(place), value])),
    change: m.periods[1]!.change?.kind === 'change' ? m.periods[1]!.change.amount : null,
  }));
}

type Periods = Pick<InsightCompare, 'periods' | 'measures' | 'granularity' | 'minSample'>;

/** The series of the period at `place`, named with its days, in the colour its place has on the calendar too. */
export const seriesOfPeriod = ({ from, to }: { from: string; to: string }, place: number): OrdinarySeries => ({ key: periodKey(place), label: `${periodTitle(place)}, ${spanWords(from, to)}`, slot: place, colour: periodColour(place) });

export const periodSeries = ({ periods }: Pick<Periods, 'periods'>): OrdinarySeries[] => periods.map(seriesOfPeriod);

/** Whether any run or conversation of the period was measured. */
const anyMeasured = (period: ComparedPeriod) => period.runs + period.conversations > 0;

const outputTotal = (period: ComparedPeriod) => period.buckets.reduce((sum, b) => sum + (b.outputTokens ?? 0), 0);

/** The change of the whole period at `place` from Period 1 in output tokens or in the amount, in words; null for Period 1. */
function wholeChange({ measures }: Pick<Periods, 'measures'>, measure: UsageMeasure, place: number): string | null {
  const change = measures.find(({ key }) => key === (measure === 'amount' ? 'totalAmount' : 'outputTokens'))?.periods[place]?.change;
  return change ? changeText(change, place) : null;
}

/** Each period's output tokens, or its amount, with the runs and conversations they rest on and its change from Period 1, beside its name in the legend. */
export function periodLegend(read: Periods, measure: UsageMeasure = DEFAULT_MEASURE): LegendEntry[] {
  const valueOf = (period: ComparedPeriod) => measure === 'amount' ? markedAmountTip(period.amount).replace(/^amount /, '') : `${anyMeasured(period) ? shortCount(outputTotal(period)) : 'No data'} on ${measuredUnitWords(period, read.minSample)}`;
  return periodSeries(read).map((series, place) => {
    const change = wholeChange(read, measure, place);
    return { series, value: `${valueOf(read.periods[place]!)}${change === null ? '' : `; from ${periodLabel(0)}: ${change}`}` };
  });
}

/** How many runs, and how many conversations, of each period had no usage measured, in words; null when every one was measured. */
export function notMeasuredWords({ periods }: Pick<Periods, 'periods'>): string | null {
  const line = (units: string, key: 'notMeasured' | 'conversationsNotMeasured') =>
    periods.every((period) => period[key] === 0) ? [] : [`${units} not measured, left out of every token figure: ${periods.map((period, place) => `${exactCount(period[key])} in ${periodLabel(place)}`).join(', ')}.`];
  const lines = [...line('Runs', 'notMeasured'), ...line('Conversations', 'conversationsNotMeasured')];
  return lines.length === 0 ? null : lines.join(' ');
}

/** How many reviews of each period the first-pass review rate leaves out as their work is in no pull request yet; null when it leaves out none. */
export const unboundReviewWords = ({ periods }: Pick<Periods, 'periods'>): string | null =>
  periods.every((period) => period.notInPullRequest === 0) ? null : `Reviews of work not in a pull request yet, left out of the first-pass review rate: ${periods.map((period, place) => `${exactCount(period.notInPullRequest)} in ${periodLabel(place)}`).join(', ')}.`;

/** Every period's bucket of each day or week number, undefined past the period's end. */
const alignedRows = ({ periods }: Pick<Periods, 'periods'>): Array<Array<ComparedBucket | undefined>> =>
  Array.from({ length: Math.max(...periods.map(({ buckets }) => buckets.length)) }, (_, i) => periods.map(({ buckets }) => buckets[i]));

const recordStartWords = (heldFrom: string) => `the record's first day, ${dayWords(heldFrom)}`;

/** Which periods start so long before the record that their columns leave the days before it out; null when none does. */
export function cutWords({ periods, heldFrom }: Pick<InsightCompare, 'periods' | 'heldFrom'>): string | null {
  if (heldFrom === null) return null;
  const line = (isMeant: (period: ComparedPeriod) => boolean, said: { one: string; many: string }) => {
    const names = periods.flatMap((period, place) => (period.isCut && isMeant(period) ? [periodLabel(place)] : []));
    return names.length === 0 ? [] : [`${LIST.format(names)} ${names.length === 1 ? said.one : said.many} ${recordStartWords(heldFrom)}`];
  };
  const lines = [...line(({ to }) => to >= heldFrom, { one: 'is shown from', many: 'are shown from' }), ...line(({ to }) => to < heldFrom, { one: 'ends before', many: 'end before' })];
  return lines.length === 0 ? null : lines.join('. ');
}

/** Which periods have columns before the record's first day, which hold nothing; null when none has. */
export function beforeRecordWords({ periods, heldFrom }: Pick<InsightCompare, 'periods' | 'heldFrom'>): string | null {
  const names = periods.flatMap(({ buckets }, place) => (buckets.some(({ runs }) => runs === null) ? [periodLabel(place)] : []));
  return names.length === 0 || heldFrom === null ? null : `Not measured in ${LIST.format(names)} before ${recordStartWords(heldFrom)}.`;
}

/** The view of the chart of every period, in whichever currency the first one priced is. */
export const periodsView = ({ periods }: Pick<Periods, 'periods'>, measure: UsageMeasure) => usageView(measure, (periods.find(({ amount }) => amount.totals.length > 0) ?? periods[0]!).amount);

/**
 * Output tokens, or the amount, of every period aligned by day or week number, 1 being each period's first; one past
 * a period's end, before the record's first day, or with no run or conversation measured, has no value. A number is partial when any period's week is.
 */
export function alignedBuckets(read: Periods, measure: UsageMeasure = DEFAULT_MEASURE): ColumnCategory[] {
  const view = periodsView(read, measure);
  const name = GRANULARITY_NAME[read.granularity];
  return alignedRows(read).map((buckets, i) => {
    const partial = buckets.some((bucket) => bucket?.partial);
    const held = buckets.flatMap((bucket, place) => (bucket === undefined || bucket.runs === null ? [] : [[periodKey(place), bucket] as const]));
    const text = `${name} ${i + 1}`;
    return {
      key: `${read.granularity}-${i + 1}`,
      label: partial ? `${text} (partial)` : text,
      axis: { text, ...(partial ? { note: 'partial' } : {}) },
      values: Object.fromEntries(held.map(([key, bucket]) => [key, view.valueOf(bucket) ?? undefined])),
      tips: Object.fromEntries(held.map(([key, bucket]) => [key, view.other(bucket)])),
    };
  });
}

/** The chart's rows for its table and CSV: each day or week number with each period's days, output tokens, measured runs, measured conversations, and amount with what it covers; and last each whole period, with its changes from Period 1. */
export function alignedTable(read: Periods): ChartTable {
  const name = GRANULARITY_NAME[read.granularity];
  const headers = (place: number) => [name.toLowerCase(), 'output tokens', 'measured runs', 'measured conversations', ...AMOUNT_COLUMNS.map((column) => column.toLowerCase()), ...(place === 0 ? [] : ['change in output tokens', 'change in amount'])].map((column) => `${periodLabel(place)} ${column}`);
  const cells = (b: ComparedBucket | undefined, place: number) => {
    if (b === undefined) return headers(place).map(() => '');
    const figures = b.runs === null ? Array<string>(3 + AMOUNT_COLUMNS.length).fill('not measured') : [b.outputTokens ?? 'not measured', b.runs, b.conversations, ...amountCells(b.amount)];
    return [bucketCell(b), ...figures, ...(place === 0 ? [] : ['', ''])];
  };
  const whole = (period: ComparedPeriod, place: number) => [spanWords(period.from, period.to), anyMeasured(period) ? outputTotal(period) : 'not measured', period.runs, period.conversations, ...amountCells(period.amount), ...(place === 0 ? [] : [wholeChange(read, 'tokens', place) ?? '', wholeChange(read, 'amount', place) ?? ''])];
  return withPeriodColours({
    columns: [name, ...read.periods.flatMap((_, place) => headers(place))],
    rows: [...alignedRows(read).map((buckets, i) => [i + 1, ...buckets.flatMap(cells)]), ['Whole period', ...read.periods.flatMap(whole)]],
  });
}

/** The chart's finding in words, for its image label. */
export function alignedLabel(read: Periods, measure: UsageMeasure = DEFAULT_MEASURE): string {
  const noun = read.granularity;
  const each = (wordsOf: (period: ComparedPeriod) => string) => read.periods.map((period, place) => `${periodTitle(place)} ${wordsOf(period)}`).join(', ');
  if (measure === 'amount') return `Amount per ${noun} by ${noun} number: ${each(({ amount }) => markedAmountTip(amount))}.`;
  const words = (period: ComparedPeriod) =>
    `${anyMeasured(period) ? exactCount(outputTotal(period)) : 'no measured'} output tokens over ${plural(period.buckets.length, noun)} on ${measuredUnitWords(period, read.minSample)}`;
  return `Output tokens per ${noun} by ${noun} number: ${each(words)}.`;
}

export interface PeriodsModel extends CardModel, Viewed {
  categories: ColumnCategory[];
  series: Series[];
}

/** The chart of the drawn measure over every period, as its card shows it. */
export function periodsChart(read: InsightCompare, measure: UsageMeasure): PeriodsModel {
  const view = periodsView(read, measure);
  const notes = [beforeRecordWords(read), measure === 'amount' ? null : notMeasuredWords(read)].filter((words) => words !== null);
  const cut = cutWords(read);
  const state = periodsState(read.periods.map(({ amount }) => amount));
  return {
    view,
    series: periodSeries(read),
    categories: alignedBuckets(read, measure),
    legend: periodLegend(read, measure),
    label: alignedLabel(read, measure),
    table: alignedTable(read),
    subtitle: `${view.title} in each ${read.granularity} of each period, ${read.granularity} 1 being its first${cut === null ? '' : `. ${cut}`}`,
    empty: false,
    leftOut: conversationsLeftOutWords(read.conversationsLeftOut),
    ...(measure === 'amount' ? { ...state, coverage: state.empty ? state.coverage : undefined } : {}),
    note: notes.length === 0 ? undefined : notes.join(' '),
  };
}

// Explore: the pivot the address names, and its reads' answers as the chart, the table and the words the page
// shows. The reads aggregate and compare; these only name and lay out.
import type { BasisWords, ImpactSide, InsightChangeImpact, InsightExplore, MeasureUnit, Pivot, PivotAggregate, PivotCell, PivotDimension, PivotMeasure, UsageAmount, VersionImpact } from '../../api/index.ts';
import { intentName, modelValueName, moneyFormat, NO_INTENT } from '../../shared/index.ts';
import { addDays, type BarListItem, type Cell, type ChartTable, type ColumnCategory, type OrdinarySeries, OTHER_COLOUR, OTHER_KEY, periodColour, type Series } from '../../ui/index.ts';
import { periodKey, periodLabel, seriesOfPeriod, valueWords, withPeriodColours } from './compare.ts';
import { bucketName, exactCount, NOT_MEASURED, NOT_PRICED, measuredWords, percentileBasis, plural, RUNS, sampleWords, TOO_FEW } from './format.ts';
import { type CardModel, pullRequestName } from './mappings.ts';
import { amountState, grouped } from './measure.ts';
import { hostName } from './models.ts';
import { dayWords, localToday } from './period.ts';
import { markName, typeName } from './workMix.ts';

export const PIVOT_MEASURE_PARAM = 'pivot_measure';
export const PIVOT_AGGREGATE_PARAM = 'pivot_aggregate';
export const PIVOT_GROUP_PARAM = 'pivot_group';
export const PIVOT_SPLIT_PARAM = 'pivot_split';

interface PivotMeasureWords {
  label: string;
  unit: MeasureUnit;
  basis: BasisWords;
}

const measuredRuns: BasisWords = { one: 'measured run', many: 'measured runs', few: TOO_FEW };

export const PIVOT_MEASURE_WORDS: Readonly<Record<PivotMeasure, PivotMeasureWords>> = {
  outputTokens: { label: 'Output tokens', unit: 'tokens', basis: measuredRuns },
  totalTokens: { label: 'Total tokens', unit: 'tokens', basis: measuredRuns },
  cacheReadTokens: { label: 'Cache read tokens', unit: 'tokens', basis: measuredRuns },
  durationMs: { label: 'Duration', unit: 'duration', basis: { one: 'ended run', many: 'ended runs', few: TOO_FEW } },
  toolCalls: { label: 'Tool uses', unit: 'count', basis: { one: 'run with tool counts', many: 'runs with tool counts', few: TOO_FEW } },
  amount: { label: 'Amount', unit: 'amount', basis: { one: 'priced run', many: 'priced runs', few: TOO_FEW } },
  runs: { label: 'Run count', unit: 'count', basis: RUNS },
};

export const PIVOT_AGGREGATE_WORDS: Readonly<Record<PivotAggregate, string>> = { sum: 'Sum', average: 'Average', median: 'Median', p90: '90th percentile', max: 'Maximum', count: 'Count' };

export const PIVOT_DIMENSION_WORDS: Readonly<Record<PivotDimension, string>> = {
  role: 'Role',
  vendor: 'Vendor',
  family: 'Family',
  model: 'Model',
  model_id: 'Model ID',
  effort: 'Effort',
  host: 'Host',
  repo: 'Repo',
  pull_request: 'Pull request',
  type: 'Issue type',
  area: 'Area label',
  intent: 'Intent',
  work: 'Kind of run',
  week: 'Week',
};

/** The choices of a menu, in the order the words list them. */
export const choicesOf = <K extends string>(words: Readonly<Record<K, string>>): Array<{ value: K; label: string }> => (Object.keys(words) as K[]).map((value) => ({ value, label: words[value] }));

const isKeyOf = <K extends string>(words: Readonly<Record<K, unknown>>, value: string | null): value is K => value !== null && Object.hasOwn(words, value);

const DEFAULT_PIVOT: Pivot = { measure: 'outputTokens', aggregate: 'median', group: 'model_id', split: null };

/** The pivot the address names, each choice it leaves out or misnames taking its default. */
export function pivotOfAddress(params: URLSearchParams): Pivot {
  const chosen = <K extends string, D>(words: Readonly<Record<K, unknown>>, param: string, fallback: D) => {
    const value = params.get(param);
    return isKeyOf(words, value) ? value : fallback;
  };
  const measure = chosen(PIVOT_MEASURE_WORDS, PIVOT_MEASURE_PARAM, DEFAULT_PIVOT.measure);
  const group = chosen(PIVOT_DIMENSION_WORDS, PIVOT_GROUP_PARAM, DEFAULT_PIVOT.group);
  const split = chosen(PIVOT_DIMENSION_WORDS, PIVOT_SPLIT_PARAM, null);
  return { measure, aggregate: measure === 'runs' ? 'count' : chosen(PIVOT_AGGREGATE_WORDS, PIVOT_AGGREGATE_PARAM, DEFAULT_PIVOT.aggregate), group, split: split === group ? null : split };
}

/** The address's change once the first dimension is chosen: a second one it equals is dropped. */
export const groupChange = (group: PivotDimension, { split }: Pivot): Record<string, string | null> => ({ [PIVOT_GROUP_PARAM]: group, ...(split === group ? { [PIVOT_SPLIT_PARAM]: null } : {}) });

/** The parameters the pivot read takes. */
export const pivotParams = ({ measure, aggregate, group, split }: Pivot): Array<[string, string]> => [
  [PIVOT_MEASURE_PARAM, measure],
  [PIVOT_AGGREGATE_PARAM, aggregate],
  [PIVOT_GROUP_PARAM, group],
  ...(split === null ? [] : [[PIVOT_SPLIT_PARAM, split] as [string, string]]),
];

const lowered = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);

/** What a value of the pivot is: "Median output tokens", "Run count", "Count of runs with an amount". */
function valueTitle({ measure, aggregate }: Pivot): string {
  const { label, basis } = PIVOT_MEASURE_WORDS[measure];
  if (measure === 'runs') return label;
  return aggregate === 'count' ? `Count of ${basis.many}` : `${PIVOT_AGGREGATE_WORDS[aggregate]} ${lowered(label)}`;
}

/** The pivot in words: "Median output tokens by model and role". */
export const pivotTitle = (pivot: Pivot): string => `${valueTitle(pivot)} by ${[pivot.group, ...(pivot.split === null ? [] : [pivot.split])].map((dimension) => lowered(PIVOT_DIMENSION_WORDS[dimension])).join(' and ')}`;

const WORK_WORDS: Readonly<Record<string, string>> = { task: 'On a task', pull_request_review: 'Review of a pull request', unbound_review: 'Review of work not in a pull request yet', no_task: 'With no task' };
const LAST_DAY_OF_WEEK = 6;
/** The record's name for the project folder as a repo. */
const PROJECT_FOLDER = '.';

type Days = { from: string; to: string };

/** The week that starts on `monday`, partial when a period holds only some of its days. */
function weekOf(monday: string, periods: readonly Days[]) {
  const to = addDays(monday, LAST_DAY_OF_WEEK);
  return { from: monday, to, partial: periods.some((period) => period.from <= to && period.to >= monday && (period.from > monday || period.to < to)) };
}

/** A value of a dimension as the page names it, words of its own for runs that have none. */
export function dimensionValueName(dimension: PivotDimension, value: string | null, periods: readonly Days[]): string {
  switch (dimension) {
    case 'vendor':
    case 'family':
    case 'model':
    case 'model_id':
      return modelValueName(dimension, value);
    case 'host':
      return hostName(value);
    case 'type':
      return typeName(value);
    case 'area':
      return markName(value, dimension);
    case 'repo':
      return value === PROJECT_FOLDER ? 'project folder' : (value ?? 'no repo');
    case 'work':
      return WORK_WORDS[value ?? ''] ?? String(value);
    case 'week':
      return bucketName(weekOf(value!, periods));
    default:
      return value ?? `no ${lowered(PIVOT_DIMENSION_WORDS[dimension])}`;
  }
}

/** How a value of the measure is written: short, exact, and as a table's cell. */
interface ValueFormat {
  format: (value: number) => string;
  exact: (value: number) => string;
  cell: (value: number | null) => Cell;
}

function valueFormat(measure: PivotMeasure, amount: UsageAmount, counted = false): ValueFormat {
  const unit = counted ? 'count' : PIVOT_MEASURE_WORDS[measure].unit;
  const missing = measure === 'amount' ? NOT_PRICED : NOT_MEASURED;
  const format = unit === 'amount' ? moneyFormat(amount.totals[0]?.currency ?? '') : (value: number) => valueWords(value, unit);
  const exact = unit === 'tokens' ? (value: number) => exactCount(Math.round(value)) : format;
  return { format, exact, cell: (value) => (value === null ? missing : unit === 'tokens' || unit === 'count' ? value : exact(value)) };
}

/** The most values of the first dimension the chart draws; weeks are all drawn. */
export const CHARTED_GROUPS = 12;

interface PivotRow {
  key: string;
  group: string | null;
  split: string | null;
  /** Each period's cell, undefined where the period has no such run. */
  cells: Array<PivotCell | undefined>;
}

export interface PivotModel extends CardModel, ValueFormat {
  pivot: Pivot;
  /** Bars with their names beside them when there is one series, the largest first, those on too few runs after them and those not measured last; else grouped columns with a legend. */
  items: BarListItem[] | null;
  series: Series[];
  categories: ColumnCategory[];
  remarks: string[];
}

const splitKey = (value: string | null) => `=${value ?? ''}`;
/** How a cell stands beside others: on enough runs, on too few, then not measured. */
function standingOf({ value, measured, runs }: PivotCell, { aggregate }: Pivot, minSample: number): number {
  if (measured === 0) return 2;
  return value === null || (aggregate === 'count' ? runs : measured) < minSample ? 1 : 0;
}

const byValue = (a: PivotRow, b: PivotRow) => Math.max(-1, ...b.cells.map((cell) => cell?.value ?? -1)) - Math.max(-1, ...a.cells.map((cell) => cell?.value ?? -1));

export function pivotModel(read: InsightExplore): PivotModel {
  const { pivot, periods, minSample } = read;
  const { measure, aggregate, group, split } = pivot;
  const { basis } = PIVOT_MEASURE_WORDS[measure];
  const written = valueFormat(measure, read.amount, aggregate === 'count');
  const comparing = periods.length > 1;
  const intentNames = new Map(read.intents.map((intent) => [intent.id, intentName(intent)]));
  const pullRequestNames = new Map(read.pullRequests.map(({ id, title, url }) => [id, pullRequestName(title ?? url, url)]));
  const nameOf = (dimension: PivotDimension, value: string | null) => {
    if (dimension === 'intent') return intentNames.get(value ?? '') ?? NO_INTENT;
    return dimensionValueName(dimension, dimension === 'pull_request' ? (pullRequestNames.get(value ?? '') ?? value) : value, periods);
  };
  const basisOf = (cell: PivotCell) => {
    if (aggregate === 'count') return sampleWords(cell.runs, RUNS, minSample);
    const words = measuredWords(cell.measured, basis, minSample);
    const rests = aggregate === 'p90' ? percentileBasis(words, basis.few, { name: '90th', value: cell.value, count: cell.measured, minSample }) : words;
    return cell.measured === cell.runs ? rests : `${rests}, of ${plural(cell.runs, 'run')}`;
  };
  const noValue = (cell: PivotCell) => (cell.measured === 0 ? String(written.cell(null)) : TOO_FEW);

  const rows = [...grouped(read.cells, (cell) => JSON.stringify([cell.group, cell.split]))].map(([key, cells]): PivotRow => ({ key, group: cells[0]!.group, split: cells[0]!.split, cells: periods.map((_, place) => cells.find((cell) => cell.period === place)) }));
  const byStanding = (a: PivotCell, b: PivotCell) => standingOf(a, pivot, minSample) - standingOf(b, pivot, minSample) || (b.value ?? -1) - (a.value ?? -1);
  const largestFirst = comparing ? byValue : (a: PivotRow, b: PivotRow) => byStanding(a.cells[0]!, b.cells[0]!);
  rows.sort(group === 'week' ? (a, b) => a.group!.localeCompare(b.group!) || largestFirst(a, b) : largestFirst);

  const charted = group === 'week' ? read.groups : read.groups.slice(0, CHARTED_GROUPS);
  const hasOther = read.bars.some((bar) => bar.other);
  // A series of the second dimension is told apart by its plain colour and its name; the period colours are as many as the values the read names, and are free while no periods are compared.
  const series: Series[] = comparing
    ? periods.map(seriesOfPeriod)
    : split === null
      ? [{ key: splitKey(null), label: valueTitle(pivot), slot: 0 }]
      : [...read.splits.map((value, slot): OrdinarySeries => ({ key: splitKey(value), label: nameOf(split, value), slot, colour: periodColour(slot) })), ...(hasOther ? [{ key: OTHER_KEY, label: 'other', slot: read.splits.length, colour: OTHER_COLOUR }] : [])];
  const barKey = (bar: InsightExplore['bars'][number]) => (comparing ? periodKey(bar.period) : bar.other ? OTHER_KEY : splitKey(bar.split));
  const barsOf = grouped(read.bars, (bar) => bar.group);
  const categories = charted.map((value): ColumnCategory => {
    const bars = barsOf.get(value) ?? [];
    return {
      key: splitKey(value),
      label: nameOf(group, value),
      values: Object.fromEntries(bars.map((bar) => [barKey(bar), bar.value ?? undefined])),
      tips: Object.fromEntries(bars.map((bar) => [barKey(bar), `on ${basisOf(bar)}`])),
    };
  });
  const single = series.length === 1 && group !== 'week';
  const items = single ? charted.flatMap((value) => barsOf.get(value) ?? []).sort(byStanding).map((bar): BarListItem => ({ key: splitKey(bar.group), label: nameOf(group, bar.group), value: bar.value ?? 0, basis: `on ${basisOf(bar)}`, ...(bar.value === null ? { verdict: noValue(bar) } : {}) })) : null;

  const top = read.bars.filter((bar) => bar.value !== null && charted.includes(bar.group)).sort(byStanding)[0];
  const seriesName = (bar: InsightExplore['bars'][number]) => (series.length === 1 ? '' : `, ${(series.find(({ key }) => key === barKey(bar)) as OrdinarySeries).label}`);
  const splitCount = new Set(read.cells.map((cell) => cell.split)).size;
  const remarks = [
    ...(charted.length < read.groups.length ? [`The chart draws the ${charted.length} of ${exactCount(read.groups.length)} values of ${lowered(PIVOT_DIMENSION_WORDS[group])} with the most runs; the table lists them all.`] : []),
    ...(comparing && split !== null ? [`The chart compares the periods by ${lowered(PIVOT_DIMENSION_WORDS[group])} alone; the table also groups by ${lowered(PIVOT_DIMENSION_WORDS[split])}.`] : []),
    ...(hasOther && split !== null ? [`The chart names the ${plural(read.splits.length, 'value')} of ${lowered(PIVOT_DIMENSION_WORDS[split])} with the most runs and groups the other ${splitCount - read.splits.length} into "other".`] : []),
    ...(read.severalAreas > 0 ? [`${plural(read.severalAreas, 'run')} of issues with several area labels ${read.severalAreas === 1 ? 'counts' : 'count'} under each of them.`] : []),
  ];
  const nothing = read.cells.every((cell) => cell.measured === 0);
  return {
    ...written,
    pivot,
    items,
    series,
    categories,
    remarks,
    legend: series.length === 1 ? undefined : series.map((held) => ({ series: held })),
    label: top === undefined ? `${pivotTitle(pivot)}: no value.` : `${pivotTitle(pivot)}: highest for ${nameOf(group, top.group)}${seriesName(top)}, ${written.exact(top.value!)}, on ${basisOf(top)}.`,
    table: pivotTable(pivot, periods, rows, written, nameOf),
    basis: sampleWords(read.amount.runs, RUNS, minSample),
    empty: read.amount.runs === 0 || nothing,
    ...(read.amount.runs > 0 && nothing ? { emptyText: `No run in this period has a value for ${lowered(PIVOT_MEASURE_WORDS[measure].label)}` } : {}),
    ...(measure === 'amount' ? amountState(read.amount, minSample) : {}),
  };
}

function pivotTable({ group, split, ...rest }: Pivot, periods: readonly Days[], rows: readonly PivotRow[], { cell: written }: ValueFormat, nameOf: (dimension: PivotDimension, value: string | null) => string): ChartTable {
  const value = valueTitle({ group, split, ...rest });
  const headers = (place: number) => [value, 'Runs with a value', 'Runs'].map((column) => (periods.length === 1 ? column : `${periodLabel(place)} ${lowered(column)}`));
  return withPeriodColours({
    columns: [PIVOT_DIMENSION_WORDS[group], ...(split === null ? [] : [PIVOT_DIMENSION_WORDS[split]]), ...periods.flatMap((_, place) => headers(place))],
    rows: rows.map((row) => [nameOf(group, row.group), ...(split === null ? [] : [nameOf(split, row.split)]), ...row.cells.flatMap((held): Cell[] => (held === undefined ? ['', '', ''] : [held.value === null && held.measured > 0 ? TOO_FEW : written(held.value), held.measured, held.runs]))]),
  });
}

export interface ImpactModel extends CardModel {
  versions: VersionImpact[];
  medianOf: (side: ImpactSide) => string;
  sideBasis: (side: ImpactSide) => string;
  ratioOf: (version: VersionImpact) => string;
}

export function impactModel(read: InsightChangeImpact): ImpactModel {
  const { measure, minSample, versions } = read;
  const { basis, label } = PIVOT_MEASURE_WORDS[measure];
  const { format, cell } = valueFormat(measure, read.amount);
  const medianOf = ({ median }: ImpactSide) => (median === null ? 'no runs' : format(median));
  const ratioOf = ({ before, after, ratio }: VersionImpact) => {
    if (before.runs < minSample || after.runs < minSample) return TOO_FEW;
    return ratio === null ? 'no ratio from a median of 0' : `${ratio.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}×`;
  };
  const emptyText = measure === 'runs' ? 'A run count has no median per run. Choose another measure.' : read.runs > 0 && versions.length === 0 ? 'The record holds no tmb version for these runs' : undefined;
  return {
    versions,
    medianOf,
    sideBasis: ({ runs }) => sampleWords(runs, basis, minSample),
    ratioOf,
    label: `Median ${lowered(label)} before and after each tmb version`,
    table: {
      columns: ['tmb version', 'First run', 'Median before', 'Runs before', 'Median after', 'Runs after', 'After ÷ before'],
      rows: versions.map((held) => [held.version, held.firstRunAt, cell(held.before.median), held.before.runs, cell(held.after.median), held.after.runs, held.ratio ?? ratioOf(held)]),
    },
    ...(measure === 'amount' ? amountState(read.amount, minSample) : {}),
    basis: sampleWords(read.runs, RUNS, minSample),
    ...(emptyText !== undefined || read.runs === 0 ? { empty: true, emptyText } : { empty: measure === 'amount' && read.amount.totals.length !== 1 }),
  };
}

/** The local day of an instant, in words. */
export const instantDay = (at: string) => dayWords(localToday(new Date(at)));

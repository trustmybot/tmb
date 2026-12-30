// Each Insights read's answer as the props its charts draw, with the rows of each card's table and
// CSV, the finding in words, and the not-measured count. The reads compute every statistic; these
// only pick, order, sum for a total and name.
import type { BasisWords, DurationSpread, Granularity, InsightChecks, InsightFlow, InsightOutcomes, InsightQuality, InsightThroughput, InsightTime, InsightTokens, InsightTools, Interval, ModelTokens, ReviewedThing, Spread, StopCause, TimeBucket, TokenCounts, TokenSpread, ToolUses, UsageAmount, WaitingGroup, WaitingItem, WaitingWork } from '../../api/index.ts';
import { authorName, hrefFor, pageHref, runModelText, statusLook } from '../../shared/index.ts';
import { type BarListItem, type ChartLink, type ChartTable, type Choice, type ColumnCategory, type ColumnPanel, groupSeriesIntoOther, type HistogramBucket, type LegendEntry, type Series, type StackedSegment, type StatusSeries } from '../../ui/index.ts';
import { bucketAxis, bucketCell, bucketName, bucketPhrase, dayLabel, durationWords, exactCount, GRANULARITY_NAME, intervalWords, measuredUnitWords, measuredWords, percentileBasis, percentWords, plural, sampleWords, shortCount, TOO_FEW, type UnitCounts, unitWords, NOT_MEASURED, RUNS, CHECKED_TASKS, PULL_REQUESTS } from './format.ts';
import { closedTasksLink, type DrillScope, runsLink } from './drill.ts';
import { foldFew, type TooFew, tooFewOf } from './few.ts';
import { sessionsLeftOutWords } from './filters.ts';
import { AMOUNT_COLUMNS, amountCells, amountFigure, coverageWords, DEFAULT_MEASURE, grouped, markedAmountTip, medianAmountTip, medianTokensTip, sourcedCoverage, stackedTip, type UsageMeasure, usageView, type UsageView, type Viewed } from './measure.ts';
import { type InsightPeriod, periodPhrase } from './period.ts';

/** What every card shows besides its chart: its finding, its rows, and whether it has anything to draw. */
export interface CardModel {
  label: string;
  table: ChartTable;
  legend?: LegendEntry[];
  /** What the chart leaves undrawn for resting on too few rows, named in a line under it. */
  tooFew?: TooFew;
  /** What the card's figures rest on: "12 measured runs". */
  basis?: string;
  /** What the card's amounts cover: "23 of 261 runs priced", when it draws amounts. */
  coverage?: string;
  /** "<n> runs not measured", when the read counted rows it could not measure. */
  note?: string;
  /** Why the card's token figures leave main sessions out, when they do. */
  leftOut?: string;
  /** The subtitle once the read says what it answered, such as by week or by day. */
  subtitle?: string;
  empty: boolean;
  /** What an empty card says when its rows were measured and hold nothing, instead of that there is no data. */
  emptyText?: string;
}

export interface ColumnModel extends CardModel {
  series: Series[];
  categories: ColumnCategory[];
}

export interface BarListModel extends CardModel {
  items: BarListItem[];
}

export interface StackedModel extends CardModel {
  segments: StackedSegment[];
}

export interface HistogramModel extends CardModel {
  buckets: HistogramBucket[];
  markers: { label: string; value: number }[];
}

/** A rate as a RateTile draws it. */
export interface TileRate {
  numerator: number;
  denominator: number;
  few?: string;
  interval?: string;
}

export interface RatesModel extends CardModel {
  firstPass: TileRate;
  checks: TileRate;
}

export const noDataText = (period: InsightPeriod) => `No data ${periodPhrase(period)}`;

/** The reviews a card's figures by pull request leave out; undefined when there is none. */
export const unboundReviewsNote = (count: number) => (count > 0 ? `${plural(count, 'review')} of work not in a pull request yet, left out` : undefined);

export const notMeasuredNote = (count: number, noun = 'run', many = `${noun}s`) => (count > 0 ? `${plural(count, noun, many)} not measured` : undefined);

/** "<n> runs and <m> main sessions not measured"; undefined when every one was measured. */
export const unitsNotMeasuredNote = (counts: UnitCounts) => (counts.runs + counts.sessions > 0 ? `${unitWords(counts)} not measured` : undefined);

const notMeasuredUnits = (counts: Pick<TokenCounts, 'notMeasured' | 'sessionsNotMeasured'>): UnitCounts => ({ runs: counts.notMeasured, sessions: counts.sessionsNotMeasured });

export const NO_TASK = 'no task named';
const ENDED_RUNS: BasisWords = { one: 'ended run', many: 'ended runs', few: TOO_FEW };
const TOOL_RUNS: BasisWords = { one: 'run with tool counts', many: 'runs with tool counts', few: TOO_FEW };
const STOPPED_RUNS: BasisWords = { one: 'stopped run with a cause', many: 'stopped runs with a cause', few: TOO_FEW };
const TIMED_COMMAND_RUNS: BasisWords = { one: 'timed command run', many: 'timed command runs', few: TOO_FEW };
export const CLOSED_TASKS: BasisWords = { one: 'closed task', many: 'closed tasks', few: TOO_FEW };
const REVIEWS: BasisWords = { one: 'review', many: 'reviews', few: TOO_FEW };
const COMMAND_RUNS: BasisWords = { one: 'command run', many: 'command runs', few: TOO_FEW };
const MEASURED_TASKS: BasisWords = { one: 'task with measured runs', many: 'tasks with measured runs', few: TOO_FEW };
const REFUSALS: BasisWords = { one: 'refusal', many: 'refusals', few: TOO_FEW };
const WAITING_ITEMS: BasisWords = { one: 'item waiting now', many: 'items waiting now', few: TOO_FEW };
const ISSUES_CHANGED: BasisWords = { one: 'issue opened or closed', many: 'issues opened or closed', few: TOO_FEW };
const MEASURED_ISSUES: BasisWords = { one: 'closed issue with measured runs', many: 'closed issues with measured runs', few: TOO_FEW };
const PRICED_ISSUES: BasisWords = { one: 'closed issue with priced runs', many: 'closed issues with priced runs', few: TOO_FEW };
const REVIEWED_THINGS: BasisWords = { one: 'reviewed pull request or task', many: 'reviewed pull requests and tasks', few: TOO_FEW };
const CHECK_RUNS: BasisWords = { one: 'check run', many: 'check runs', few: TOO_FEW };

/** A column's links by its series, without those that lead nowhere. */
const linksOf = (links: Record<string, ChartLink | undefined>) => {
  const held = Object.entries(links).flatMap(([key, link]) => (link ? [[key, link] as const] : []));
  return held.length === 0 ? {} : { links: Object.fromEntries(held) };
};

/** A bucket's place on a chart over time: in full for the tooltip, short under the column. */
export const bucketColumn = (bucket: TimeBucket) => ({ key: bucket.from, label: bucketName(bucket), axis: bucketAxis(bucket) });

/**
 * The finding over several groups, each on its own count: the first of `ranked` leads those with
 * enough rows, and a group with fewer is named as too few to compare, never ranked. A group counts
 * runs unless it names main sessions among them.
 */
function leadWords(ranked: readonly { name: string; count: number; sessions?: number }[], minSample: number, lead: (name: string) => string): string {
  const enough = ranked.filter((g) => g.count >= minSample);
  const unitsOf = ({ count, sessions = 0 }: { count: number; sessions?: number }): UnitCounts => ({ runs: count - sessions, sessions });
  const few = ranked.filter((g) => g.count < minSample).map((g) => `${g.name} ${unitWords(unitsOf(g))}`);
  const parts = enough.length > 0 ? [lead(enough[0]!.name)] : [];
  if (few.length > 0) parts.push(ranked.length === 1 ? `${few[0]!}, ${TOO_FEW}.` : `Too few to compare: ${few.join(', ')}.`);
  return parts.join(' ');
}

/** A status series with the Badge's icon and word for `status`, at its fixed `slot` in the chart. */
export const statusSeries = (status: string, slot: number): StatusSeries => ({ key: status, kind: 'status', slot, ...statusLook(status) });

const sum = (values: readonly number[]) => values.reduce((total, n) => total + n, 0);

/** The bucket with the most, the earliest of equals; null when every one has none. */
function peakOf<T extends TimeBucket>(buckets: readonly T[], value: (bucket: T) => number): { bucket: T; value: number } | null {
  let best: { bucket: T; value: number } | null = null;
  for (const bucket of buckets) {
    const v = value(bucket);
    if (v > 0 && (best === null || v > best.value)) best = { bucket, value: v };
  }
  return best;
}

export type TokenMeasure = 'output' | 'input' | 'cacheRead' | 'cacheWrite';

/** Each kind of token, a card and a series of its own; output leads, as cache reads would swamp any sum. */
export const TOKEN_MEASURES: readonly { measure: TokenMeasure; title: string; words: string }[] = [
  { measure: 'output', title: 'Output tokens', words: 'output tokens' },
  { measure: 'input', title: 'Input tokens', words: 'input tokens' },
  { measure: 'cacheRead', title: 'Cache read tokens', words: 'cache read tokens' },
  { measure: 'cacheWrite', title: 'Cache write tokens', words: 'cache write tokens' },
];
export const LEAD_TOKEN_MEASURE: TokenMeasure = 'output';

/** What the Tokens card can draw over time beside one kind of token. */
export type TokensFigure = TokenMeasure | 'total' | 'cacheShare' | 'toolUses';
/** The address's name for what the Tokens card draws. */
export const TOKENS_FIGURE_PARAM = 'tokens_of';
export const TOKENS_FIGURE_CHOICES: readonly { value: TokensFigure; label: string }[] = [
  { value: LEAD_TOKEN_MEASURE, label: 'Output tokens' },
  { value: 'total', label: 'Total tokens' },
  { value: 'cacheShare', label: 'Cache read share' },
  { value: 'toolUses', label: 'Tool uses' },
];
export const tokensFigureOf = (params: URLSearchParams): TokensFigure => TOKENS_FIGURE_CHOICES.find((choice) => choice.value === params.get(TOKENS_FIGURE_PARAM))?.value ?? LEAD_TOKEN_MEASURE;
/** The address's change for a choice; the default one is left out of it. */
export const tokensFigureChange = (figure: TokensFigure): Record<string, string | null> => ({ [TOKENS_FIGURE_PARAM]: figure === LEAD_TOKEN_MEASURE ? null : figure });
export const tokensFigureTitle = (figure: TokensFigure) => (TOKEN_MEASURES.find((t) => t.measure === figure)?.title ?? TOKENS_FIGURE_CHOICES.find((choice) => choice.value === figure)!.label);

export interface TokensModel extends ColumnModel, Viewed {
  /** The other kinds' totals, shown beside the lead one. */
  others: { title: string; value: string }[];
  /** What else the card says of its figures. */
  remarks: string[];
}

/** Why the cards of one kind of token each become one card when amounts are drawn. */
const EVERY_KIND = 'An amount covers every kind of token, as the record prices a run as a whole: this card stands for the output, input, cache read and cache write ones.';
const AMOUNT_BESIDE_A_KIND = 'The amounts in the tooltips and the table cover every kind of token, not this kind alone.';

export const perWords = (granularity: Granularity) => `per ${granularity}`;

/** A bucket's tokens as the chart stacks them: the runs' per model, then the main sessions' per role and model. */
const tokenEntries = (bucket: InsightTokens['buckets'][number]) => [
  ...bucket.models.map((m) => ({ ...m, sessions: 0, source: 'Runs', key: `run:${m.model}`, label: `Runs · ${m.model}` })),
  ...bucket.mainModels.map((m) => ({ ...m, runs: 0, source: `Main session · ${m.role}`, key: `main:${m.role}:${m.model}`, label: `Main session · ${m.role} · ${m.model}` })),
];

type TokenEntry = ReturnType<typeof tokenEntries>[number];

const allKinds = (e: ModelTokens) => sum(TOKEN_MEASURES.map((t) => e[t.measure]));

/** Tokens of one kind or of all, or the amount, over time, stacked by source and model: the series with the most output tokens, the same ones on every card, or with the largest amount, then the rest as one. The table names every one. */
export function tokensChart(read: InsightTokens, period: InsightPeriod, kind: TokenMeasure | 'total' = LEAD_TOKEN_MEASURE, measure: UsageMeasure = DEFAULT_MEASURE): TokensModel {
  const view = usageView(measure, read.amount, read.minSample);
  const inTokens = measure === 'tokens';
  const usedOf = (e: TokenEntry) => ({ outputTokens: e.output, amount: e.amount });
  const buckets = read.buckets.map((bucket) => ({ ...bucket, entries: tokenEntries(bucket) }));
  const isDrawn = (e: TokenEntry) => view.valueOf(usedOf(e)) !== null;
  const entries = buckets.flatMap((b) => b.entries.filter(isDrawn));
  const valueOf = (e: TokenEntry) => (inTokens ? (kind === 'total' ? allKinds(e) : e[kind]) : (view.valueOf(usedOf(e)) ?? 0));
  const rankOf = (e: TokenEntry) => view.valueOf(usedOf(e)) ?? 0;
  const totalOf = (of: (e: TokenEntry) => number, key?: string) => sum(entries.filter((e) => key === undefined || e.key === key).map(of));
  const named = new Map(entries.map((e) => [e.key, { label: e.label, slot: e.slot }]));
  const rank = new Map([...named.keys()].map((key) => [key, totalOf(rankOf, key)]));
  const ranked = [...named.keys()].sort((a, b) => rank.get(b)! - rank.get(a)! || a.localeCompare(b));
  const { series, drawnKey } = groupSeriesIntoOther(ranked.map((key) => ({ key, ...named.get(key)! })));
  const drawn = (of: readonly TokenEntry[]) => {
    const values: Record<string, number> = {};
    for (const e of of) values[drawnKey(e.key)] = (values[drawnKey(e.key)] ?? 0) + valueOf(e);
    return values;
  };
  const totals = drawn(entries);
  const legend: LegendEntry[] = series.map((s) => ({ series: s, value: view.format(totals[s.key] ?? 0) }));
  const categories = buckets.map((b) => ({
    ...bucketColumn(b),
    values: drawn(b.entries.filter(isDrawn)),
    tips: Object.fromEntries([...grouped(b.entries.filter(isDrawn), (e) => drawnKey(e.key))].map(([key, held]) => [key, stackedTip(view, held.map(usedOf), b.amount)])),
    ...columnRests(view, b, read.minSample),
  }));
  const words = inTokens ? tokensFigureTitle(kind).toLowerCase() : view.noun;
  const total = totalOf(valueOf);
  const peak = peakOf(buckets, (b) => sum(b.entries.map(valueOf)));
  const top = [...ranked].sort((a, b) => totalOf(valueOf, b) - totalOf(valueOf, a))[0];
  const lead = kind === LEAD_TOKEN_MEASURE || kind === 'total';
  const columns = lead ? TOKEN_MEASURES : TOKEN_MEASURES.filter((t) => t.measure === kind);
  const headers = [...columns.map((t) => t.title), ...(lead ? ['Total tokens'] : [])];
  const finding = peak === null || top === undefined ? null : { peak: `most ${bucketPhrase(peak.bucket, read.granularity)} with ${view.format(peak.value)}`, top: named.get(top)!.label, share: percentWords(totalOf(valueOf, top) / total) };
  return {
    series,
    categories,
    legend,
    others: inTokens ? TOKEN_MEASURES.filter((t) => t.measure !== kind).map((t) => ({ title: t.title, value: shortCount(totalOf((e) => e[t.measure])) })) : [],
    remarks: inTokens ? (lead ? [] : [AMOUNT_BESIDE_A_KIND]) : [EVERY_KIND],
    empty: total === 0,
    emptyText: read.runs + read.sessions > 0 ? `0 ${words} ${periodPhrase(period)}` : undefined,
    subtitle: `${words.charAt(0).toUpperCase()}${words.slice(1)} ${perWords(read.granularity)}, stacked by source and model`,
    label:
      finding === null
        ? `No ${words} ${periodPhrase(period)}`
        : inTokens
          ? `${shortCount(total)} ${words} ${periodPhrase(period)}, ${finding.peak}; ${finding.top} used ${finding.share} of them.`
          : `${view.format(total)} ${periodPhrase(period)}, ${finding.peak}; ${finding.top} was ${finding.share} of it, ${coverageWords(read.amount)}.`,
    table: {
      columns: [GRANULARITY_NAME[read.granularity], 'Source', 'Model ID', 'Runs', 'Main sessions', ...headers, ...AMOUNT_COLUMNS],
      rows: buckets.flatMap((b) => [
        ...b.entries.map((e) => [bucketCell(b), e.source, e.model, e.runs, e.sessions, ...columns.map((t) => e[t.measure]), ...(lead ? [allKinds(e)] : []), ...amountCells(e.amount)]),
        ...(b.notMeasured + b.sessionsNotMeasured > 0 ? [[bucketCell(b), NOT_MEASURED, NOT_MEASURED, b.notMeasured, b.sessionsNotMeasured, ...headers.map(() => NOT_MEASURED), ...AMOUNT_COLUMNS.map(() => NOT_MEASURED)]] : []),
      ]),
    },
    basis: measuredUnitWords(read, read.minSample),
    note: unitsNotMeasuredNote(notMeasuredUnits(read)),
    leftOut: sessionsLeftOutWords(read.sessionsLeftOut),
    view,
    ...view.state,
  };
}

/** A figure over time as one column a bucket, with no split by model: `value` is null where the bucket has none to draw. */
function plainFigure(read: InsightTokens, period: InsightPeriod, figure: { title: string; series: string; how: string; view: UsageView; whole: number | null; columns: string[]; of: (bucket: InsightTokens['buckets'][number]) => { value: number | null; held: boolean; basis: string; cells: (string | number)[] } }): TokensModel {
  const { title, series, how, view, whole, columns } = figure;
  const buckets = read.buckets.map((bucket) => ({ ...bucket, ...figure.of(bucket) }));
  const peak = peakOf(buckets, (b) => b.value ?? 0);
  return {
    series: [{ key: series, label: title.toLowerCase(), slot: 0 }],
    categories: buckets.map((b) => ({ ...bucketColumn(b), values: b.value === null ? {} : { [series]: b.value }, ...(b.value === null ? (b.held ? { notMeasured: true as const } : {}) : { basis: `column on ${b.basis}` }) })),
    others: [],
    remarks: [],
    empty: whole === null,
    subtitle: `${how}, ${perWords(read.granularity)}`,
    label: whole === null ? `No ${title.toLowerCase()} ${periodPhrase(period)}` : `${title} ${periodPhrase(period)}: ${view.format(whole)}${peak === null ? '' : `, most ${bucketPhrase(peak.bucket, read.granularity)} with ${view.format(peak.value)}`}.`,
    table: { columns: [GRANULARITY_NAME[read.granularity], ...columns], rows: buckets.map((b) => [bucketCell(b), ...b.cells]) },
    view,
  };
}

/** The share of the prompt tokens read from the cache over time, of the runs and main sessions together. */
function cacheShareChart(read: InsightTokens, period: InsightPeriod): TokensModel {
  const promptOf = (buckets: InsightTokens['buckets']) => {
    const entries = buckets.flatMap(tokenEntries);
    const cached = sum(entries.map((e) => e.cacheRead));
    const prompt = cached + sum(entries.map((e) => e.input + e.cacheWrite));
    return { cached, prompt, share: prompt === 0 ? null : cached / prompt };
  };
  return {
    ...plainFigure(read, period, {
      title: tokensFigureTitle('cacheShare'),
      series: 'cache_share',
      how: 'Cache reads as a share of prompt tokens',
      view: { ...usageView('tokens', read.amount, read.minSample), format: percentWords, exact: percentWords },
      whole: promptOf(read.buckets).share,
      columns: ['Cache read share', 'Cache read tokens', 'Input, cache read and cache write tokens', 'Runs', 'Main sessions'],
      of: (bucket) => {
        const { cached, prompt, share } = promptOf([bucket]);
        return { value: share, held: bucket.runs + bucket.notMeasured + bucket.sessions + bucket.sessionsNotMeasured > 0, basis: measuredUnitWords(bucket, read.minSample), cells: [share === null ? NOT_MEASURED : percentWords(share), cached, prompt, bucket.runs, bucket.sessions] };
      },
    }),
    basis: measuredUnitWords(read, read.minSample),
    note: unitsNotMeasuredNote(notMeasuredUnits(read)),
    leftOut: sessionsLeftOutWords(read.sessionsLeftOut),
  };
}

/** The tool calls of the agent runs over time. */
function toolUsesChart(read: InsightTokens, period: InsightPeriod): TokensModel {
  const totalOf = (key: keyof ToolUses) => sum(read.buckets.map(({ toolUses }) => toolUses[key]));
  return {
    ...plainFigure(read, period, {
      title: tokensFigureTitle('toolUses'),
      series: 'tool_uses',
      how: 'Tool calls of the agent runs',
      view: usageView('tokens', read.amount, read.minSample),
      whole: totalOf('runs') === 0 ? null : totalOf('calls'),
      columns: ['Tool uses', 'Runs', 'Runs not measured'],
      of: ({ toolUses: { calls, runs, notMeasured } }) => ({ value: runs === 0 ? null : calls, held: notMeasured > 0, basis: sampleWords(runs, TOOL_RUNS, read.minSample), cells: [runs === 0 && notMeasured > 0 ? NOT_MEASURED : calls, runs, notMeasured] }),
    }),
    remarks: ['Main sessions are left out: the record holds no tool count for one.'],
    basis: sampleWords(totalOf('runs'), TOOL_RUNS, read.minSample),
    note: notMeasuredNote(totalOf('notMeasured')),
  };
}

/** What the Tokens card draws; an amount stands for every figure. */
export function tokensFigureChart(read: InsightTokens, period: InsightPeriod, figure: TokensFigure, measure: UsageMeasure): TokensModel {
  if (measure === 'tokens' && figure === 'cacheShare') return cacheShareChart(read, period);
  if (measure === 'tokens' && figure === 'toolUses') return toolUsesChart(read, period);
  return tokensChart(read, period, figure === 'cacheShare' || figure === 'toolUses' ? LEAD_TOKEN_MEASURE : figure, measure);
}

/** What a column of tokens rests on, or that its bucket holds only rows without the measure drawn. */
export function columnRests(view: UsageView, bucket: TokenCounts & { amount: UsageAmount }, minSample: number): { notMeasured?: true; basis?: string } {
  const all = bucket.runs + bucket.notMeasured + bucket.sessions + bucket.sessionsNotMeasured;
  if (view.measure === 'amount') return all > 0 && bucket.amount.totals.length === 0 ? { notMeasured: true } : {};
  if (bucket.runs + bucket.sessions > 0) return { basis: `column on ${measuredUnitWords(bucket, minSample)}` };
  return all > 0 ? { notMeasured: true } : {};
}

/** What the card is drawn over, for the links from its marks to their runs or tasks, which it has none of when left out. */
type Drill = Omit<DrillScope, 'period'>;

export function throughputChart(read: InsightThroughput, period: InsightPeriod, drill?: Drill): ColumnModel {
  const linkOf = (b: InsightThroughput['buckets'][number]) => (drill && b.closed > 0 ? closedTasksLink({ ...drill, period }, b.closed, b) : undefined);
  const total = sum(read.buckets.map((b) => b.closed));
  const peak = peakOf(read.buckets, (b) => b.closed);
  return {
    series: [{ key: 'closed', label: 'closed tasks', slot: 0 }],
    categories: read.buckets.map((b) => ({ ...bucketColumn(b), values: { closed: b.closed }, ...linksOf({ closed: linkOf(b) }) })),
    empty: total === 0,
    subtitle: `Tasks that reached done, ${perWords(read.granularity)}`,
    label: peak === null ? `No tasks closed ${periodPhrase(period)}` : `${plural(total, 'task')} closed ${periodPhrase(period)}, most ${bucketPhrase(peak.bucket, read.granularity)} with ${exactCount(peak.value)}.`,
    table: { columns: [GRANULARITY_NAME[read.granularity], 'Closed tasks'], rows: read.buckets.map((b) => [bucketCell(b), b.closed]), rowLinks: read.buckets.map(linkOf) },
    basis: sampleWords(total, CLOSED_TASKS, read.minSample),
    note: notMeasuredNote(read.notMeasured, 'closed task'),
  };
}

export function toolsChart(read: InsightTools): BarListModel {
  const items: BarListItem[] = read.tools.map((t) => ({ key: `tool:${t.tool}`, label: t.tool, value: t.calls }));
  const otherLabel = `other (${plural(read.other.tools, 'tool')})`;
  if (read.other.calls > 0) items.push({ key: 'other', label: otherLabel, value: read.other.calls });
  const total = sum(items.map((i) => i.value));
  const top = read.tools[0];
  return {
    items,
    empty: total === 0,
    label: top === undefined ? 'No tool calls' : `${top.tool} was called most, ${exactCount(top.calls)} of ${plural(total, 'call')}.`,
    table: { columns: ['Tool', 'Calls'], rows: items.map((i) => [i.label, i.value]) },
    basis: sampleWords(read.runs, TOOL_RUNS, read.minSample),
    note: notMeasuredNote(read.notMeasured),
  };
}

type Role = InsightTime['roles'][number];
const DURATION_COLUMNS = ['From', 'To', 'Runs'];

export interface DurationModel extends HistogramModel {
  /** The runs above the far fence, longest first; `more` of them past the list, `countedIn` the figures that hold them. */
  apart: { fence: string; countedIn: string; runs: DurationSpread['outliers']; more: number; count: number } | null;
}

export function durationHistogram(role: Role, minSample: number): DurationModel {
  const d = role.durationMs;
  const measured = d.count > 0 && d.p50 !== null;
  const apart = d.outlierCount > 0 && d.fence !== null ? { fence: durationWords(d.fence), countedIn: d.p90 === null ? 'the median' : 'the median and p90', runs: d.outliers, more: d.outlierCount - d.outliers.length, count: d.outlierCount } : null;
  const basis = percentileBasis(sampleWords(d.count, ENDED_RUNS, minSample), ENDED_RUNS.few, { name: '90th', value: d.p90, count: d.count, minSample });
  return {
    buckets: d.buckets,
    markers: measured
      ? [{ label: 'median', value: d.p50! }, ...(d.p90 === null ? [] : [{ label: 'p90', value: d.p90 }])]
      : [],
    apart,
    subtitle: `How long each ${role.role} run took, the median${d.p90 === null ? '' : ' and the 90th percentile'} marked`,
    empty: !measured,
    label: measured
      ? `${role.role} runs took ${durationWords(d.p50!)} at the median${d.p90 === null ? '' : ` and ${durationWords(d.p90)} at the 90th percentile`}, over ${basis}${apart ? `; ${plural(apart.count, 'run')} above ${apart.fence} listed apart` : ''}.`
      : `No ${role.role} run has a duration`,
    table: {
      columns: DURATION_COLUMNS,
      rows: [...d.buckets.map((b) => [durationWords(b.from), durationWords(b.to), b.count]), ...(apart ? [[`above ${apart.fence}`, 'listed apart', apart.count]] : [])],
    },
    basis: measured ? basis : undefined,
    note: notMeasuredNote(d.notMeasured),
  };
}

/** The card of the roles on too few ended runs for a histogram of their own, whose table still holds each one's. */
export function fewDurations(roles: readonly Role[], minSample: number): CardModel {
  const histograms = roles.map((role) => ({ role: role.role, table: durationHistogram(role, minSample).table }));
  return {
    label: 'Roles on too few ended runs to compare',
    empty: false,
    ...tooFewOf('runs', roles.map(({ role, durationMs }) => ({ key: role, name: role, restsOn: plural(durationMs.count, ENDED_RUNS.one, ENDED_RUNS.many) }))),
    table: { columns: ['Role', ...DURATION_COLUMNS], rows: histograms.flatMap(({ role, table }) => table.rows.map((row) => [role, ...row])) },
    note: notMeasuredNote(sum(roles.map(({ durationMs }) => durationMs.notMeasured))),
  };
}

/** The duration card when no role ran in the period. */
export const noRoleDurations = (read: InsightTime): CardModel => ({
  label: 'No runs',
  empty: true,
  table: { columns: DURATION_COLUMNS, rows: [] },
  note: notMeasuredNote(read.notMeasured),
});

export type RoleMeasure = 'toolCalls' | 'outputTokens' | 'amount' | 'cacheHitShare';

/** The spread's units of a token measure, runs and main sessions apart; null for tool calls, which only runs have. */
const unitsOfSpread = (spread: Spread | TokenSpread): { measured: UnitCounts; notMeasured: UnitCounts } | null =>
  'sessions' in spread
    ? { measured: { runs: spread.count - spread.sessions, sessions: spread.sessions }, notMeasured: { runs: spread.notMeasured - spread.sessionsNotMeasured, sessions: spread.sessionsNotMeasured } }
    : null;

/** A table's cell for a 90th or 95th percentile, in words when it rests on too few rows for one. */
const highCell = (value: number | null, format: (value: number) => string) => (value === null ? TOO_FEW : format(value));

const addUnits = (all: readonly UnitCounts[]): UnitCounts => ({ runs: sum(all.map((c) => c.runs)), sessions: sum(all.map((c) => c.sessions)) });

const MEASURE_WORDS: Record<RoleMeasure, string> = { toolCalls: 'tool calls', outputTokens: 'output tokens', amount: 'amount', cacheHitShare: 'cache-hit share' };

const MEASURE_TITLES: Record<RoleMeasure, string> = { toolCalls: 'Tool calls', outputTokens: 'Output tokens', amount: 'Amount', cacheHitShare: 'Cache-hit share' };

/** One bar per role that has the measure on enough runs: its median, with its p95 marked where it rests on enough rows for one. A token measure counts main sessions beside runs, and one of usage says the other in its tooltip and its table. */
export function roleMeasureBars(read: InsightTime, measure: RoleMeasure, format: (value: number) => string): BarListModel {
  const usage = measure === 'outputTokens' || measure === 'amount';
  const state = measure === 'amount' ? usageView(measure, read.amount, read.minSample).state : {};
  const roleOf = (name: string) => read.roles.find((r) => r.role === name)!;
  const otherMedian = (name: string) => {
    const { outputTokens, amount } = roleOf(name);
    const { p50: median, tally } = amount;
    if (measure === 'outputTokens') return medianAmountTip({ median, tally });
    return medianTokensTip(outputTokens.p50);
  };
  const otherCells = (name: string) => {
    const { outputTokens, amount } = roleOf(name);
    return measure === 'amount' ? [outputTokens.p50 === null ? NOT_MEASURED : exactCount(outputTokens.p50), sourcedCoverage(amount.tally)] : [amountFigure(amount.p50, amount.tally), sourcedCoverage(amount.tally)];
  };
  const measured = read.roles.map((r) => ({ role: r.role, spread: r[measure] })).filter((r): r is { role: string; spread: Spread & { p50: number; max: number } } => r.spread.count > 0 && r.spread.p50 !== null && r.spread.max !== null);
  const tokenMeasure = measure !== 'toolCalls';
  const basisOf = (spread: Spread) => {
    const units = unitsOfSpread(spread);
    const words = units === null ? sampleWords(spread.count, TOOL_RUNS, read.minSample) : measuredUnitWords(units.measured, read.minSample);
    return percentileBasis(words, TOO_FEW, { name: '95th', value: spread.p95, count: spread.count, minSample: read.minSample });
  };
  const countCells = (spread: Spread) => {
    const units = unitsOfSpread(spread);
    return units === null ? [spread.count] : [units.measured.runs, units.measured.sessions];
  };
  const unitsOf = (which: 'measured' | 'notMeasured') => addUnits(read.roles.flatMap((r) => unitsOfSpread(r[measure])?.[which] ?? []));
  const restsOn = (role: string, spread: Spread) => (measure === 'amount' ? percentileBasis(`${coverageWords(roleOf(role).amount.tally)}${spread.count < read.minSample ? `, ${TOO_FEW}` : ''}`, TOO_FEW, { name: '95th', value: spread.p95, count: spread.count, minSample: read.minSample }) : `on ${basisOf(spread)}`);
  const { drawn, few } = foldFew(measured, ({ spread }) => spread.count >= read.minSample);
  const fewRestsOn = (role: string, spread: Spread) => (measure === 'amount' ? coverageWords(roleOf(role).amount.tally) : unitWords(unitsOfSpread(spread)?.measured ?? { runs: spread.count, sessions: 0 }));
  const fewThings = few.some(({ spread }) => (unitsOfSpread(spread)?.measured.sessions ?? 0) > 0) ? 'runs or main sessions' : 'runs';
  const items = drawn.map(({ role, spread }) => ({ key: role, label: role, value: spread.p50, ...(spread.p95 === null ? {} : { marker: { label: 'p95', value: spread.p95 } }), basis: restsOn(role, spread), ...(usage ? { tip: otherMedian(role) } : {}) }));
  const ranked = [...measured].sort((a, b) => b.spread.p50 - a.spread.p50);
  const lead = (name: string) => {
    const { spread } = ranked.find((r) => r.role === name)!;
    const units = unitsOfSpread(spread)?.measured;
    const noun = !units || units.sessions === 0 ? 'runs' : units.runs === 0 ? 'sessions' : 'runs and sessions';
    return `${name} ${noun} have the highest median ${MEASURE_WORDS[measure]}, ${format(spread.p50)}${spread.p95 === null ? '' : `, with a p95 of ${format(spread.p95)}`}.`;
  };
  return {
    items,
    ...tooFewOf(fewThings, few.map(({ role, spread }) => ({ key: role, name: role, restsOn: fewRestsOn(role, spread) }))),
    empty: items.length === 0,
    label: ranked.length === 0 ? `No run ${tokenMeasure ? 'or main session ' : ''}has ${MEASURE_WORDS[measure]}` : `${MEASURE_TITLES[measure]} by role. ${leadWords(ranked.map((r) => ({ name: r.role, count: r.spread.count, sessions: unitsOfSpread(r.spread)?.measured.sessions })), read.minSample, lead)}`,
    table: { columns: ['Role', ...(measure === 'amount' ? ['Runs priced', 'Main sessions priced'] : ['Runs measured', ...(tokenMeasure ? ['Main sessions measured'] : [])]), 'Median', 'p95', 'Max', ...(usage ? [measure === 'amount' ? 'Median output tokens' : 'Median amount', 'Amount covers'] : [])], rows: measured.map(({ role, spread }) => [role, ...countCells(spread), format(spread.p50), highCell(spread.p95, format), format(spread.max), ...(usage ? otherCells(role) : [])]) },
    basis: tokenMeasure ? measuredUnitWords(unitsOf('measured'), read.minSample) : sampleWords(sum(measured.map((r) => r.spread.count)), TOOL_RUNS, read.minSample),
    note: tokenMeasure ? unitsNotMeasuredNote(unitsOf('notMeasured')) : notMeasuredNote(sum(read.roles.map((r) => r[measure].notMeasured))),
    leftOut: tokenMeasure ? sessionsLeftOutWords(read.sessionsLeftOut) : undefined,
    ...state,
  };
}

export const RATE_WORDS = {
  firstPass: { title: 'First-pass rate', of: 'reviewed pull requests and tasks', did: 'passed their first review' },
  checks: { title: 'Check pass rate', of: 'check runs', did: 'passed' },
} as const;

export const tileInterval = (interval: Interval | null) => (interval === null ? {} : { interval: intervalWords(interval) });
/** A table's cell for a rate's interval. */
export const intervalCell = (interval: Interval | null) => (interval === null ? 'not measured' : `${percentWords(interval.low)} to ${percentWords(interval.high)}`);

export function qualityRates(read: InsightQuality): RatesModel {
  const fewWords = (count: number, basis: BasisWords) => (count > 0 && count < read.minSample ? { few: basis.few } : {});
  const firstPass = { numerator: read.passedFirst, denominator: read.reviewed, ...fewWords(read.reviewed, REVIEWED_THINGS), ...tileInterval(read.intervals.firstPass) };
  const checks = { numerator: read.checksPassed, denominator: read.checkRuns, ...fewWords(read.checkRuns, CHECK_RUNS), ...tileInterval(read.intervals.checkPass) };
  const words = (rate: number | null, title: string) => (rate === null ? `${title} not measured` : `${title} ${percentWords(rate)}`);
  return {
    firstPass,
    checks,
    empty: read.reviewed === 0 && read.checkRuns === 0,
    label: `${words(read.firstPassRate, RATE_WORDS.firstPass.title)}; ${words(read.checkPassRate, RATE_WORDS.checks.title).toLowerCase()}.`,
    table: {
      columns: ['Rate', 'Passed', 'Of', 'Percent', '95% interval'],
      rows: [
        [RATE_WORDS.firstPass.title, read.passedFirst, read.reviewed, read.firstPassRate === null ? 'not measured' : percentWords(read.firstPassRate), intervalCell(read.intervals.firstPass)],
        [RATE_WORDS.checks.title, read.checksPassed, read.checkRuns, read.checkPassRate === null ? 'not measured' : percentWords(read.checkPassRate), intervalCell(read.intervals.checkPass)],
      ],
    },
    basis: `${measuredWords(read.reviewed, REVIEWED_THINGS, read.minSample)}; ${measuredWords(read.checkRuns, CHECK_RUNS, read.minSample)}`,
    note: joined(notMeasuredNote(read.notMeasured, 'review or check run', 'reviews and check runs'), unboundReviewsNote(read.notInPullRequest)),
  };
}

export interface FirstChecksModel extends StackedModel {
  rate: TileRate;
}

export const FIRST_CHECK_WORDS = { title: 'First-time pass rate', of: 'tasks', did: 'passed their first check run' } as const;

/** How a task's first check run ended, each with its own icon and words; a setup failure is no failure of the work, so it takes a warning's look. */
const FIRST_CHECK_SERIES: Record<'passed' | 'failedWork' | 'failedSetup', StatusSeries> = {
  passed: { ...statusSeries('passed', 0), word: 'passed first time' },
  failedWork: { ...statusSeries('failed', 1), key: 'failed_work', word: 'failed on the work' },
  failedSetup: { ...statusSeries('not_run', 2), key: 'failed_setup', word: 'failed on setup' },
};

/** The first-time pass rate, and every task's first check run as passed, failed on the work or failed on its worktree's setup. */
export function firstChecks(read: InsightQuality): FirstChecksModel {
  const { tasks, passed, failedWork, failedSetup, notMeasured } = read.firstChecks;
  const segments = [
    { series: FIRST_CHECK_SERIES.passed, value: passed },
    { series: FIRST_CHECK_SERIES.failedWork, value: failedWork },
    { series: FIRST_CHECK_SERIES.failedSetup, value: failedSetup },
  ];
  return {
    rate: { numerator: passed, denominator: tasks, ...(tasks > 0 && tasks < read.minSample ? { few: TOO_FEW } : {}), ...tileInterval(read.intervals.firstChecks) },
    segments,
    empty: tasks === 0,
    label: tasks === 0 ? 'No task has a first check run' : `${exactCount(passed)} of ${plural(tasks, 'task')} passed the first check run; ${exactCount(failedWork)} failed on the work and ${exactCount(failedSetup)} on setup.`,
    table: { columns: ['First check run', 'Tasks'], rows: segments.map((s) => [s.series.word, s.value]) },
    basis: measuredWords(tasks, CHECKED_TASKS, read.minSample),
    note: notMeasuredNote(notMeasured, 'task'),
  };
}

export function reviewsPassed(read: InsightQuality): StackedModel {
  const { pass, fail } = read.verdicts;
  const total = pass + fail;
  return {
    segments: [
      { series: statusSeries('pass', 0), value: pass },
      { series: statusSeries('fail', 1), value: fail },
    ],
    empty: total === 0,
    label: total === 0 ? 'No review verdicts' : `${percentWords(pass / total)} of reviews passed: ${exactCount(pass)} of ${plural(total, 'review')} passed and ${exactCount(fail)} failed.`,
    table: { columns: ['Verdict', 'Reviews'], rows: [['pass', pass], ['fail', fail]] },
    basis: `${measuredWords(total, REVIEWS, read.minSample)}${read.intervals.reviewsPassed === null ? '' : `; ${percentWords(pass / total)} passed, ${intervalWords(read.intervals.reviewsPassed)}`}`,
  };
}

export interface ListedModel extends BarListModel {
  /** The rows past the list, in words; undefined when it holds them all. */
  more?: string;
}

export const moreWords = (count: number, noun: string, many?: string) => (count > 0 ? `and ${plural(count, `more ${noun}`, many && `more ${many}`)}` : undefined);

export const joined = (...notes: (string | undefined)[]) => notes.filter(Boolean).join('; ') || undefined;

/** One bar per check command, most failures first, each on how many times it ran. */
export function failingChecks(read: InsightQuality): ListedModel {
  const { commands, runs, failed, notRun } = read.failingChecks;
  const failing = commands.rows.filter((c) => c.failed > 0);
  const lead = (name: string) => {
    const top = failing.find((c) => c.command === name)!;
    return `${name} failed most, ${exactCount(top.failed)} of ${plural(top.runs, 'run')}.`;
  };
  return {
    items: commands.rows.map((c) => ({ key: c.command, label: c.command, value: c.failed, basis: `${percentWords(c.failRate)} failed, on ${sampleWords(c.runs, COMMAND_RUNS, read.minSample)}` })),
    more: moreWords(commands.more, 'command'),
    empty: failed === 0,
    emptyText: runs > 0 ? 'No check command failed' : undefined,
    label: failed === 0 ? 'No check command failed' : `Check command failures. ${leadWords(failing.map((c) => ({ name: c.command, count: c.runs })), read.minSample, lead)}`,
    table: { columns: ['Command', 'Failed', 'Runs', 'Fail rate'], rows: commands.rows.map((c) => [c.command, c.failed, c.runs, percentWords(c.failRate)]) },
    basis: measuredWords(runs, COMMAND_RUNS, read.minSample),
    note: notRun > 0 ? `${plural(notRun, 'command')} not run` : undefined,
  };
}

/** One bar per task, linked to it, the most output tokens or the largest amount first, each on its runs. */
export function expensiveTasks(read: InsightQuality, measure: UsageMeasure = DEFAULT_MEASURE): ListedModel & Viewed {
  const { amount, tasks: byTokens, byAmount, measuredTasks, notMeasured, withoutTask } = read.expensiveTasks;
  const view = usageView(measure, amount, read.minSample);
  const inTokens = measure === 'tokens';
  const tasks = inTokens ? byTokens : byAmount;
  const top = tasks.rows[0];
  const withoutWords = withoutTask > 0 ? `${plural(withoutTask, 'run')} that ${withoutTask === 1 ? 'names' : 'name'} no task left out` : undefined;
  return {
    items: tasks.rows.map((t) => ({ key: t.id, label: t.title, value: view.valueOf(t)!, href: hrefFor('task', t.id), ...(inTokens ? { basis: joined(plural(t.runs, 'run'), notMeasuredNote(t.notMeasured)), tip: view.other(t) } : { basis: view.other(t) }) })),
    more: moreWords(tasks.more, 'task'),
    empty: top === undefined,
    label: top === undefined ? 'No task has a measured run' : inTokens ? `${top.title} used the most output tokens, ${shortCount(top.outputTokens)} over ${plural(top.runs, 'run')}.` : `${top.title} cost the most, ${view.format(view.valueOf(top)!)}, ${coverageWords(top.amount)}.`,
    table: { columns: ['Task', 'Output tokens', 'Runs', 'Runs not measured', ...AMOUNT_COLUMNS], rows: tasks.rows.map((t) => [t.title, t.outputTokens, t.runs, t.notMeasured, ...amountCells(t.amount)]) },
    basis: measuredWords(measuredTasks, MEASURED_TASKS, read.minSample),
    view,
    ...view.state,
    note: joined(inTokens ? notMeasuredNote(notMeasured) : undefined, withoutWords),
  };
}

export interface StoppedRunsModel extends CardModel {
  runs: { key: string; taskId: string | null; name: string; role: string; model: string; startedAt: string; duration: string; cause: string }[];
  more?: string;
  /** Every stopped run the card counts, on Runs & Gates. */
  allHref: string;
}

/** Where one run opens: its task, or itself on Runs & Gates when it has none. */
export const runHref = ({ key, taskId }: { key: string; taskId: string | null }) => (taskId === null ? pageHref('runs', { q: key }) : hrefFor('task', taskId));
export const TASK_LINK_NAME = 'Opens the task';
export const pullRequestRowLink = ({ id }: { id: string }) => ({ href: hrefFor('pull_request', id), name: 'Opens the pull request' });

/** The stopped runs, newest first, each measure it lacks said in words; without a scope the list of them all is every period's. */
export function stoppedRunList(read: InsightQuality, scope?: DrillScope): StoppedRunsModel {
  const { runs: listedRuns, stopped, ended, notMeasured } = read.stoppedRuns;
  const runs = listedRuns.rows.map((run) => ({
    key: run.runId,
    taskId: run.taskId,
    name: run.taskTitle ?? `${run.role} run`,
    role: run.role,
    model: runModelText({ model: run.model, requested_model: run.requestedModel, ran_another_model: run.ranAnotherModel }) ?? 'model not recorded',
    startedAt: run.startedAt,
    duration: run.durationMs === null ? 'duration not measured' : durationWords(run.durationMs),
    cause: run.stopCause === null ? 'cause not recorded' : causeWord(run.stopCause),
  }));
  return {
    runs,
    more: moreWords(listedRuns.more, 'stopped run'),
    allHref: scope ? runsLink(scope, stopped, { values: { outcome: 'stopped' } }).href : pageHref('runs', { outcome: 'stopped' }),
    empty: stopped === 0,
    emptyText: ended > 0 ? 'No run stopped' : undefined,
    label: stopped === 0 ? 'No run stopped' : `${exactCount(stopped)} of ${plural(ended, 'ended run')} stopped.`,
    table: { columns: ['Run', 'Role', 'Model', 'Started', 'Duration', 'Cause'], rows: runs.map((r) => [r.name, r.role, r.model, r.startedAt, r.duration, r.cause]), rowLinks: runs.map((r) => ({ href: runHref(r), name: r.taskId === null ? 'Opens the run in Runs & Gates' : TASK_LINK_NAME })) },
    basis: `${stopped > 0 ? `${plural(stopped, 'stopped run')} of ` : ''}${measuredWords(ended, ENDED_RUNS, read.minSample)}`,
    note: notMeasuredNote(notMeasured),
  };
}

export interface GateRefusalsModel extends CardModel {
  refusals: InsightQuality['gateRefusals']['refusals']['rows'];
  more?: string;
}

export const gateWord = (gate: string) => gate.replace(/[-_]/g, ' ');

/** The gate's refusals, newest first, each with its gate, reason, task and time. */
export function gateRefusals(read: InsightQuality): GateRefusalsModel {
  const { refusals, refused, decisions, notMeasured, withoutRepo } = read.gateRefusals;
  return {
    refusals: refusals.rows,
    more: refusals.more > 0 ? `${plural(refusals.more, 'older refusal')} left out: the list holds the newest ${exactCount(refusals.rows.length)}` : undefined,
    empty: refused === 0,
    emptyText: decisions > 0 ? 'The gate refused nothing' : undefined,
    label: refused === 0 ? 'The gate refused nothing' : `${plural(refused, 'refusal')}, newest first`,
    table: { columns: ['When', 'Gate', 'Reason', 'Task', 'Refused'], rows: refusals.rows.map((r) => [r.at, gateWord(r.gate), r.reason, r.task?.title ?? NO_TASK, r.by === null ? 'not recorded' : authorName(r.by)]) },
    basis: `${refused > 0 ? `${measuredWords(refused, REFUSALS, read.minSample)}, of ` : ''}${plural(decisions, 'gate decision')}`,
    note: joined(notMeasured > 0 ? `${plural(notMeasured, 'gate decision')} not answered` : undefined, withoutRepo > 0 ? `${plural(withoutRepo, 'refusal')} that ${withoutRepo === 1 ? 'names' : 'name'} no repo left out` : undefined),
  };
}

export interface LeadTimeModel extends ListedModel {
  /** Each stretch's median and what it rests on, in words. */
  medians: { title: string; value: string; basis: string; interval?: string }[];
}

/** Each pull request's time from its first task to its opening, longest first, linked to its page, and the medians of that stretch and of the one to the merge. */
export function leadTimes(read: InsightFlow): LeadTimeModel {
  const { pullRequests, count, lead, merge, notMeasured, mergeNotRecorded, notInPullRequest } = read.leadTime;
  const median = (title: string, { medianMs, measured, interval }: typeof lead) => ({ title, ...(interval === null ? {} : { interval: intervalWords(interval, durationWords) }), value: medianMs === null ? NOT_MEASURED : `${durationWords(medianMs)} median`, basis: `on ${measuredWords(measured, PULL_REQUESTS, read.minSample)}` });
  const mergeWords = (p: (typeof pullRequests.rows)[number]) => (p.mergeMs !== null ? `${durationWords(p.mergeMs)} to the merge` : p.merged ? 'merged, time not recorded' : 'not merged');
  const medians = [median('First task to pull request', lead), median('Pull request to merge', merge)];
  return {
    medians,
    items: pullRequests.rows.map((p) => ({ key: p.id, label: pullRequestName(p.name, p.url), value: p.leadMs!, href: hrefFor('pull_request', p.id), basis: mergeWords(p) })),
    more: moreWords(pullRequests.more, 'pull request'),
    empty: count === 0,
    label: count === 0 ? 'No pull request opened or merged' : `${medians.map((m) => `${m.title}: ${m.value}, ${m.basis}`).join('. ')}.`,
    table: { columns: ['Pull request', 'First task to pull request', 'Pull request to merge'], rows: pullRequests.rows.map((p) => [pullRequestName(p.name, p.url), durationWords(p.leadMs!), mergeWords(p)]), rowLinks: pullRequests.rows.map(pullRequestRowLink) },
    basis: measuredWords(count, PULL_REQUESTS, read.minSample),
    note: joined(
      notMeasured > 0 ? `${plural(notMeasured, 'pull request')} with no recorded start or opening not measured` : undefined,
      mergeNotRecorded > 0 ? `${plural(mergeNotRecorded, 'merge time')} not measured: the record holds the merge but not when it was` : undefined,
      notInPullRequest > 0 ? `${plural(notInPullRequest, 'task')} started in this period not in a pull request yet, left out` : undefined,
    ),
  };
}

export interface WaitingModel extends CardModel {
  groups: { key: string; title: string; count: number; more?: string; items: { key: string; name: string; /** Undefined for work whose tasks serve no issue. */ href?: string; since: string; waited: string; review?: string }[] }[];
}

/** A pull request as the page names it, by its title and its number: "Add charts #12"; by its address until its title is read. */
export const pullRequestName = (name: string, url: string) => (name === url ? url : `${name} #${url.slice(url.lastIndexOf('/') + 1)}`);

/** Work by the first issue its tasks serve and how many more. */
const workName = ({ issues: [first, ...others] }: WaitingWork) =>
  first === undefined ? { name: 'No task or issue recorded' } : { name: `${first.title}${others.length > 0 ? ` and ${plural(others.length, 'more issue')}` : ''}`, href: hrefFor('issue', first.id) };

/** What waits on the user now by kind, oldest first, each kind with how many wait. */
export function waitingOnHuman(read: InsightFlow): WaitingModel {
  const { pullRequests, tasks, work, issues, notMeasured } = read.waiting;
  const itemOf = (item: WaitingItem): WaitingModel['groups'][number]['items'][number] => ({ key: `${item.kind}:${item.id}`, name: item.name, ...(item.kind === 'work' ? {} : { href: hrefFor(item.kind, item.id) }), since: item.since, waited: `${item.atLeast ? 'at least ' : ''}${durationWords(item.waitedMs)}` });
  const group = (key: string, title: string, noun: string, many: string, { rows, more, count }: WaitingGroup) => ({
    key,
    title,
    count,
    more: more > 0 ? `${plural(more, `more ${noun}`, `more ${many}`)} left out: the list holds the ${exactCount(rows.length)} that have waited longest` : undefined,
    items: rows.map(itemOf),
  });
  const groups = [
    {
      ...group('pull-requests', 'Open pull requests', 'pull request', 'pull requests', pullRequests),
      items: pullRequests.rows.map((pull) => ({ ...itemOf(pull), name: pullRequestName(pull.name, pull.url), review: pull.reviewed ? 'review passed' : 'no passed review yet' })),
    },
    group('tasks', 'Tasks in review', 'task', 'tasks', tasks),
    {
      ...group('work', 'Work that passed review, not in a pull request yet', 'piece of work', 'pieces of work', work),
      items: work.rows.map((held) => ({ ...itemOf(held), ...workName(held) })),
    },
    group('issues', 'Issues marked for triage', 'issue', 'issues', issues),
  ].filter((g) => g.count > 0);
  const total = sum(groups.map((g) => g.count));
  return {
    groups,
    empty: total === 0,
    emptyText: 'Nothing waits on you now',
    label: total === 0 ? 'Nothing waits on you now' : `Waiting now: ${groups.map((g) => `${g.title.toLowerCase()}, ${exactCount(g.count)}`).join('; ')}.`,
    table: { columns: ['Waiting for', 'Name', 'Since', 'Waited', 'Review'], rows: groups.flatMap((g) => g.items.map((item) => [g.title, item.name, item.since, item.waited, item.review ?? ''])) },
    basis: measuredWords(total, WAITING_ITEMS, read.minSample),
    note: notMeasured > 0 ? `${plural(notMeasured, 'more item')} not measured: no commit or mark time to tell by` : undefined,
  };
}

export interface BacklogModel extends ColumnModel {
  /** The issues open at the end of each bucket, a chart of its own as they far outnumber those opened or closed in one. */
  open: { label: string; title: string; series: Series[]; categories: ColumnCategory[] };
}

type MilestoneCounts = InsightFlow['backlog']['milestones'][number];
const NO_MILESTONE_KEY = 'none';
const milestoneKey = ({ id }: MilestoneCounts) => id ?? NO_MILESTONE_KEY;

/** Each milestone with its name, which says its repo where two share a title. */
function namedMilestones(milestones: readonly MilestoneCounts[]): Array<MilestoneCounts & { name: string }> {
  const several = new Set(milestones.map((m) => m.title).filter((title, i, all) => all.indexOf(title) !== i));
  return milestones.map((m) => ({ ...m, name: m.title === null ? 'No milestone' : several.has(m.title) ? `${m.title} (${m.repo ?? 'project folder'})` : m.title }));
}

/** The milestones the backlog's issues can be narrowed to, those of no milestone last. Their hint is empty, as the read does not tell their state. */
export const backlogMilestones = (read: InsightFlow): Choice[] => namedMilestones(read.backlog.milestones).map((m) => ({ value: milestoneKey(m), name: m.name, hint: '' }));

/** Issues opened beside issues closed in each bucket, and the open ones at its end: of the milestone `chosen` names, else of all. */
export function backlogTrend(read: InsightFlow, period: InsightPeriod, chosen: string | null = null): BacklogModel {
  const milestone = namedMilestones(read.backlog.milestones).find((m) => milestoneKey(m) === chosen);
  const { issues, notMeasured } = milestone ?? read.backlog;
  const buckets = milestone === undefined ? read.backlog.buckets : read.backlog.buckets.map((b, i) => ({ ...b, opened: milestone.opened[i]!, closed: milestone.closed[i]!, open: milestone.open[i]! }));
  const named = milestone === undefined ? '' : `${milestone.name}: `;
  const held = buckets.filter((b) => b.open !== null);
  const opened = sum(held.map((b) => b.opened!));
  const closed = sum(held.map((b) => b.closed!));
  const openNow = held.at(-1)?.open ?? 0;
  const series: Series[] = [{ key: 'opened', label: 'opened', slot: 0 }, { key: 'closed', label: 'closed', slot: 1 }];
  const columns = (values: (b: (typeof buckets)[number]) => Record<string, number>) => buckets.map((b) => ({ ...bucketColumn(b), ...(b.open === null ? { values: {}, notMeasured: true } : { values: values(b) }) }));
  const unit = read.granularity;
  const before = buckets.length - held.length;
  return {
    series,
    categories: columns((b) => ({ opened: b.opened!, closed: b.closed! })),
    legend: [{ series: series[0]!, value: exactCount(opened) }, { series: series[1]!, value: exactCount(closed) }],
    open: {
      title: `Open at the end of each ${unit}`,
      label: `${named}${plural(openNow, 'issue')} open at the end of the period.`,
      series: [{ key: 'open', label: 'open', slot: 0 }],
      categories: columns((b) => ({ open: b.open! })),
    },
    empty: opened + closed + openNow === 0,
    subtitle: `Issues opened and closed ${perWords(unit)}, ${milestone === undefined ? 'by when the record marked them closed' : 'by the milestone they hold today'}`,
    label: `${named}${plural(opened, 'issue')} opened and ${exactCount(closed)} closed ${periodPhrase(period)}.`,
    table: { columns: [GRANULARITY_NAME[unit], 'Opened', 'Closed', 'Open at the end'], rows: buckets.map((b) => [bucketCell(b), b.opened ?? NOT_MEASURED, b.closed ?? NOT_MEASURED, b.open ?? NOT_MEASURED]) },
    basis: measuredWords(issues, ISSUES_CHANGED, read.minSample),
    note: joined(before > 0 ? `${plural(before, unit)} before the record held issues not measured` : undefined, notMeasured > 0 ? `${plural(notMeasured, 'issue')} recorded as closed already not measured` : undefined),
  };
}

export type BacklogSplit = 'changes' | 'milestone';
export const BACKLOG_SPLITS: readonly { value: BacklogSplit; label: string }[] = [
  { value: 'changes', label: 'Opened and closed' },
  { value: 'milestone', label: 'By milestone' },
];

export interface MilestoneBacklogModel extends CardModel {
  panels: ColumnPanel[];
}

/** The open issues at the end of each bucket, a panel for each milestone under its own title, in the read's fixed order. */
export function backlogByMilestone(read: InsightFlow, period: InsightPeriod): MilestoneBacklogModel {
  const { buckets, milestones } = read.backlog;
  const whole = backlogTrend(read, period);
  const drawn = namedMilestones(milestones).filter((m) => m.open.some((count) => count !== null && count > 0)).map((milestone) => ({ ...milestone, openNow: milestone.open.filter((count) => count !== null).at(-1) ?? 0 }));
  const seriesOf = (milestone: (typeof drawn)[number]): Series => ({ key: milestoneKey(milestone), label: milestone.name, slot: milestone.slot });
  return {
    panels: drawn.map((milestone) => ({
      key: milestoneKey(milestone),
      title: `${milestone.name}: ${exactCount(milestone.openNow)} open`,
      label: `${milestone.name}: ${plural(milestone.openNow, 'issue')} open at the end of the period.`,
      series: [seriesOf(milestone)],
      categories: buckets.map((bucket, i) => {
        const open = milestone.open[i]!;
        return { ...bucketColumn(bucket), ...(open === null ? { values: {}, notMeasured: true } : { values: { [milestoneKey(milestone)]: open } }) };
      }),
    })),
    legend: drawn.map((milestone) => ({ series: seriesOf(milestone), value: exactCount(milestone.openNow) })),
    empty: drawn.length === 0,
    emptyText: whole.empty ? undefined : 'No issue was open in this period',
    subtitle: `Issues open at the end of each ${read.granularity}, by the milestone they hold today`,
    label: `Open issues of ${plural(drawn.length, 'milestone group')} ${periodPhrase(period)}.`,
    table: { columns: [GRANULARITY_NAME[read.granularity], ...drawn.map((m) => m.name)], rows: buckets.map((bucket, i) => [bucketCell(bucket), ...drawn.map((m) => m.open[i] ?? NOT_MEASURED)]) },
    basis: whole.basis,
    note: whole.note,
  };
}

/** The output tokens, or the amount, of each closed issue's runs as a histogram, the median marked. */
export function issueTokens(read: InsightFlow, measure: UsageMeasure = DEFAULT_MEASURE): HistogramModel & Viewed {
  const { issueTokens: tokens } = read;
  const { amount } = tokens;
  const view = usageView(measure, amount.tally, read.minSample);
  const inTokens = measure === 'tokens';
  const { count, p50, notMeasured } = inTokens ? tokens : amount;
  const { withoutRuns } = tokens;
  const missingRuns = inTokens ? tokens.runsNotMeasured : amount.runsNotPriced;
  const leftOut = notMeasured + withoutRuns;
  const none = 'No closed issue has a measured run';
  const has = inTokens ? 'measured' : 'priced';
  const edge = (value: number) => (inTokens ? Math.round(value) : view.exact(value));
  const issuesWords = sampleWords(count, inTokens ? MEASURED_ISSUES : PRICED_ISSUES, read.minSample);
  return {
    buckets: inTokens
      ? tokens.buckets.map((b) => ({ ...b, tip: markedAmountTip(b.amount) }))
      : amount.buckets.map((b) => ({ ...b, tip: view.other(b) })),
    markers: p50 === null ? [] : [{ label: 'median', value: p50 }],
    empty: count === 0,
    emptyText: leftOut > 0 ? `Not measured: ${none.charAt(0).toLowerCase()}${none.slice(1)}` : undefined,
    label: p50 === null ? none : `${view.format(p50)}${inTokens ? ' output tokens' : ''} per closed issue at the median, over ${issuesWords}.`,
    table: {
      columns: ['From', 'To', 'Issues', ...(inTokens ? [] : ['Output tokens']), ...AMOUNT_COLUMNS],
      rows: inTokens ? tokens.buckets.map((b) => [edge(b.from), edge(b.to), b.count, ...amountCells(b.amount)]) : amount.buckets.map((b) => [edge(b.from), edge(b.to), b.count, b.outputTokens, ...amountCells(b.amount)]),
    },
    view,
    ...view.state,
    basis: measuredWords(count, inTokens ? MEASURED_ISSUES : PRICED_ISSUES, read.minSample),
    note: joined(
      notMeasured > 0 ? `${plural(notMeasured, 'closed issue')} left out: none of ${notMeasured === 1 ? 'its' : 'their'} runs is ${has}` : undefined,
      withoutRuns > 0 ? `${plural(withoutRuns, 'closed issue')} with no run left out` : undefined,
      missingRuns > 0 ? `${plural(missingRuns, 'run')} of the issues counted not ${has}` : undefined,
    ),
  };
}

const KIND_WORD = { pull_request: 'pull request', task: 'task' } as const;
const reviewedName = ({ name, url }: ReviewedThing) => (url === null ? name : pullRequestName(name, url));

export function reviewAttempts(read: InsightQuality): BarListModel {
  const items = read.attempts.map((a) => ({ key: `${a.kind}:${a.id}`, label: a.passed ? reviewedName(a) : `${reviewedName(a)} (no pass yet)`, value: a.attempts, href: hrefFor(a.kind, a.id) }));
  const first = read.attempts.filter((a) => a.passed && a.attempts === 1).length;
  return {
    items,
    empty: items.length === 0,
    label: items.length === 0 ? 'No reviews' : `${exactCount(first)} of ${plural(items.length, 'reviewed pull request or task', 'reviewed pull requests and tasks')} passed on the first review.`,
    table: { columns: ['Kind', 'Name', 'Reviews until first pass', 'Passed'], rows: read.attempts.map((a) => [KIND_WORD[a.kind], reviewedName(a), a.attempts, a.passed ? 'yes' : 'no']), rowLinks: read.attempts.map((a) => (a.kind === 'task' ? { href: hrefFor('task', a.id), name: TASK_LINK_NAME } : pullRequestRowLink(a))) },
    basis: sampleWords(items.length, REVIEWED_THINGS, read.minSample),
    note: unboundReviewsNote(read.notInPullRequest),
  };
}

export function outcomesOverTime(read: InsightOutcomes, period: InsightPeriod, drill?: Drill): ColumnModel {
  const linkOf = (outcome: 'finished' | 'stopped', bucket: InsightOutcomes['buckets'][number]) => (drill && bucket[outcome] > 0 ? runsLink({ ...drill, period }, bucket[outcome], { values: { outcome }, bucket }) : undefined);
  const endedLink = (bucket: InsightOutcomes['buckets'][number]) => (drill && bucket.finished + bucket.stopped > 0 ? runsLink({ ...drill, period }, bucket.finished + bucket.stopped, { values: { outcome: ['finished', 'stopped'] }, bucket }) : undefined);
  const finished = sum(read.buckets.map((b) => b.finished));
  const stopped = sum(read.buckets.map((b) => b.stopped));
  const series = [statusSeries('finished', 0), statusSeries('stopped', 1)];
  return {
    series,
    categories: read.buckets.map((b) => ({ ...bucketColumn(b), values: { finished: b.finished, stopped: b.stopped }, ...linksOf({ finished: linkOf('finished', b), stopped: linkOf('stopped', b) }) })),
    legend: [
      { series: series[0]!, value: exactCount(finished) },
      { series: series[1]!, value: exactCount(stopped) },
    ],
    empty: finished + stopped === 0,
    label: finished + stopped === 0 ? `No run ended ${periodPhrase(period)}` : `${plural(finished + stopped, 'run')} ended ${periodPhrase(period)}: ${exactCount(finished)} finished and ${exactCount(stopped)} stopped.`,
    subtitle: `Agent runs that ended, finished or stopped, ${perWords(read.granularity)} they started`,
    table: { columns: [GRANULARITY_NAME[read.granularity], 'Finished', 'Stopped'], rows: read.buckets.map((b) => [bucketCell(b), b.finished, b.stopped]), rowLinks: read.buckets.map(endedLink) },
    basis: sampleWords(finished + stopped, ENDED_RUNS, read.minSample),
    note: notMeasuredNote(read.notMeasured),
  };
}

/** Stop causes the status map names, which take their status's tone, icon and word. */
const STATUS_CAUSES: ReadonlySet<StopCause> = new Set(['failed']);

export const causeWord = (cause: string) => cause.replace(/_/g, ' ');

const causeSeries = (cause: StopCause, slot: number): Series => (STATUS_CAUSES.has(cause) ? statusSeries(cause, slot) : { key: cause, label: causeWord(cause), slot });

export function stopCauses(read: InsightOutcomes, scope?: DrillScope): StackedModel {
  const linkOf = ({ cause, value }: { cause: StopCause; value: number }) => (scope && value > 0 ? runsLink(scope, value, { values: { outcome: 'stopped', stop_cause: cause } }) : undefined);
  const totals = read.causes.map(({ cause, slot }) => ({ cause, slot, value: sum(read.buckets.map((b) => b.stopCauses[cause] ?? 0)) }));
  const named = totals.filter((t) => t.value > 0);
  const total = sum(named.map((t) => t.value));
  const top = [...named].sort((a, b) => b.value - a.value)[0];
  return {
    segments: named.map((t) => ({ series: causeSeries(t.cause, t.slot), value: t.value, ...(scope && { link: linkOf(t) }) })),
    empty: total === 0,
    label: top === undefined ? 'No stopped run names its cause' : `${plural(total, 'stopped run')} named a cause; the most common was ${causeWord(top.cause)}, ${exactCount(top.value)}.`,
    table: { columns: ['Cause', 'Runs'], rows: totals.map((t) => [causeWord(t.cause), t.value]), rowLinks: totals.map(linkOf) },
    basis: sampleWords(total, STOPPED_RUNS, read.minSample),
    note: notMeasuredNote(read.stopCauseNotMeasured, 'stopped run'),
  };
}

/** How many commands are shown when none ran often enough to be ranked. */
const SLOWEST_WITH_FEW_RUNS = 5;

/** One bar per check command, slowest first: its median time, with its p90 marked where it rests on enough runs for one. Only a command with enough runs is ranked; with none, the slowest few stand marked as too few. */
export function slowestChecks(read: InsightChecks): ListedModel {
  const enough = read.commands.filter((c) => c.runs >= read.minSample);
  const shown = enough.length > 0 ? enough : read.commands.slice(0, SLOWEST_WITH_FEW_RUNS);
  const leftOut = read.commands.length - shown.length;
  const items = shown.map((c) => ({
    key: c.command,
    label: c.command,
    value: c.p50Ms,
    ...(c.p90Ms === null ? {} : { marker: { label: 'p90', value: c.p90Ms } }),
    basis: `on ${percentileBasis(sampleWords(c.runs, RUNS, read.minSample), RUNS.few, { name: '90th', value: c.p90Ms, count: c.runs, minSample: read.minSample })}`,
  }));
  const lead = (name: string) => {
    const slowest = shown.find((c) => c.command === name)!;
    return `${name} is the slowest check command, ${durationWords(slowest.p50Ms)} at the median${slowest.p90Ms === null ? '' : ` and ${durationWords(slowest.p90Ms)} at the 90th percentile`} over ${plural(slowest.runs, 'run')}.`;
  };
  return {
    items,
    more: leftOut === 0 ? undefined : `${enough.length > 0 ? `${plural(leftOut, 'command')} with fewer than ${plural(read.minSample, 'run')} left out` : `No command has ${plural(read.minSample, 'run')}; these are the ${shown.length} slowest of ${exactCount(read.commands.length)}`}. The table has every command.`,
    empty: items.length === 0,
    label: items.length === 0 ? 'No timed check command' : `Check command times. ${leadWords(shown.map((c) => ({ name: c.command, count: c.runs })), read.minSample, lead)}`,
    table: { columns: ['Command', 'Runs', 'Median', 'p90'], rows: read.commands.map((c) => [c.command, c.runs, durationWords(c.p50Ms), highCell(c.p90Ms, durationWords)]) },
    basis: sampleWords(sum(shown.map((c) => c.runs)), TIMED_COMMAND_RUNS, read.minSample),
    note: notMeasuredNote(read.notMeasured, 'command run'),
  };
}

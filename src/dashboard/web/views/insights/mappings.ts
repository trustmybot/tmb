// Each Insights read's answer as the props its charts draw, with the rows of each card's table and
// CSV, the finding in words, and the not-measured count. The reads compute every statistic; these
// only pick, order, sum for a total and name.
import type { BasisWords, ExpensiveTask, Granularity, InsightChecks, InsightFlow, InsightOutcomes, InsightQuality, InsightThroughput, InsightTokens, Interval, StopCause, TimeBucket, TokenCounts, WaitingGroup, WaitingItem, WaitingWork } from '../../api/index.ts';
import { hrefFor, pageHref, runModelText, statusLook } from '../../shared/index.ts';
import { type BarListItem, type ChartLink, type ChartTable, type Choice, type ColumnCategory, type ColumnPanel, groupSeriesIntoOther, type LegendEntry, type Series, type StackedSegment, type StatusSeries } from '../../ui/index.ts';
import { bucketAxis, bucketCell, bucketName, bucketPhrase, durationWords, exactCount, GRANULARITY_NAME, intervalWords, measuredUnitWords, measuredWords, percentileBasis, percentWords, plural, sampleWords, shortCount, TOO_FEW, type UnitCounts, unitWords, NOT_MEASURED, RUNS, CHECKED_TASKS, PULL_REQUESTS } from './format.ts';
import { closedTasksLink, type DrillScope, runsLink } from './drill.ts';
import type { TooFew } from './few.ts';
import { sessionsLeftOutWords } from './filters.ts';
import { AMOUNT_COLUMNS, amountCells, coverageWords, grouped, stackedTip, usageView, type Viewed } from './measure.ts';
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

/** A rate as a RateTile draws it. */
export interface TileRate {
  numerator: number;
  denominator: number;
  few?: string;
  interval?: string;
}

export const noDataText = (period: InsightPeriod) => `No data ${periodPhrase(period)}`;

/** The reviews a card's figures by pull request leave out; undefined when there is none. */
export const unboundReviewsNote = (count: number) => (count > 0 ? `${plural(count, 'review')} of work not in a pull request yet, left out` : undefined);

export const notMeasuredNote = (count: number, noun = 'run', many = `${noun}s`) => (count > 0 ? `${plural(count, noun, many)} not measured` : undefined);

/** "<n> runs and <m> main sessions not measured"; undefined when every one was measured. */
export const unitsNotMeasuredNote = (counts: UnitCounts) => (counts.runs + counts.sessions > 0 ? `${unitWords(counts)} not measured` : undefined);

export const notMeasuredUnits = (counts: Pick<TokenCounts, 'notMeasured' | 'sessionsNotMeasured'>): UnitCounts => ({ runs: counts.notMeasured, sessions: counts.sessionsNotMeasured });

const ENDED_RUNS: BasisWords = { one: 'ended run', many: 'ended runs', few: TOO_FEW };
const STOPPED_RUNS: BasisWords = { one: 'stopped run with a cause', many: 'stopped runs with a cause', few: TOO_FEW };
const TIMED_COMMAND_RUNS: BasisWords = { one: 'timed command run', many: 'timed command runs', few: TOO_FEW };
export const CLOSED_TASKS: BasisWords = { one: 'closed task', many: 'closed tasks', few: TOO_FEW };
const COMMAND_RUNS: BasisWords = { one: 'command run', many: 'command runs', few: TOO_FEW };
const MEASURED_TASKS: BasisWords = { one: 'task with measured runs', many: 'tasks with measured runs', few: TOO_FEW };
const WAITING_ITEMS: BasisWords = { one: 'item waiting now', many: 'items waiting now', few: TOO_FEW };
const ISSUES_CHANGED: BasisWords = { one: 'issue opened or closed', many: 'issues opened or closed', few: TOO_FEW };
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

type TokenMeasure = 'output' | 'input' | 'cacheRead' | 'cacheWrite';

/** Each kind of token; output leads, as cache reads would swamp any sum. */
const TOKEN_MEASURES: readonly { measure: TokenMeasure; title: string }[] = [
  { measure: 'output', title: 'Output tokens' },
  { measure: 'input', title: 'Input tokens' },
  { measure: 'cacheRead', title: 'Cache read tokens' },
  { measure: 'cacheWrite', title: 'Cache write tokens' },
];

export interface TokensModel extends ColumnModel {
  /** The other kinds' totals, shown beside the output tokens. */
  others: { title: string; value: string }[];
}

export const perWords = (granularity: Granularity) => `per ${granularity}`;

/** A bucket's tokens as the chart stacks them: the runs' per model, then the main sessions' per role and model. */
const tokenEntries = (bucket: InsightTokens['buckets'][number]) => [
  ...bucket.models.map((m) => ({ ...m, sessions: 0, source: 'Runs', key: `run:${m.model}`, label: `Runs · ${m.model}` })),
  ...bucket.mainModels.map((m) => ({ ...m, runs: 0, source: `Main session · ${m.role}`, key: `main:${m.role}:${m.model}`, label: `Main session · ${m.role} · ${m.model}` })),
];

type TokenEntry = ReturnType<typeof tokenEntries>[number];

/** The output tokens over time, stacked by source and model: the series with the most, then the rest as one. The table names every one, with its other kinds of token and its amount. */
export function tokensChart(read: InsightTokens, period: InsightPeriod): TokensModel {
  const buckets = read.buckets.map((bucket) => ({ ...bucket, entries: tokenEntries(bucket) }));
  const entries = buckets.flatMap((b) => b.entries);
  const totalOf = (measure: TokenMeasure, key?: string) => sum(entries.filter((e) => key === undefined || e.key === key).map((e) => e[measure]));
  const named = new Map(entries.map((e) => [e.key, { label: e.label, slot: e.slot }]));
  const rank = new Map([...named.keys()].map((key) => [key, totalOf('output', key)]));
  const ranked = [...named.keys()].sort((a, b) => rank.get(b)! - rank.get(a)! || a.localeCompare(b));
  const { series, drawnKey } = groupSeriesIntoOther(ranked.map((key) => ({ key, ...named.get(key)! })));
  const drawn = (of: readonly TokenEntry[]) => {
    const values: Record<string, number> = {};
    for (const e of of) values[drawnKey(e.key)] = (values[drawnKey(e.key)] ?? 0) + e.output;
    return values;
  };
  const totals = drawn(entries);
  const categories = buckets.map((b) => ({
    ...bucketColumn(b),
    values: drawn(b.entries),
    tips: Object.fromEntries([...grouped(b.entries, (e) => drawnKey(e.key))].map(([key, held]) => [key, stackedTip(held.map(({ amount }) => amount), b.amount)])),
    ...columnRests(b, read.minSample),
  }));
  const total = totalOf('output');
  const peak = peakOf(buckets, (b) => sum(b.entries.map((e) => e.output)));
  const top = ranked[0];
  const headers = [...TOKEN_MEASURES.map((t) => t.title), 'Total tokens'];
  return {
    series,
    categories,
    legend: series.map((s) => ({ series: s, value: shortCount(totals[s.key] ?? 0) })),
    others: TOKEN_MEASURES.filter((t) => t.measure !== 'output').map(({ measure, title }) => ({ title, value: shortCount(totalOf(measure)) })),
    empty: total === 0,
    emptyText: read.runs + read.sessions > 0 ? `0 output tokens ${periodPhrase(period)}` : undefined,
    subtitle: `Output tokens ${perWords(read.granularity)}, stacked by source and model`,
    label:
      peak === null || top === undefined
        ? `No output tokens ${periodPhrase(period)}`
        : `${shortCount(total)} output tokens ${periodPhrase(period)}, most ${bucketPhrase(peak.bucket, read.granularity)} with ${shortCount(peak.value)}; ${named.get(top)!.label} used ${percentWords(rank.get(top)! / total)} of them.`,
    table: {
      columns: [GRANULARITY_NAME[read.granularity], 'Source', 'Model ID', 'Runs', 'Main sessions', ...headers, ...AMOUNT_COLUMNS],
      rows: buckets.flatMap((b) => [
        ...b.entries.map((e) => [bucketCell(b), e.source, e.model, e.runs, e.sessions, ...TOKEN_MEASURES.map((t) => e[t.measure]), sum(TOKEN_MEASURES.map((t) => e[t.measure])), ...amountCells(e.amount)]),
        ...(b.notMeasured + b.sessionsNotMeasured > 0 ? [[bucketCell(b), NOT_MEASURED, NOT_MEASURED, b.notMeasured, b.sessionsNotMeasured, ...headers.map(() => NOT_MEASURED), ...AMOUNT_COLUMNS.map(() => NOT_MEASURED)]] : []),
      ]),
    },
    basis: measuredUnitWords(read, read.minSample),
    note: unitsNotMeasuredNote(notMeasuredUnits(read)),
    leftOut: sessionsLeftOutWords(read.sessionsLeftOut),
  };
}

/** What a column of tokens rests on, or that its bucket holds only rows not measured. */
function columnRests(bucket: TokenCounts, minSample: number): { notMeasured?: true; basis?: string } {
  if (bucket.runs + bucket.sessions > 0) return { basis: `column on ${measuredUnitWords(bucket, minSample)}` };
  return bucket.notMeasured + bucket.sessionsNotMeasured > 0 ? { notMeasured: true } : {};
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

/** A table's cell for a high percentile, in words when it rests on too few rows for one. */
const highCell = (value: number | null, format: (value: number) => string) => (value === null ? TOO_FEW : format(value));

export const tileInterval = (interval: Interval | null) => (interval === null ? {} : { interval: intervalWords(interval) });
/** A table's cell for a rate's interval. */
export const intervalCell = (interval: Interval | null) => (interval === null ? 'not measured' : `${percentWords(interval.low)} to ${percentWords(interval.high)}`);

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
  const { tasks, passed, failedWork, failedSetup, notMeasured, interval } = read.firstChecks;
  const segments = [
    { series: FIRST_CHECK_SERIES.passed, value: passed },
    { series: FIRST_CHECK_SERIES.failedWork, value: failedWork },
    { series: FIRST_CHECK_SERIES.failedSetup, value: failedSetup },
  ];
  return {
    rate: { numerator: passed, denominator: tasks, ...(tasks > 0 && tasks < read.minSample ? { few: TOO_FEW } : {}), ...tileInterval(interval) },
    segments,
    empty: tasks === 0,
    label: tasks === 0 ? 'No task has a first check run' : `${exactCount(passed)} of ${plural(tasks, 'task')} passed the first check run; ${exactCount(failedWork)} failed on the work and ${exactCount(failedSetup)} on setup.`,
    table: { columns: ['First check run', 'Tasks'], rows: segments.map((s) => [s.series.word, s.value]) },
    basis: measuredWords(tasks, CHECKED_TASKS, read.minSample),
    note: notMeasuredNote(notMeasured, 'task'),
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

/** One bar per task, linked to it, the largest amount first on its output tokens; with nothing priced, the most output tokens first on its runs. */
export function expensiveTasks(read: InsightQuality): ListedModel & Viewed & { remarks: string[] } {
  const { amount, tasks: byTokens, byAmount, measuredTasks, notPriced, notMeasured, withoutTask } = read.expensiveTasks;
  const inTokens = byAmount.rows.length === 0;
  const view = usageView(inTokens ? 'tokens' : 'amount', amount, read.minSample);
  const tasks = inTokens ? byTokens : byAmount;
  const top = tasks.rows[0];
  const withoutWords = withoutTask > 0 ? `${plural(withoutTask, 'run')} that ${withoutTask === 1 ? 'names' : 'name'} no task left out` : undefined;
  const second = (t: ExpensiveTask) =>
    inTokens
      ? { basis: joined(plural(t.runs, 'run'), notMeasuredNote(t.notMeasured)), tip: view.other(t) }
      : { basis: joined(t.runs === t.notMeasured ? 'tokens not measured' : `${shortCount(t.outputTokens)} output tokens`, t.amount.priced < t.runs || t.amount.partial ? coverageWords(t.amount) : undefined), tip: view.other({ ...t, outputTokens: t.runs === t.notMeasured ? null : t.outputTokens }) };
  const priceRemark = inTokens ? 'No task has a price, so the tasks rank by output tokens.' : notPriced > 0 ? `${plural(notPriced, 'task')} with no price ${notPriced === 1 ? 'is' : 'are'} not ranked.` : undefined;
  return {
    items: tasks.rows.map((t) => ({ key: t.id, label: t.title, value: view.valueOf(t)!, href: hrefFor('task', t.id), ...second(t) })),
    more: moreWords(tasks.more, 'task'),
    remarks: priceRemark === undefined ? [] : [priceRemark],
    empty: top === undefined,
    subtitle: inTokens ? "Output tokens of each task's agent runs" : "Amount of each task's priced agent runs",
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

/** Stop causes the status map names, which take their status's tone, icon and word. */
const STATUS_CAUSES: ReadonlySet<StopCause> = new Set(['failed']);

export const causeWord = (cause: string) => cause.replace(/_/g, ' ');

const causeSeries = (cause: StopCause, slot: number): Series => (STATUS_CAUSES.has(cause) ? statusSeries(cause, slot) : { key: cause, label: causeWord(cause), slot });

export function stopCauses(read: InsightOutcomes, scope?: DrillScope): StackedModel {
  const linkOf = ({ cause, value }: { cause: StopCause; value: number }) => (scope && value > 0 ? runsLink(scope, value, { values: { outcome: 'stopped', stop_cause: cause } }) : undefined);
  const totals = read.causes.map(({ runs, ...cause }) => ({ ...cause, value: runs }));
  const named = totals.filter((t) => t.value > 0);
  const total = sum(named.map((t) => t.value));
  const top = [...named].sort((a, b) => b.value - a.value)[0];
  return {
    segments: named.map((t) => ({ series: causeSeries(t.cause, t.slot), value: t.value, ...(scope && { link: linkOf(t) }) })),
    empty: total === 0,
    label: top === undefined ? 'No stopped run names its cause' : `${plural(total, 'stopped run')} named a cause; the most common was ${causeWord(top.cause)}, ${exactCount(top.value)}.`,
    table: { columns: ['Cause', 'Runs'], rows: totals.map((t) => [causeWord(t.cause), t.value]), rowLinks: totals.map(linkOf) },
    basis: sampleWords(total, STOPPED_RUNS, read.minSample),
    note: notMeasuredNote(read.notMeasured, 'stopped run'),
  };
}

/** The most commands the card draws. */
const SLOWEST_LISTED = 5;

/** One bar per check command, slowest first: its median time, with its p90 marked where it rests on enough runs for one. Only a command with enough runs is ranked; with none, the slowest stand marked as too few. */
export function slowestChecks(read: InsightChecks): ListedModel {
  const enough = read.commands.filter((c) => c.runs >= read.minSample);
  const shown = (enough.length > 0 ? enough : read.commands).slice(0, SLOWEST_LISTED);
  const withFewRuns = read.commands.length - enough.length;
  const rest =
    enough.length > 0
      ? joined(moreWords(enough.length - shown.length, 'command'), withFewRuns > 0 ? `${plural(withFewRuns, 'command')} with fewer than ${plural(read.minSample, 'run')} left out` : undefined)
      : read.commands.length > shown.length
        ? `No command has ${plural(read.minSample, 'run')}; these are the ${shown.length} slowest of ${exactCount(read.commands.length)}`
        : undefined;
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
    more: rest && `${rest}. The table has every command.`,
    empty: items.length === 0,
    label: items.length === 0 ? 'No timed check command' : `Check command times. ${leadWords(shown.map((c) => ({ name: c.command, count: c.runs })), read.minSample, lead)}`,
    table: { columns: ['Command', 'Runs', 'Median', 'p90'], rows: read.commands.map((c) => [c.command, c.runs, durationWords(c.p50Ms), highCell(c.p90Ms, durationWords)]) },
    basis: sampleWords(sum(shown.map((c) => c.runs)), TIMED_COMMAND_RUNS, read.minSample),
    note: notMeasuredNote(read.notMeasured, 'command run'),
  };
}

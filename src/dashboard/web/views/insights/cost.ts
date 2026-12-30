// The cost read, and the tokens read for its chart over time, as the props the Cost section's cards draw:
// money whichever measure the page draws its usage in, each saying which runs it covers. A run with
// no price is counted there and never estimated.
import type { InsightCost, InsightTokens, TaskCostGroup, TaskCostGrouping, UsageAmount } from '../../api/index.ts';
import { hrefFor, moneyFormat } from '../../shared/index.ts';
import type { BarListItem, BoxPlotRow, ColumnPanel, ScatterPoint } from '../../ui/index.ts';
import { foldFew, tooFewOf } from './few.ts';
import { sessionsLeftOutWords } from './filters.ts';
import { bucketCell, bucketPhrase, exactCount, GRANULARITY_NAME, measuredWords, percentWords, plural, shortCount, TOO_FEW, withoutFullStop, TASKS, NOT_PRICED, PULL_REQUESTS } from './format.ts';
import { type BarListModel, bucketColumn, type CardModel, joined, perWords, pullRequestRowLink } from './mappings.ts';
import { AMOUNT_COLUMNS, amountCells, amountState, amountTip, coverageWords, markedAmountTip, medianTokensTip, NO_AMOUNT, restsOn, sourcedCoverage } from './measure.ts';
import { FIGURE_NAMES, FIGURES, figureCell, modelName } from './models.ts';
import { type InsightPeriod, periodPhrase } from './period.ts';
import { labelName, typeName } from './workMix.ts';


interface CostCard extends CardModel {
  format: (value: number) => string;
  remarks: string[];
}

/** How a card's amounts are written, what they cover, and what it says when nothing has a price. */
const costState = (amount: UsageAmount, minSample: number) => ({ format: moneyFormat(amount.totals[0]?.currency ?? ''), empty: false, ...amountState(amount, minSample) });
const lowOf = (amount: UsageAmount) => amount.totals[0]?.low ?? null;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const remarksOf = (...remarks: Array<string | false>) => remarks.filter((remark) => remark !== false);

export type CostBarsModel = CostCard & BarListModel;

export function costPerMillion(read: InsightCost): CostBarsModel {
  const { format, ...state } = costState(read.amount, read.minSample);
  const drawn = read.models.flatMap((of) => (of.perMillion === null ? [] : [{ ...of, perMillion: of.perMillion }]));
  const none = read.models.filter((of) => of.perMillion === null).map((of) => modelName(of.model));
  const partly = sum(read.models.map((of) => of.partly));
  const top = [...drawn].sort((a, b) => b.perMillion - a.perMillion)[0];
  const unit = shortCount(read.perTokens);
  return {
    items: drawn.map(({ model, perMillion, pricedTokens, amount }) => ({ key: model ?? '', label: modelName(model), value: perMillion, basis: restsOn(amount, read.minSample), tip: `${amountTip(amount)} on ${exactCount(pricedTokens)} tokens of every kind` })),
    label: top === undefined ? 'No model has a cost' : `${modelName(top.model)} costs ${format(top.perMillion)} per ${unit} tokens${drawn.length > 1 ? ', the most of the models with a price' : ''}.`,
    table: {
      columns: ['Model ID', `Amount per ${unit} tokens`, 'Tokens of its wholly priced runs', ...AMOUNT_COLUMNS],
      rows: read.models.map(({ model, perMillion, pricedTokens, amount }) => [modelName(model), perMillion === null ? NO_AMOUNT : format(perMillion), pricedTokens, ...amountCells(amount)]),
    },
    remarks: remarksOf(
      'The amount of a model\'s priced runs divided by all their tokens: input, output, cache read and cache write.',
      drawn.length > 0 && none.length > 0 && `No priced run: ${none.join(', ')}.`,
      partly > 0 && `${plural(partly, 'run')} with some tokens that have no price left out.`,
      'Main sessions are not counted here.',
    ),
    format,
    emptyText: drawn.length === 0 ? 'No run has a price for all its tokens' : undefined,
    ...state,
    empty: state.empty || drawn.length === 0,
  };
}

/** What a card over tasks says of the ones it leaves out. */
const notPricedNote = (count: number) => (count > 0 ? `${plural(count, 'task')} with a run that has no price left out` : undefined);
const NO_WHOLE_TASK = 'No task in this period has a price for each of its runs';

export interface TaskPointsModel extends CostCard {
  points: ScatterPoint[];
}

export const PRICED_TASK = { key: 'task', label: 'a task with every run priced' };

export function taskTokensAmount(read: InsightCost): TaskPointsModel {
  const { amount, tasks, notPriced } = read.tasks;
  const { format, ...state } = costState(amount, read.minSample);
  const top = [...tasks].sort((a, b) => (lowOf(b.amount) ?? 0) - (lowOf(a.amount) ?? 0))[0];
  return {
    points: state.empty
      ? []
      : tasks.map((task) => ({
          key: task.id,
          label: withoutFullStop(task.title),
          x: task.totalTokens,
          y: lowOf(task.amount)!,
          group: PRICED_TASK.key,
          href: hrefFor('task', task.id),
          words: `${exactCount(task.totalTokens)} tokens, ${amountTip(task.amount)}`,
        })),
    label: top === undefined ? NO_WHOLE_TASK : `${plural(tasks.length, 'task')} with every run priced; ${top.title} cost the most, ${format(lowOf(top.amount)!)}.`,
    table: { columns: ['Task', 'Tokens', ...AMOUNT_COLUMNS], rows: tasks.map((task) => [task.title, task.totalTokens, ...amountCells(task.amount)]) },
    remarks: ["A task's tokens of every kind and its amount are those of all its own runs, whenever they ran; reviews of the whole pull request it is in are not its own."],
    format,
    emptyText: tasks.length === 0 ? NO_WHOLE_TASK : undefined,
    ...state,
    empty: state.empty || tasks.length === 0,
    basis: measuredWords(tasks.length, TASKS, read.minSample),
    note: notPricedNote(notPriced),
  };
}

export interface UsagePanelsModel extends CostCard {
  panels: ColumnPanel[];
}

const allKinds = (used: { input: number; output: number; cacheRead: number; cacheWrite: number }) => used.input + used.output + used.cacheRead + used.cacheWrite;

export function usageOverTime(read: InsightTokens, period: InsightPeriod): UsagePanelsModel {
  const { format, ...state } = costState(read.amount, read.minSample);
  const buckets = read.buckets.map((bucket) => ({ ...bucket, tokens: sum([...bucket.models, ...bucket.mainModels].map(allKinds)), low: lowOf(bucket.amount), units: bucket.runs + bucket.notMeasured + bucket.sessions + bucket.sessionsNotMeasured }));
  const peak = [...buckets].sort((a, b) => (b.low ?? 0) - (a.low ?? 0))[0];
  const total = sum(buckets.map(({ tokens }) => tokens));
  const every = perWords(read.granularity);
  const totalAmount = lowOf(read.amount);
  return {
    panels: [
      {
        key: 'tokens',
        title: `Tokens ${every}`,
        label: `${shortCount(total)} tokens ${periodPhrase(period)}.`,
        series: [{ key: 'tokens', label: 'Tokens', slot: 0 }],
        categories: buckets.map((bucket) => ({ ...bucketColumn(bucket), values: { tokens: bucket.tokens }, notMeasured: bucket.units > 0 && bucket.runs + bucket.sessions === 0, tips: { tokens: amountTip(bucket.amount) } })),
        format: shortCount,
        tipFormat: (value) => `${exactCount(value)} tokens`,
      },
      {
        key: 'amount',
        title: `Amount ${every}`,
        label: `${totalAmount === null ? NO_AMOUNT : format(totalAmount)} ${periodPhrase(period)}, ${coverageWords(read.amount)}.`,
        series: [{ key: 'amount', label: 'Amount', slot: 0 }],
        categories: buckets.map((bucket) => ({ ...bucketColumn(bucket), values: { amount: bucket.low ?? 0 }, notMeasured: bucket.units > 0 && bucket.low === null, tips: { amount: `${coverageWords(bucket.amount)}, ${exactCount(bucket.tokens)} tokens` } })),
        format,
        fractionalTicks: true,
      },
    ],
    label: peak === undefined || peak.low === null ? 'No amount over time' : `The amount was largest ${bucketPhrase(peak, read.granularity)}, ${format(peak.low)}.`,
    table: { columns: [GRANULARITY_NAME[read.granularity], 'Tokens', ...AMOUNT_COLUMNS], rows: buckets.map((bucket) => [bucketCell(bucket), bucket.tokens, ...amountCells(bucket.amount)]) },
    remarks: ['The tokens are of every kind and of every run and main session, priced or not; the amount only of the priced ones. No amount is drawn where nothing has a price.'],
    subtitle: `Tokens above and amount below, ${every}, on the same dates`,
    format,
    ...state,
    leftOut: sessionsLeftOutWords(read.sessionsLeftOut),
  };
}

/** The address's name for what the amount per task is grouped by. */
export const COST_BY_PARAM = 'cost_by';
export const COST_BY_CHOICES: readonly { value: TaskCostGrouping; label: string }[] = [
  { value: 'type', label: 'Type' },
  { value: 'area', label: 'Area' },
  { value: 'model', label: 'Model' },
];
const DEFAULT_COST_BY: TaskCostGrouping = 'type';
export const costByOf = (params: URLSearchParams): TaskCostGrouping => COST_BY_CHOICES.find((choice) => choice.value === params.get(COST_BY_PARAM))?.value ?? DEFAULT_COST_BY;
/** The address's change for a choice; the default one is left out of it. */
export const costByChange = (by: TaskCostGrouping): Record<string, string | null> => ({ [COST_BY_PARAM]: by === DEFAULT_COST_BY ? null : by });

const GROUPINGS: Record<TaskCostGrouping, { heading: string; words: string; nameOf: (name: string | null) => string; rule: string; several: string }> = {
  type: { heading: 'Type', words: 'issue type', nameOf: typeName, rule: "A task counts under its issue's type of today.", several: 'types' },
  area: { heading: 'Area', words: 'area label', nameOf: (name) => labelName(name, 'area'), rule: "A task counts under its issue's area labels of today.", several: 'areas' },
  model: { heading: 'Model ID', words: 'model', nameOf: modelName, rule: "Under each model stands the amount of the task's runs by that model.", several: 'models' },
};

export interface AmountBoxModel extends CostCard {
  rows: BoxPlotRow[];
}

const boxOf = (key: string, label: string, { median, mean, q1, q3, p10, p90, values, tally }: TaskCostGroup['amount'], tip: string): BoxPlotRow => ({ key, label, median, mean, q1, q3, p10, p90, values, basis: coverageWords(tally), tip });
const figureCells = (summary: TaskCostGroup['amount'], format: (value: number) => string) => [summary.count, summary.notMeasured, ...FIGURES.map((figure) => (summary.count > 0 && summary[figure] === null ? TOO_FEW : figureCell(summary, summary[figure], format, NOT_PRICED))), sourcedCoverage(summary.tally)];
const figureColumns = (things: string) => [`${things} priced`, `${things} not priced`, ...FIGURE_NAMES, AMOUNT_COLUMNS[1]!];

export function amountPerTask(read: InsightCost, by: TaskCostGrouping): AmountBoxModel {
  const { amount, tasks, notPriced, groups, several } = read.tasks;
  const { format, ...state } = costState(amount, read.minSample);
  const { heading, words, nameOf, rule, several: many } = GROUPINGS[by];
  const priced = groups[by].filter((group) => group.amount.count > 0);
  const { drawn, few } = foldFew(priced, (group) => group.amount.count >= read.minSample);
  const none = groups[by].filter((group) => group.amount.count === 0).map((group) => nameOf(group.name));
  const top = drawn.filter((group) => group.amount.count >= read.minSample).sort((a, b) => b.amount.median! - a.amount.median!)[0];
  return {
    rows: drawn.map((group) => boxOf(group.name ?? '', nameOf(group.name), group.amount, `${plural(group.amount.count, 'task')}, ${medianTokensOfEveryKind(group.tokens.median)}`)),
    ...tooFewOf('tasks', few.map((group) => ({ key: group.name ?? '', name: nameOf(group.name), restsOn: plural(group.amount.count, 'task') }))),
    label: top === undefined ? `No ${words} has enough priced tasks to compare.` : `${nameOf(top.name)} has ${priced.length > 1 ? 'the highest median amount per task of those with enough tasks' : 'a median amount per task of'}, ${format(top.amount.median!)}, over ${plural(top.amount.count, 'task')}.`,
    table: { columns: [heading, ...figureColumns('Tasks')], rows: groups[by].map((group) => [nameOf(group.name), ...figureCells(group.amount, format)]) },
    remarks: remarksOf(
      `${rule} Its amount is that of all its own runs, whenever they ran; reviews of the whole pull request it is in are not its own.`,
      several[by] > 0 && `${plural(several[by], 'task')} with several ${many} ${several[by] === 1 ? 'counts' : 'count'} under each.`,
      drawn.length > 0 && none.length > 0 && `No task with every run priced: ${none.join(', ')}.`,
    ),
    subtitle: `Median and spread by ${words}, on a log axis`,
    format,
    emptyText: tasks.length === 0 ? NO_WHOLE_TASK : undefined,
    ...state,
    empty: state.empty || drawn.length === 0,
    basis: measuredWords(tasks.length, TASKS, read.minSample),
    note: notPricedNote(notPriced),
  };
}

const medianTokensOfEveryKind = (median: number | null) => medianTokensTip(median).replace('output tokens', 'tokens of every kind');

export function amountPerPullRequest(read: InsightCost): AmountBoxModel {
  const { amount, pullRequests, withoutRuns, notInPullRequest } = read.pullRequests;
  const { format, ...state } = costState(amount.tally, read.minSample);
  return {
    rows: amount.count === 0 ? [] : [boxOf('merged', 'Merged pull requests', amount, plural(amount.count, 'pull request'))],
    label: amount.median === null ? 'No merged pull request has every run priced' : `A merged pull request cost ${format(amount.median)} at the median, over ${plural(amount.count, 'pull request')}.`,
    table: {
      columns: ['Pull request', 'Address', 'Merged', 'Tasks', ...AMOUNT_COLUMNS],
      rows: pullRequests.map((pull) => [pull.name, pull.url, pull.mergedOn, pull.tasks, ...amountCells(pull.amount)]),
      rowLinks: pullRequests.map(pullRequestRowLink),
    },
    remarks: remarksOf(
      'The amount of every own run of the tasks of each pull request merged in this period, whenever they ran. Each task counts in the one pull request it belongs to.',
      withoutRuns > 0 && `${plural(withoutRuns, 'merged pull request')} whose tasks have no run left out.`,
    ),
    format,
    emptyText: amount.count === 0 ? 'No merged pull request in this period has a price for each of its runs' : undefined,
    ...state,
    empty: state.empty || amount.count === 0,
    basis: measuredWords(amount.count, PULL_REQUESTS, read.minSample),
    note: joined(
      amount.notMeasured > 0 ? `${plural(amount.notMeasured, 'pull request')} with a run that has no price left out` : undefined,
      notInPullRequest > 0 ? `${plural(notInPullRequest, 'task')} with a run in this period not in a pull request yet, left out` : undefined,
    ),
  };
}

/** A part of the amount as a bar: its share in words and what it covers, or that nothing in it has a price. */
function shareBar(key: string, label: string, amount: UsageAmount, share: number | null, tip: string, minSample: number): BarListItem {
  const low = lowOf(amount);
  return { key, label, value: low ?? 0, ...(low === null ? { verdict: NO_AMOUNT } : {}), basis: `${share === null ? '' : `${percentWords(share)} of the priced amount, `}${restsOn(amount, minSample)}`, tip };
}

const shareCell = (share: number | null) => (share === null ? NO_AMOUNT : percentWords(share));

export function reworkAmount(read: InsightCost): CostBarsModel {
  const { amount, firstAttempt, rework, withoutTask } = read.rework;
  const { format, ...state } = costState(amount, read.minSample);
  const parts = [
    { key: 'first', name: 'First attempt', ...firstAttempt },
    { key: 'rework', name: 'Rework', ...rework },
  ];
  const tokensTip = (tokens: number | null) => (tokens === null ? 'tokens not measured' : `${exactCount(tokens)} tokens of every kind`);
  return {
    items: parts.map((part) => shareBar(part.key, part.name, part.amount, part.share, tokensTip(part.totalTokens), read.minSample)),
    label: rework.share === null ? `No rework has a price: ${coverageWords(rework.amount)}.` : `Rework was ${percentWords(rework.share)} of the priced amount, ${format(lowOf(rework.amount)!)}.`,
    table: { columns: ['Runs', 'Share of the priced amount', 'Tokens', ...AMOUNT_COLUMNS], rows: parts.map((part) => [part.name, shareCell(part.share), part.totalTokens ?? 'not measured', ...amountCells(part.amount)]) },
    remarks: remarksOf(
      'Rework is each run that started after its task was closed and went back to work, or after a review of the task failed; every other run of a task is its first attempt.',
      withoutTask > 0 && `${plural(withoutTask, 'run')} of no one task, such as reviews of a whole pull request, ${withoutTask === 1 ? 'is' : 'are'} in neither.`,
    ),
    format,
    ...state,
  };
}

export function roleAmount(read: InsightCost): CostBarsModel {
  const { amount, roles } = read.roles;
  const { format, ...state } = costState(amount, read.minSample);
  const top = [...roles].sort((a, b) => (lowOf(b.amount) ?? 0) - (lowOf(a.amount) ?? 0))[0];
  const sessionWords = ({ amount: whole, mainSessions }: (typeof roles)[number]) => (mainSessions === null ? [] : [whole.runs === 0 ? 'all of it main sessions' : `of it main sessions: ${amountTip(mainSessions)}`]);
  const tipOf = (role: (typeof roles)[number]) => [...sessionWords(role), `${exactCount(role.outputTokens)} output tokens`].join(', ');
  return {
    items: roles.map((role) => shareBar(role.role, role.role, role.amount, role.share, tipOf(role), read.minSample)),
    label: top === undefined || top.share === null ? 'No role has an amount' : `${top.role} took the most, ${percentWords(top.share)} of the priced amount.`,
    table: {
      columns: ['Role', 'Share of the priced amount', 'Output tokens', ...AMOUNT_COLUMNS, 'Of it main sessions'],
      rows: roles.map((role) => [role.role, shareCell(role.share), role.outputTokens, ...amountCells(role.amount), role.mainSessions === null ? 'none' : markedAmountTip(role.mainSessions)]),
    },
    remarks: ["Main sessions, where the planner works, count as the planner's."],
    format,
    ...state,
    leftOut: sessionsLeftOutWords(read.sessionsLeftOut),
  };
}

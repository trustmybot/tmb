// The quality read's rework fields as the props their cards draw: how tasks and pull requests held
// up, why tasks went back to work, each task's runs against its tokens, the tasks with the most worker
// runs, and where failed pull request reviews found what blocks.
import type { InsightQuality, ReworkRates, TaskOutcome } from '../../api/index.ts';
import { hrefFor } from '../../shared/index.ts';
import type { BarListItem, ScatterGroup, ScatterPoint } from '../../ui/index.ts';
import { exactCount, intervalWords, measuredWords, NOT_MEASURED, percentWords, plural, sampleWords, TOO_FEW, withoutFullStop, TASKS } from './format.ts';
import { AMOUNT_COLUMNS, amountCells, DEFAULT_MEASURE, type UsageMeasure, usageView, type Viewed } from './measure.ts';
import { joined, type BarListModel, type CardModel, intervalCell, type ListedModel, moreWords, notMeasuredNote, TASK_LINK_NAME, unboundReviewsNote } from './mappings.ts';

export const taskRowLink = ({ id }: { id: string }) => ({ href: hrefFor('task', id), name: TASK_LINK_NAME });

const PULL_REQUESTS = { one: 'pull request', many: 'pull requests', few: TOO_FEW };

type RateKey = keyof ReworkRates;
const RATE_NAMES: Record<RateKey, string> = { passedFirst: 'passed first time', reopened: 'reopened' };
const RATE_KEYS = Object.keys(RATE_NAMES) as RateKey[];
const isMeasured = (rate: ReworkRates[RateKey]): rate is ReworkRates['passedFirst'] => rate.total > 0 && rate.count !== null;

export interface RateStrip {
  key: 'tasks' | 'pullRequests';
  title: string;
  label: string;
  items: BarListItem[];
}

export interface ReworkModel extends CardModel {
  strips: RateStrip[];
  remarks: string[];
}

export function reworkRates(read: InsightQuality): ReworkModel {
  const strips = [
    { key: 'tasks' as const, title: 'Tasks', rates: read.rework.tasks, words: TASKS, short: 'tasks' },
    { key: 'pullRequests' as const, title: 'Pull requests', rates: read.rework.pullRequests, words: PULL_REQUESTS, short: 'pull requests' },
  ];
  const rated = strips.flatMap(({ title, rates, words }) => RATE_KEYS.map((key) => ({ title, name: RATE_NAMES[key], words, ...rates[key] })));
  return {
    strips: strips
      .map(({ key, title, rates, words, short }) => {
        const held = RATE_KEYS.flatMap((rate) => (isMeasured(rates[rate]) ? [{ rate, ...rates[rate] }] : []));
        return {
          key,
          title,
          label: `${title}: ${held.map(({ rate, count, total }) => `${percentWords(count / total)} ${RATE_NAMES[rate]}`).join(', ')}.`,
          items: held.map(({ rate, count, total, interval }) => {
            return {
              key: rate,
              label: `${RATE_NAMES[rate]}${total < read.minSample ? ` (${words.few})` : ''}`,
              value: count / total,
              interval,
              basis: `${exactCount(count)} of ${exactCount(total)} ${short} · ${intervalWords(interval!)}`,
            };
          }),
        };
      })
      .filter(({ items }) => items.length > 0),
    empty: !rated.some(isMeasured),
    label: 'How often tasks and pull requests passed first time and were reopened',
    table: {
      columns: ['Work', 'Rate', 'Count', 'Of', 'Percent', '95% interval'],
      rows: rated.map(({ title, name, count, total, interval }) => [title, name, count ?? NOT_MEASURED, total, count === null || total === 0 ? NOT_MEASURED : percentWords(count / total), intervalCell(interval)]),
    },
    basis: `${sampleWords(read.rework.tasks.reopened.total, TASKS, read.minSample)}; ${sampleWords(read.rework.pullRequests.reopened.total, PULL_REQUESTS, read.minSample)}`,
    note: unboundReviewsNote(read.rework.notInPullRequest),
    remarks: [
      'A task passes first time by its first check run, a pull request by its first review, so the two are not compared.',
      'A pull request counts as reopened when one of its tasks went back to work.',
      ...rated.filter((rate) => !isMeasured(rate)).map(({ title, name }) => `${title}, ${name}: not measured in this period.`),
    ],
  };
}

const CAUSE_WORDS: Record<string, string> = {
  reopened: 'reopened for more work',
  failed_check: 'fix for a failed remote check',
  review_comment: 'fix for a pull request comment',
  human_feedback: 'change the Human asked for',
  pull_request_fix: 'fix for its open pull request',
  review_failed: 'review failed',
  rebase_conflict: 'conflict with its base branch',
  rebase_checks_failed: 'checks failed after a rebase',
};
const causeName = (cause: string) => CAUSE_WORDS[cause] ?? cause.replaceAll('_', ' ');

const REOPENINGS_NOT_MEASURED = 'Reopenings were not measured in this period';

export function reopenCauses(read: InsightQuality): BarListModel {
  const { causes, tasksReopened } = read.rework;
  const total = causes.reduce((sum, { count }) => sum + count, 0);
  const top = causes[0];
  const unmeasured = read.rework.tasks.reopened.count === null;
  return {
    items: causes.map(({ cause, count }) => ({ key: cause, label: causeName(cause), value: count, basis: `${percentWords(count / total)} of ${plural(total, 'time')}` })),
    empty: total === 0,
    emptyText: unmeasured ? REOPENINGS_NOT_MEASURED : read.firstChecks.tasks > 0 ? 'No task was reopened in this period' : undefined,
    label: top === undefined ? (unmeasured ? REOPENINGS_NOT_MEASURED : 'No task was reopened') : `Tasks went back to work ${plural(total, 'time')}, most often: ${causeName(top.cause)}, ${exactCount(top.count)}.`,
    table: { columns: ['Cause', 'Times'], rows: causes.map(({ cause, count }) => [causeName(cause), count]) },
    basis: `${plural(total, 'reopening')} of ${sampleWords(tasksReopened, TASKS, read.minSample)}`,
  };
}

const OUTCOME_WORDS: Record<TaskOutcome, string> = { passed_first: 'passed first time', reworked: 'failed its first check or was reopened', not_checked: 'no check result' };
const outcomeGroup = (key: TaskOutcome): ScatterGroup => ({ key, label: OUTCOME_WORDS[key] });
export const TASK_OUTCOMES: [ScatterGroup, ScatterGroup, ScatterGroup] = [outcomeGroup('passed_first'), outcomeGroup('reworked'), outcomeGroup('not_checked')];

export interface TaskRunsModel extends CardModel {
  points: ScatterPoint[];
}

/** A task's amount is drawn only when each of its runs has a price. */
const whollyPriced = ({ amount }: InsightQuality['taskRuns']['tasks'][number]) => amount.priced === amount.runs && amount.totals.length > 0;

export function taskRuns(read: InsightQuality, measure: UsageMeasure = DEFAULT_MEASURE): TaskRunsModel & Viewed {
  const { tasks: all, notMeasured, amount } = read.taskRuns;
  const view = usageView(measure, amount, read.minSample);
  const inTokens = measure === 'tokens';
  const tasks = inTokens ? all : all.filter(whollyPriced);
  const partly = all.length - tasks.length;
  const several = tasks.filter((task) => task.runs > 1).length;
  const drawn = (task: (typeof all)[number]) => (inTokens ? `${exactCount(task.outputTokens)} output tokens` : view.exact(view.valueOf(task)!));
  const state = tasks.length === 0 && view.state.empty === undefined ? { emptyText: 'No task in this period has a price for each of its runs' } : {};
  return {
    view,
    points: view.state.empty
      ? []
      : tasks.map((task) => ({
          key: task.id,
          label: withoutFullStop(task.title),
          x: task.runs,
          y: view.valueOf(task)!,
          group: task.outcome,
          href: hrefFor('task', task.id),
          words: `${plural(task.runs, 'run')}, ${drawn(task)}, ${OUTCOME_WORDS[task.outcome]}, ${view.other(task)}`,
        })),
    empty: tasks.length === 0,
    emptyText: notMeasured > 0 ? 'No task in this period has all its tokens measured' : undefined,
    label: `${exactCount(several)} of ${plural(tasks.length, 'task')} took more than one run.`,
    table: { columns: ['Task', 'Runs', 'Output tokens', 'Outcome', ...AMOUNT_COLUMNS], rows: tasks.map((task) => [task.title, task.runs, task.outputTokens, OUTCOME_WORDS[task.outcome], ...amountCells(task.amount)]), rowLinks: tasks.map(taskRowLink) },
    ...(inTokens ? {} : state),
    ...view.state,
    basis: sampleWords(tasks.length, TASKS, read.minSample),
    note: joined(notMeasuredNote(notMeasured, 'task'), !inTokens && partly > 0 ? `${plural(partly, 'task')} with a run that has no price left out` : undefined),
  };
}

const TASKS_WITH_RUNS = { one: 'task with a worker run', many: 'tasks with a worker run', few: TOO_FEW };

export function rerunTasks(read: InsightQuality): ListedModel {
  const { tasks, rerun, withRuns } = read.rerunTasks;
  const top = tasks.rows[0];
  return {
    items: tasks.rows.map((task) => ({ key: task.id, label: task.title, value: task.runs, href: hrefFor('task', task.id) })),
    more: moreWords(tasks.more, 'task'),
    empty: top === undefined,
    emptyText: withRuns > 0 ? 'No task took more than one worker run' : undefined,
    label: top === undefined ? 'No task took more than one worker run' : `${exactCount(rerun)} of ${plural(withRuns, 'task')} took more than one worker run. ${top.title} took the most, ${exactCount(top.runs)}.`,
    table: { columns: ['Task', 'Worker runs'], rows: tasks.rows.map((task) => [task.title, task.runs]), rowLinks: tasks.rows.map(taskRowLink) },
    basis: `${rerun > 0 ? `${plural(rerun, 'task')} with more than one run, of ` : ''}${measuredWords(withRuns, TASKS_WITH_RUNS, read.minSample)}`,
  };
}

const FAILED_REVIEWS = { one: 'failed review', many: 'failed reviews', few: TOO_FEW };
const areaName = (area: string | null) => area ?? 'no area label';

export interface ReviewFailuresModel extends BarListModel {
  remarks: string[];
}

export function reviewFailures(read: InsightQuality): ReviewFailuresModel {
  const { reviews, failed, findings, areas, severalAreas, withoutBlocking, notInPullRequest } = read.reviewFailures;
  const top = areas[0];
  return {
    items: areas.map((held) => ({ key: held.area ?? '', label: areaName(held.area), value: held.findings, basis: `on ${sampleWords(held.reviews, FAILED_REVIEWS, read.minSample)}` })),
    empty: top === undefined,
    emptyText: failed > 0 ? 'No failed review names a blocking finding' : reviews > 0 ? 'No pull request review failed' : undefined,
    label: top === undefined ? 'No blocking finding' : `${plural(findings, 'blocking finding')} in ${plural(failed, 'failed review')}${failed < read.minSample ? `, ${TOO_FEW}` : `; most on pull requests with ${areaName(top.area)}, ${exactCount(top.findings)}`}.`,
    table: { columns: ['Area', 'Blocking findings', 'Failed reviews'], rows: areas.map((held) => [areaName(held.area), held.findings, held.reviews]) },
    basis: `${measuredWords(failed, FAILED_REVIEWS, read.minSample)}, of ${plural(reviews, 'pull request review')}`,
    note: joined(withoutBlocking > 0 ? `${plural(withoutBlocking, 'failed review')} with no blocking finding` : undefined, unboundReviewsNote(notInPullRequest)),
    remarks: [
      "The record stores no category for a finding, so findings are grouped by the area labels of the issues of the pull request's tasks.",
      ...(severalAreas > 0 ? [`${plural(severalAreas, 'failed review')} of a pull request in several areas ${severalAreas === 1 ? 'counts' : 'count'} under each, so the bars add up to more than ${plural(findings, 'finding')}.`] : []),
    ],
  };
}

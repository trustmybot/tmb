// The quality read's rework fields as the props their cards draw: how tasks and pull requests held
// up, why tasks went back to work, each task's runs against its tokens, the tasks with the most worker
// runs, and where failed pull request reviews found what blocks.
import type { BasisWords, InsightQuality, RecordedRate, ReworkRate } from '../../api/index.ts';
import { hrefFor } from '../../shared/index.ts';
import type { BarListItem } from '../../ui/index.ts';
import { exactCount, intervalWords, measuredWords, NOT_MEASURED, percentWords, plural, sampleWords, TOO_FEW, TASKS, PULL_REQUESTS } from './format.ts';
import { joined, type BarListModel, type CardModel, intervalCell, type ListedModel, moreWords, TASK_LINK_NAME, unboundReviewsNote } from './mappings.ts';

export const taskRowLink = ({ id }: { id: string }) => ({ href: hrefFor('task', id), name: TASK_LINK_NAME });

interface NamedRate {
  key: 'passedFirst' | 'reopened';
  name: string;
  rate: ReworkRate | RecordedRate;
}
const isMeasured = <T extends { rate: ReworkRate | RecordedRate }>(held: T): held is T & { rate: ReworkRate } => held.rate.total > 0 && held.rate.count !== null;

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

/** How often tasks and pull requests were reopened, and pull requests passed their first review; the tasks' first check is First-time pass rate's. */
export function reworkRates(read: InsightQuality): ReworkModel {
  const { tasks, pullRequests, notInPullRequest } = read.rework;
  const reopened = (rate: RecordedRate): NamedRate => ({ key: 'reopened', name: 'reopened', rate });
  const strips: { key: RateStrip['key']; title: string; words: BasisWords; rates: NamedRate[] }[] = [
    { key: 'tasks', title: 'Tasks', words: TASKS, rates: [reopened(tasks.reopened)] },
    { key: 'pullRequests', title: 'Pull requests', words: PULL_REQUESTS, rates: [{ key: 'passedFirst', name: 'passed first review', rate: pullRequests.passedFirst }, reopened(pullRequests.reopened)] },
  ];
  const rated = strips.flatMap(({ title, rates }) => rates.map((held) => ({ title, ...held })));
  return {
    strips: strips
      .map(({ key, title, rates, words }) => {
        const held = rates.filter(isMeasured);
        return {
          key,
          title,
          label: `${title}: ${held.map(({ name, rate: { count, total } }) => `${percentWords(count / total)} ${name}`).join(', ')}.`,
          items: held.map(({ key, name, rate: { count, total, interval } }) => ({
            key,
            label: `${name}${total < read.minSample ? ` (${words.few})` : ''}`,
            value: count / total,
            interval,
            basis: `${exactCount(count)} of ${exactCount(total)} ${words.many} · ${intervalWords(interval!)}`,
          })),
        };
      })
      .filter(({ items }) => items.length > 0),
    empty: !rated.some(isMeasured),
    label: 'How often tasks and pull requests were reopened, and pull requests passed their first review',
    table: {
      columns: ['Work', 'Rate', 'Count', 'Of', 'Percent', '95% interval'],
      rows: rated.map(({ title, name, rate: { count, total, interval } }) => [title, name, count ?? NOT_MEASURED, total, count === null || total === 0 ? NOT_MEASURED : percentWords(count / total), intervalCell(interval)]),
    },
    basis: `${sampleWords(tasks.reopened.total, TASKS, read.minSample)}; ${sampleWords(pullRequests.reopened.total, PULL_REQUESTS, read.minSample)}`,
    note: unboundReviewsNote(notInPullRequest),
    remarks: ['A pull request counts as reopened when one of its tasks went back to work.', ...rated.filter((held) => !isMeasured(held)).map(({ title, name }) => `${title}, ${name}: not measured in this period.`)],
  };
}

const CAUSE_WORDS: Record<string, string> = {
  reopened: 'reopened for more work',
  failed_check: 'fix for a failed remote check',
  review_comment: 'fix for a pull request comment',
  human_feedback: 'change you asked for',
  pull_request_fix: 'fix for its open pull request',
  review_failed: 'review failed',
  rebase_conflict: 'conflict with its base branch',
  rebase_checks_failed: 'checks failed after a rebase',
};
const causeName = (cause: string) => CAUSE_WORDS[cause] ?? cause.replaceAll('_', ' ');

const REOPENINGS_NOT_MEASURED = 'Reopenings were not measured in this period';

export interface ReopenCausesModel extends BarListModel {
  /** What the card says in place of a chart whose one bar would be full; undefined with several causes. */
  onlyCause?: string;
}

export function reopenCauses(read: InsightQuality): ReopenCausesModel {
  const { causes, tasksReopened } = read.rework;
  const total = causes.reduce((sum, { count }) => sum + count, 0);
  const top = causes[0];
  const unmeasured = read.rework.tasks.reopened.count === null;
  return {
    items: causes.map(({ cause, count }) => ({ key: cause, label: causeName(cause), value: count, basis: `${percentWords(count / total)} of ${plural(total, 'time')}` })),
    onlyCause: top !== undefined && causes.length === 1 ? `${plural(tasksReopened, 'task')} went back to work ${plural(total, 'time')}, with one cause: ${causeName(top.cause)}.` : undefined,
    empty: total === 0,
    emptyText: unmeasured ? REOPENINGS_NOT_MEASURED : read.firstChecks.tasks > 0 ? 'No task was reopened in this period' : undefined,
    label: top === undefined ? (unmeasured ? REOPENINGS_NOT_MEASURED : 'No task was reopened') : `Tasks went back to work ${plural(total, 'time')}, most often: ${causeName(top.cause)}, ${exactCount(top.count)}.`,
    table: { columns: ['Cause', 'Times'], rows: causes.map(({ cause, count }) => [causeName(cause), count]) },
    basis: `${plural(total, 'reopening')} of ${sampleWords(tasksReopened, TASKS, read.minSample)}`,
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

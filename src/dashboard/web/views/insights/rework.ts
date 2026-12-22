// The quality read's rework fields as the props their cards draw: how tasks and feature branches held
// up, why tasks went back to work, and each task's runs against its tokens.
import type { InsightQuality, ReworkRates, TaskOutcome } from '../../api/index.ts';
import { hrefFor } from '../../shared/index.ts';
import type { BarListItem, ScatterGroup, ScatterPoint } from '../../ui/index.ts';
import { exactCount, intervalWords, percentWords, plural, sampleWords } from './format.ts';
import { type BarListModel, type CardModel, intervalCell, notMeasuredNote } from './mappings.ts';

const TASKS = { one: 'task', many: 'tasks', few: 'few tasks' };
const BRANCHES = { one: 'feature branch', many: 'feature branches', few: 'few branches' };

type RateKey = keyof ReworkRates;
const RATE_NAMES: Record<RateKey, string> = { passedFirst: 'passed first time', reopened: 'reopened', failedRemote: 'failed a remote check' };
const RATE_KEYS = Object.keys(RATE_NAMES) as RateKey[];

export interface RateStrip {
  key: 'tasks' | 'branches';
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
    { key: 'branches' as const, title: 'Feature branches', rates: read.rework.branches, words: BRANCHES, short: 'branches' },
  ];
  const rated = strips.flatMap(({ title, rates, words }) => RATE_KEYS.map((key) => ({ title, name: RATE_NAMES[key], words, ...rates[key] })));
  return {
    strips: strips
      .filter(({ rates }) => RATE_KEYS.some((key) => rates[key].total > 0))
      .map(({ key, title, rates, words, short }) => {
        const held = RATE_KEYS.filter((rate) => rates[rate].total > 0);
        return {
          key,
          title,
          label: `${title}: ${held.map((rate) => `${percentWords(rates[rate].count / rates[rate].total)} ${RATE_NAMES[rate]}`).join(', ')}.`,
          items: held.map((rate) => {
            const { count, total, interval } = rates[rate];
            return {
              key: rate,
              label: `${RATE_NAMES[rate]}${total < read.minSample ? ` (${words.few})` : ''}`,
              value: count / total,
              interval,
              basis: `${exactCount(count)} of ${exactCount(total)} ${short} · ${intervalWords(interval!)}`,
            };
          }),
        };
      }),
    empty: rated.every(({ total }) => total === 0),
    label: 'How often tasks and feature branches passed first time, were reopened, and failed a remote check',
    table: {
      columns: ['Work', 'Rate', 'Count', 'Of', 'Percent', '95% interval'],
      rows: rated.map(({ title, name, count, total, interval }) => [title, name, count, total, total === 0 ? 'not measured' : percentWords(count / total), intervalCell(interval)]),
    },
    basis: `${sampleWords(read.rework.tasks.reopened.total, TASKS, read.minSample)}; ${sampleWords(read.rework.branches.reopened.total, BRANCHES, read.minSample)}`,
    remarks: [
      'A task passes first time by its first check run, a feature branch by its first review, so the two are not compared.',
      'A failed remote check is of the work that passed here and then had a pull request of its own.',
      ...rated.filter(({ total }) => total === 0).map(({ title, name }) => `${title}, ${name}: not measured in this period.`),
    ],
  };
}

const CAUSE_WORDS: Record<string, string> = {
  reopened: 'reopened for more work',
  pull_request_fix: 'fix for its open pull request',
  review_failed: 'review failed',
  rebase_conflict: 'conflict with its base branch',
  rebase_checks_failed: 'checks failed after a rebase',
};
const causeName = (cause: string) => CAUSE_WORDS[cause] ?? cause.replaceAll('_', ' ');

export function reopenCauses(read: InsightQuality): BarListModel {
  const { causes, tasksReopened } = read.rework;
  const total = causes.reduce((sum, { count }) => sum + count, 0);
  const top = causes[0];
  return {
    items: causes.map(({ cause, count }) => ({ key: cause, label: causeName(cause), value: count, basis: `${percentWords(count / total)} of ${plural(total, 'time')}` })),
    empty: total === 0,
    emptyText: read.firstChecks.tasks > 0 ? 'No task was reopened in this period' : undefined,
    label: top === undefined ? 'No task was reopened' : `Tasks went back to work ${plural(total, 'time')}, most often: ${causeName(top.cause)}, ${exactCount(top.count)}.`,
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

export function taskRuns(read: InsightQuality): TaskRunsModel {
  const { tasks, notMeasured } = read.taskRuns;
  const several = tasks.filter((task) => task.runs > 1).length;
  return {
    points: tasks.map((task) => ({
      key: task.id,
      label: task.title,
      x: task.runs,
      y: task.outputTokens,
      group: task.outcome,
      href: hrefFor('task', task.id),
      words: `${plural(task.runs, 'run')}, ${exactCount(task.outputTokens)} output tokens, ${OUTCOME_WORDS[task.outcome]}`,
    })),
    empty: tasks.length === 0,
    emptyText: notMeasured > 0 ? 'No task in this period has all its tokens measured' : undefined,
    label: `${exactCount(several)} of ${plural(tasks.length, 'task')} took more than one run.`,
    table: { columns: ['Task', 'Runs', 'Output tokens', 'Outcome'], rows: tasks.map((task) => [task.title, task.runs, task.outputTokens, OUTCOME_WORDS[task.outcome]]) },
    basis: sampleWords(tasks.length, TASKS, read.minSample),
    note: notMeasuredNote(notMeasured, 'task'),
  };
}

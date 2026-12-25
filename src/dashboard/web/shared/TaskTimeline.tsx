// Tasks as a timeline of their own inside an entry, and the words that sum them up on the entry's header.
import { useState } from 'react';
import type { PullRequestTask } from '../api/index.ts';
import { Button, Disclosure } from '../ui/index.ts';
import { exactCount } from './counts.ts';
import { statusLook } from './status.ts';
import { TaskRow } from './TaskRow.tsx';

/** The task states that still need someone, which a long group never hides. */
const NEEDS_ATTENTION: ReadonlySet<string> = new Set(['in_progress', 'in_review', 'failed']);
const ABANDONED = 'abandoned';
/** A group shows this many of its settled tasks, the newest; the earlier ones wait behind "Show all". */
const SETTLED_SHOWN = 10;

/** Tasks in the order given: each an entry joined to the next by the rail. */
export const TaskTimeline = ({ tasks }: { tasks: readonly PullRequestTask[] }) => (
  <ol data-task-timeline>
    {tasks.map((task, i) => (
      <TaskRow key={task.id} task={task} rail={i < tasks.length - 1} />
    ))}
  </ol>
);

/** A group's tasks, oldest first as the read gives them: those that need attention and the newest few settled ones, then the abandoned ones folded. */
export function GroupTasks({ tasks }: { tasks: readonly PullRequestTask[] }) {
  const [showsAll, setShowsAll] = useState(false);
  const abandoned = tasks.filter((task) => task.state === ABANDONED);
  const settled = tasks.filter((task) => !NEEDS_ATTENTION.has(task.state) && task.state !== ABANDONED);
  const hidden = new Set(showsAll ? [] : settled.slice(0, -SETTLED_SHOWN));
  return (
    <div className="space-y-2">
      {hidden.size > 0 ? <Button size="small" onClick={() => setShowsAll(true)}>{`Show all ${exactCount(settled.length)}`}</Button> : null}
      <TaskTimeline tasks={tasks.filter((task) => task.state !== ABANDONED && !hidden.has(task))} />
      {abandoned.length > 0 ? (
        <Disclosure summary={`Abandoned (${exactCount(abandoned.length)})`}>
          <TaskTimeline tasks={abandoned} />
        </Disclosure>
      ) : null}
    </div>
  );
}

/** The tasks a share counts: an abandoned one ships nowhere. */
export const countedTasks = (tasks: readonly PullRequestTask[]) => tasks.filter((task) => task.state !== ABANDONED);

/** "2 tasks" */
export const taskCount = (count: number) => `${exactCount(count)} ${count === 1 ? 'task' : 'tasks'}`;

/** How many tasks stand in each state, the most first, a state of none left out: "3 done, 1 in progress"; null for no task. */
export function statesSummary(tasks: readonly PullRequestTask[]): string | null {
  if (tasks.length === 0) return null;
  const inState = new Map<string, number>();
  for (const { state } of tasks) inState.set(state, (inState.get(state) ?? 0) + 1);
  return [...inState].sort(([, a], [, b]) => b - a).map(([state, count]) => `${exactCount(count)} ${statusLook(state).word}`).join(', ');
}

/** How many tasks a group has, then how many stand in each state: "4 tasks · 3 done, 1 in progress". */
export const tasksSummary = (tasks: readonly PullRequestTask[]): string => (tasks.length === 0 ? 'No tasks' : `${taskCount(tasks.length)} · ${statesSummary(tasks)}`);

/** Where a pull request stands from the words that name it: on its own page, on its issue's entry, or just before its title. */
type PullRequestPlace = 'here' | 'in it' | 'in';

/** What became of `count` tasks in a pull request of this state, for every page that says so. */
export function deliveryWords(state: string, count: number, where: PullRequestPlace): string {
  if (state === 'merged') return `shipped ${where}`;
  if (state !== 'closed') return `will ship ${where}`;
  const were = count === 1 ? 'was' : 'were';
  return where === 'in' ? `${were} in a pull request closed without merging:` : `${were} in this pull request, closed without merging`;
}

/** How many of an issue's tasks are in one pull request, by its state: "3 of this issue's 5 tasks shipped here". */
export function shareLine(state: string, held: number, total: number, where: PullRequestPlace): string {
  const words = deliveryWords(state, held, where);
  if (held === 0) return `None of this issue's tasks ${words}`;
  if (held === total) return total === 1 ? `This issue's only task ${words}` : `All ${exactCount(total)} of this issue's tasks ${words}`;
  return `${exactCount(held)} of this issue's ${exactCount(total)} tasks ${words}`;
}

/** An entry's facts on one line, one it lacks left out. */
export const joinedFacts = (facts: ReadonlyArray<string | null>) => facts.filter((fact) => fact !== null).join(' · ');

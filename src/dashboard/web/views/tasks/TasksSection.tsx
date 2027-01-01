// The Tasks container of an issue's and a pull request's page: each task a folded summary that opens to what its own page shows.
import type { ReactNode } from 'react';
import { type PullRequestTask, type TaskDetail, type TasksUsage, useQueuedApi } from '../../api/index.ts';
import { AgentRunsOnly, exactCount, Facts, hrefFor, Loading, TaskAmount, TaskRow, TaskTokens, TRAJECTORY_PAGE_NAME, useFold } from '../../shared/index.ts';
import { Button, Disclosure, Markdown } from '../../ui/index.ts';
import { Muted, Section } from './Section.tsx';
import { TaskEntries } from './TimelineSection.tsx';

/** The task states that still need someone, which a long list never hides. */
const NEEDS_ATTENTION: ReadonlySet<string> = new Set(['in_progress', 'in_review', 'failed']);
const ABANDONED = 'abandoned';
const DONE = 'done';
/** A list shows this many of its settled tasks, the newest; the earlier ones wait behind "Show all". */
const SETTLED_SHOWN = 10;

function TaskRuns({ id }: { id: string }) {
  const q = useQueuedApi<TaskDetail>(`tasks/${encodeURIComponent(id)}`);
  return <Loading q={q}>{(detail) => <TaskEntries detail={detail} />}</Loading>;
}

/** What a task opens to: its intent at once, then its runs, checks and reviews, read only now. */
const OpenedTask = ({ task }: { task: PullRequestTask }) => (
  <div data-opened-task className="space-y-3">
    {task.intent === null ? null : <Markdown>{task.intent}</Markdown>}
    <h4 className="text-sm font-semibold">{TRAJECTORY_PAGE_NAME.runs}</h4>
    <TaskRuns id={task.id} />
    <a href={hrefFor('task', task.id)} className="inline-block text-xs tmb-link">
      Open this task's page
    </a>
  </div>
);

type WorkOf = (task: PullRequestTask) => ReactNode;
type TaskListProps = { tasks: readonly PullRequestTask[]; workOf: WorkOf };

const TaskTimeline = ({ tasks, workOf }: TaskListProps) => (
  <ol data-task-timeline>
    {tasks.map((task, i) => (
      <TaskRow key={task.id} task={task} work={workOf(task)} rail={i < tasks.length - 1}>
        {(isOpen) => (isOpen ? <OpenedTask task={task} /> : null)}
      </TaskRow>
    ))}
  </ol>
);

const idsOf = (tasks: readonly PullRequestTask[]) => tasks.map(({ id }) => id);

/** Tasks in the order given: those that need attention and the newest few settled ones, then the abandoned ones folded. */
function GroupTasks({ tasks, workOf }: TaskListProps) {
  const abandoned = tasks.filter((task) => task.state === ABANDONED);
  const settled = tasks.filter((task) => !NEEDS_ATTENTION.has(task.state) && task.state !== ABANDONED);
  const earlier = settled.slice(0, -SETTLED_SHOWN);
  const earlierFold = useFold('earlier-tasks', { holds: idsOf(earlier), exists: earlier.length > 0 });
  const abandonedFold = useFold('abandoned-tasks', { holds: idsOf(abandoned), exists: abandoned.length > 0 });
  const hidden = new Set(earlierFold.isOpen ? [] : earlier);
  return (
    <div className="space-y-2">
      {hidden.size > 0 ? <Button size="small" onClick={() => earlierFold.onToggle(true)}>{`Show all ${exactCount(settled.length)}`}</Button> : null}
      <TaskTimeline tasks={tasks.filter((task) => task.state !== ABANDONED && !hidden.has(task))} workOf={workOf} />
      {abandoned.length > 0 ? (
        <Disclosure summary={`Abandoned (${exactCount(abandoned.length)})`} fold={abandonedFold}>
          <TaskTimeline tasks={abandoned} workOf={workOf} />
        </Disclosure>
      ) : null}
    </div>
  );
}

type TasksSectionProps = TaskListProps & {
  usage: TasksUsage;
  /** What it says with no task. */
  none: string;
};

export function TasksSection({ tasks, workOf, usage: { tokens, amount }, none }: TasksSectionProps) {
  const counted = tasks.filter(({ state }) => state !== ABANDONED);
  const abandoned = tasks.length - counted.length;
  const facts = [
    counted.length === 0 ? null : `${exactCount(counted.filter(({ state }) => state === DONE).length)} of ${exactCount(counted.length)} done`,
    abandoned === 0 ? null : `${exactCount(abandoned)} abandoned`,
    tokens.total === null ? null : <TaskTokens tokens={tokens} named />,
    amount.totals.length === 0 ? null : <TaskAmount amount={amount} inline />,
    tokens.total === null && amount.totals.length === 0 ? null : <AgentRunsOnly />,
  ];
  return (
    <Section title="Tasks" total={tasks.length === 0 ? null : <Facts facts={facts} />}>
      {tasks.length === 0 ? <Muted>{none}</Muted> : <GroupTasks tasks={tasks} workOf={workOf} />}
    </Section>
  );
}

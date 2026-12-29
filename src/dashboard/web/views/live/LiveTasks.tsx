import { PlayIcon, RepoIcon } from '@primer/octicons-react';
import type { LiveRun, LiveTask, Row } from '../../api/index.ts';
import { agentAuthor, AuthorLine, Badge, capitalized, ListRows } from '../../shared/index.ts';
import { TaskFact, taskRow } from '../tasks/index.ts';
import { runState } from './runState.ts';

/** The state of a task's latest run: an open one's by `now`, else how it ended. */
function latestState(task: LiveTask, open: LiveRun | undefined, now: number): { status: string; words: string } {
  if (open !== undefined) return runState(open, now);
  const outcome = task.run_outcome ?? 'ended';
  return { status: outcome, words: capitalized(outcome) };
}

function LatestRun({ task, open, now }: { task: LiveTask; open: LiveRun | undefined; now: number }) {
  if (task.run_id === null || task.run_role === null) return <span>No run yet</span>;
  const { status, words } = latestState(task, open, now);
  return (
    <TaskFact name="Latest run" icon={<PlayIcon size={14} aria-hidden="true" className="shrink-0" />}>
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
        <AuthorLine author={agentAuthor({ role: task.run_role, host: task.run_host, session: task.run_session, ranOn: task.run_ran_on, words: capitalized(task.run_role) })} />
        <Badge value={status}>{words}</Badge>
      </span>
    </TaskFact>
  );
}

export function LiveTasks({ tasks, runs, now }: { tasks: LiveTask[]; runs: readonly LiveRun[]; now: number }) {
  const open = new Map(runs.map((run) => [run.id, run]));
  const rowOf = (row: Row) => {
    const task = row as LiveTask;
    return taskRow(task, {
      more: (
        <>
          {task.repo !== null && (
            <TaskFact name="Repo" icon={<RepoIcon size={14} aria-hidden="true" className="shrink-0" />}>
              {task.repo}
            </TaskFact>
          )}
          <LatestRun task={task} open={task.run_id === null ? undefined : open.get(task.run_id)} now={now} />
        </>
      ),
    });
  };
  return <ListRows pinned={[]} listed={tasks} rowOf={rowOf} empty={null} />;
}

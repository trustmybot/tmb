import type { LiveRun, LiveTask, Row } from '../../api/index.ts';
import { Avatar, Badge, badge, capitalized, type Column, DataTable, entityLink, MUTED_DASH } from '../../shared/index.ts';
import { hostWords, runState } from './runState.ts';

const REPO_COLUMN: Column = { key: 'repo', header: 'Repo' };

const latestRun = (r: Row) => {
  const task = r as LiveTask;
  if (task.run_role === null) return <span className="text-fg-muted">No run yet</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Avatar author={task.run_role} size="small" />
      {capitalized(task.run_role)} · {hostWords(task.run_host)}
    </span>
  );
};

function columns(open: ReadonlyMap<string, LiveRun>, now: number, withRepo: boolean): Column[] {
  const stateOf = (r: Row) => {
    const run = open.get(String(r['run_id']));
    if (run !== undefined) return runState(run, now);
    if (r['run_id'] === null) return null;
    const outcome = String(r['run_outcome'] ?? 'ended');
    return { status: outcome, words: capitalized(outcome) };
  };
  return [
    { key: 'title', header: 'Task', main: true, truncate: true, cell: entityLink('task', 'id', 'title') },
    { key: 'state', header: 'State', cell: badge('state') },
    { key: 'issue_title', header: 'Issue', truncate: true, cell: entityLink('issue', 'issue_id', 'issue_title'), hideBelow: 'lg' },
    { key: 'feature_name', header: 'Feature branch', truncate: true, cell: entityLink('feature', 'feature_id', 'feature_name'), hideBelow: 'md' },
    ...(withRepo ? [REPO_COLUMN] : []),
    { key: 'run_role', header: 'Latest run', cell: latestRun, hideBelow: 'sm' },
    {
      key: 'run_state',
      header: 'Run state',
      sortValue: (r) => stateOf(r)?.words,
      cell: (r) => {
        const state = stateOf(r);
        return state === null ? MUTED_DASH : <Badge value={state.status}>{state.words}</Badge>;
      },
    },
  ];
}

export function LiveTasks({ tasks, runs, now }: { tasks: LiveTask[]; runs: readonly LiveRun[]; now: number }) {
  const open = new Map(runs.map((run) => [run.id, run]));
  return <DataTable rows={tasks} columns={columns(open, now, tasks.some((task) => task.repo !== null))} filter={false} />;
}

import type { Row } from '../../api/index.ts';
import { DataTable, type Column, authorCell, badge, durationText, endedBadge, modelTokensCell, RUN_COLUMNS, shaCell, TASK_TITLE_COLUMN, time, Loading, Subhead, useRepoRead } from '../../shared/index.ts';

export const CHECK_RUN_COLUMNS: Column[] = [
  TASK_TITLE_COLUMN,
  { key: 'commit_sha', header: 'Commit', cell: shaCell('commit_sha'), hideBelow: 'sm' },
  { key: 'result', header: 'Result', cell: endedBadge('result', 'ended') },
  {
    key: 'failed',
    header: 'Failed',
    cell: (r) => {
      const commands = Array.isArray(r['commands']) ? (r['commands'] as Row[]) : [];
      return `${commands.filter((c) => c['status'] === 'failed').length}/${commands.length}`;
    },
    hideBelow: 'sm',
  },
  { key: 'started_at', header: 'Started', cell: time('started_at') },
];

export const GATE_DECISION_COLUMNS: Column[] = [
  { key: 'created_at', header: 'At', cell: time('created_at') },
  { key: 'author', header: 'Agent', cell: authorCell, hideBelow: 'sm' },
  { key: 'event', header: 'Event', truncate: true },
  { key: 'decision', header: 'Decision', cell: badge('decision') },
  { key: 'reason', header: 'Reason', truncate: 'fill' },
];

const count = (key: string) => (r: Row) => (typeof r[key] === 'number' ? r[key].toLocaleString() : '—');

export const SESSION_MEASURE_COLUMNS: Column[] = [
  { key: 'role', header: 'Role' },
  { key: 'host', header: 'Host', hideBelow: 'sm' },
  { key: 'started_at', header: 'Started', cell: time('started_at') },
  { key: 'runs', header: 'Runs', cell: count('runs') },
  { key: 'unmeasured', header: 'Unmeasured', cell: count('unmeasured'), hideBelow: 'sm' },
  { key: 'tokens', header: 'Tokens', cell: modelTokensCell('tokens') },
];

export const DAY_MEASURE_COLUMNS: Column[] = [
  { key: 'day', header: 'Day' },
  { key: 'runs', header: 'Runs', cell: count('runs') },
  { key: 'unmeasured', header: 'Unmeasured', cell: count('unmeasured'), hideBelow: 'sm' },
  { key: 'tokens', header: 'Tokens', cell: modelTokensCell('tokens') },
  { key: 'duration_ms', header: 'Duration', cell: (r) => durationText(Number(r['duration_ms'] ?? 0)), hideBelow: 'sm' },
];

export function RunsView() {
  const runs = useRepoRead<Row[]>('runs?limit=300');
  const sessions = useRepoRead<Row[]>('run-measures/sessions?limit=300');
  // The day each run falls on in the browser's time zone, as minutes east of UTC.
  const days = useRepoRead<Row[]>(`run-measures/days?tz_offset=${-new Date().getTimezoneOffset()}&limit=300`);
  const checks = useRepoRead<Row[]>('checks?limit=300');
  const guards = useRepoRead<Row[]>('gate-decisions?limit=300');
  return (
    <div className="space-y-8">
      <section>
        <Subhead>Agent Runs</Subhead>
        <Loading q={runs}>{(rows) => <DataTable rows={rows} columns={RUN_COLUMNS} />}</Loading>
      </section>
      <section>
        <Subhead>Per Session</Subhead>
        <Loading q={sessions}>{(rows) => <DataTable rows={rows} columns={SESSION_MEASURE_COLUMNS} />}</Loading>
      </section>
      <section>
        <Subhead>Per Day</Subhead>
        <Loading q={days}>{(rows) => <DataTable rows={rows} columns={DAY_MEASURE_COLUMNS} />}</Loading>
      </section>
      <section>
        <Subhead>Check Runs</Subhead>
        <Loading q={checks}>{(rows) => <DataTable rows={rows} columns={CHECK_RUN_COLUMNS} />}</Loading>
      </section>
      <section>
        <Subhead>Gate Decisions</Subhead>
        <Loading q={guards}>{(rows) => <DataTable rows={rows} columns={GATE_DECISION_COLUMNS} />}</Loading>
      </section>
    </div>
  );
}

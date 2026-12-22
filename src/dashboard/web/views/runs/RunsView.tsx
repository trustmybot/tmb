import { ChecklistIcon, CpuIcon, PersonIcon, PlayIcon, ServerIcon, StackIcon, VerifiedIcon } from '@primer/octicons-react';
import { useMemo } from 'react';
import type { Actor, Row } from '../../api/index.ts';
import {
  applyFilters,
  Avatar,
  Badge,
  type Column,
  DataTable,
  authorCell,
  badge,
  durationText,
  entityLink,
  FilterBar,
  FilteredEmpty,
  type FilterField,
  matchesSearch,
  modelTokensCell,
  runDurationCell,
  runModelCell,
  runTokensCell,
  statusText,
  type TableSort,
  textValues,
  time,
  Loading,
  Subhead,
  unpinned,
  useListPins,
  type PinShape,
  type TablePins,
  useListQuery,
  useRepoRead,
} from '../../shared/index.ts';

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

export type RunKind = 'run' | 'check';

const KIND_NAME: Record<RunKind, string> = { run: 'Agent run', check: 'Check' };

const actorOf = (r: Row) => (r['created_by'] ?? null) as Actor | null;
const roleOf = (actor: Actor | null) => (actor === null ? null : actor.kind === 'agent' ? actor.role : actor.kind);
const hostOf = (actor: Actor | null) => (actor?.kind === 'agent' ? actor.host : null);
const statusOf = (r: Row, resultKey: string) => (r['ended_at'] ? (r[resultKey] ?? 'ended') : 'running');
const isCheck = (r: Row) => r['kind'] === 'check';
const failedCommands = (r: Row) => (Array.isArray(r['commands']) ? (r['commands'] as Row[]) : []).filter((c) => c['status'] === 'failed').length;
const commandCount = (r: Row) => (Array.isArray(r['commands']) ? r['commands'].length : 0);

/** Agent runs and check runs as one list, each with its kind, role, host and status in the same columns. */
export function runsAndChecks(runs: readonly Row[], checks: readonly Row[]): Row[] {
  return [
    ...runs.map((r) => ({ ...r, id: `run:${String(r['id'])}`, kind: 'run', role: r['role'] ?? roleOf(actorOf(r)), host: r['host'] ?? hostOf(actorOf(r)), status: statusOf(r, 'outcome') })),
    ...checks.map((c) => ({ ...c, id: `check:${String(c['id'])}`, kind: 'check', role: roleOf(actorOf(c)), host: hostOf(actorOf(c)), model: null, status: statusOf(c, 'result') })),
  ];
}

const capitalized = (v: string) => {
  const words = statusText(v);
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const RUN_FILTERS: readonly FilterField[] = [
  { key: 'kind', label: 'Kind', icon: StackIcon, values: textValues('kind'), name: (v) => KIND_NAME[v as RunKind] ?? v, order: ['run', 'check'] },
  { key: 'role', label: 'Role', icon: PersonIcon, values: textValues('role'), noneLabel: 'No role' },
  { key: 'outcome', label: 'Outcome', icon: VerifiedIcon, values: textValues('status'), name: capitalized },
  { key: 'model', label: 'Model', icon: CpuIcon, values: textValues('model'), noneLabel: 'No model', appliesTo: (r) => !isCheck(r) },
  { key: 'host', label: 'Host', icon: ServerIcon, values: textValues('host'), noneLabel: 'No host' },
];

export const RUN_DEFAULT_SORT: TableSort = { key: 'started_at', desc: true };

const muted = (v: unknown) => <span className="text-fg-muted">{v === null || v === undefined || v === '' ? '—' : String(v)}</span>;

/** A cell whose column has no meaning for a check run: it runs shell commands, not a model. */
const NOT_APPLICABLE = (
  <span className="text-fg-muted" title="A check run runs shell commands, not a model">
    not applicable<span className="sr-only"> to a check run</span>
  </span>
);

const modelCell = (r: Row) =>
  r['model'] ? (
    <span className="block max-w-48 truncate text-fg-muted" title={String(runModelCell(r))}>
      {runModelCell(r)}
    </span>
  ) : (
    muted(null)
  );

function KindCell({ kind }: { kind: unknown }) {
  const KindIcon = kind === 'check' ? ChecklistIcon : PlayIcon;
  return (
    <span className="inline-flex items-center gap-1.5 text-fg-muted">
      <KindIcon size={14} aria-hidden="true" />
      {KIND_NAME[kind as RunKind] ?? String(kind)}
    </span>
  );
}

/** The run's status, with why it stopped or, for a check, how many commands failed. */
function OutcomeCell({ row }: { row: Row }) {
  const note =
    isCheck(row)
      ? failedCommands(row) > 0
        ? `${failedCommands(row)} of ${commandCount(row)} failed`
        : null
      : row['stop_cause']
        ? statusText(row['stop_cause'])
        : null;
  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge value={row['status']} />
      {note && <span className="text-xs text-fg-muted">{note}</span>}
    </span>
  );
}

const tokenTotal = (r: Row) => {
  const t = r['tokens'] as { input?: number; output?: number } | null | undefined;
  return typeof t?.input === 'number' && typeof t.output === 'number' ? t.input + t.output : undefined;
};

const durationMs = (r: Row) => {
  const ms = Date.parse(String(r['ended_at'] ?? '')) - Date.parse(String(r['started_at'] ?? ''));
  return Number.isNaN(ms) ? undefined : ms;
};

export const RUN_LIST_COLUMNS: Column[] = [
  { key: 'kind', header: 'Kind', cell: (r) => <KindCell kind={r['kind']} /> },
  {
    key: 'role',
    header: 'Role',
    cell: (r) =>
      r['role'] ? (
        <span className="inline-flex items-center gap-1.5">
          <Avatar author={String(r['role'])} size="small" />
          {String(r['role'])}
        </span>
      ) : (
        muted(null)
      ),
  },
  { key: 'status', header: 'Outcome', cell: (r) => <OutcomeCell row={r} /> },
  { key: 'task_title', header: 'Task', main: true, truncate: true, cell: entityLink('task', 'task_id', 'task_title') },
  { key: 'feature_name', header: 'Feature branch', cell: (r) => <span className="block max-w-40 truncate font-mono text-xs">{entityLink('feature', 'feature_id', 'feature_name')(r)}</span>, hideBelow: '2xl' },
  { key: 'model', header: 'Model', cell: (r) => (isCheck(r) ? NOT_APPLICABLE : modelCell(r)), hideBelow: 'xl' },
  { key: 'host', header: 'Host', cell: (r) => muted(r['host']), hideBelow: '2xl' },
  { key: 'tokens', header: 'Tokens', sortValue: tokenTotal, cell: (r) => (isCheck(r) ? NOT_APPLICABLE : runTokensCell(r)), hideBelow: 'xl' },
  { key: 'duration', header: 'Duration', sortValue: durationMs, cell: runDurationCell, hideBelow: 'lg' },
  { key: 'started_at', header: 'Started', cell: time('started_at') },
];

const matches = (r: Row, needle: string) =>
  matchesSearch(needle, [r['id'], r['task_title'], r['feature_name'], r['model'], r['requested_model'], r['role'], r['host'], r['runner'], r['stop_cause'], r['commit_sha']]);

/** A listed run's id is its kind and its record id, `run:<id>` or `check:<id>`, as runsAndChecks gives it. */
const RUN_PINS: PinShape = {
  refOf: (r) => ({ kind: String(r['kind']), id: String(r['id']).slice(String(r['kind']).length + 1) }),
  rowOf: (pin) => runsAndChecks(pin.kind === 'run' ? [pin.row] : [], pin.kind === 'check' ? [pin.row] : [])[0]!,
  nameOf: (r) => `${KIND_NAME[r['kind'] as RunKind] ?? String(r['kind'])} of ${String(r['task_title'] || r['role'] || 'no task')}, started ${String(r['started_at'] ?? 'at no time')}`,
};

export function RunList({ runs, checks, pins }: { runs: Row[]; checks: Row[]; pins?: TablePins }) {
  const rows = useMemo(() => runsAndChecks(runs, checks), [runs, checks]);
  const query = useListQuery(RUN_FILTERS, RUN_DEFAULT_SORT);
  const searched = rows.filter((r) => matches(r, query.needle));
  const shown = applyFilters(searched, RUN_FILTERS, query.choice);
  const counted = unpinned(shown, pins).length;
  return (
    <div className="space-y-4">
      <FilterBar list={query} rows={searched} searchLabel="Search runs" searchPlaceholder="Search by task, feature branch, model, role or host" />
      <p className="sr-only" aria-live="polite">
        {counted} {counted === 1 ? 'run' : 'runs'}
      </p>
      <DataTable rows={shown} columns={RUN_LIST_COLUMNS} filter={false} sort={query.sort} onSort={query.setSort} pins={pins} empty={<FilteredEmpty list={query} noun="runs" />} />
    </div>
  );
}

export function RunsView() {
  const runs = useRepoRead<Row[]>('runs?limit=300');
  const sessions = useRepoRead<Row[]>('run-measures/sessions?limit=300');
  // The day each run falls on in the browser's time zone, as minutes east of UTC.
  const days = useRepoRead<Row[]>(`run-measures/days?tz_offset=${-new Date().getTimezoneOffset()}&limit=300`);
  const checks = useRepoRead<Row[]>('checks?limit=300');
  const guards = useRepoRead<Row[]>('gate-decisions?limit=300');
  const pins = useListPins('runs', RUN_PINS);
  return (
    <div className="space-y-8">
      <section>
        <Subhead>Agent Runs and Check Runs</Subhead>
        <Loading q={runs}>{(runRows) => <Loading q={checks}>{(checkRows) => <RunList runs={runRows} checks={checkRows} pins={pins} />}</Loading>}</Loading>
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
        <Subhead>Gate Decisions</Subhead>
        <Loading q={guards}>{(rows) => <DataTable rows={rows} columns={GATE_DECISION_COLUMNS} />}</Loading>
      </section>
    </div>
  );
}

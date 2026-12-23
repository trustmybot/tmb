import { ChecklistIcon, CloudIcon, CpuIcon, IterationsIcon, PersonIcon, PlayIcon, ServerIcon, StackIcon, VerifiedIcon, type Icon } from '@primer/octicons-react';
import { useMemo } from 'react';
import type { Actor, FailedRemoteCheck, Row } from '../../api/index.ts';
import {
  amountColumn,
  applyFilters,
  Avatar,
  Badge,
  type Column,
  DataTable,
  authorCell,
  badge,
  durationText,
  endingStatus,
  endingWord,
  entityLink,
  FilterBar,
  FilteredEmpty,
  type FilterField,
  matchesSearch,
  modelTokensCell,
  pullRequestName,
  RemoteLink,
  runAmountCell,
  runDurationCell,
  runModelText,
  runTokensCell,
  runTokenTotal,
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

export type RunKind = 'run' | 'check' | 'remote_check';

const KIND_NAME: Record<RunKind, string> = { run: 'Agent run', check: 'Check', remote_check: 'Remote check' };

const actorOf = (r: Row) => (r['created_by'] ?? null) as Actor | null;
const roleOf = (actor: Actor | null) => (actor === null ? null : actor.kind === 'agent' ? actor.role : actor.kind);
const hostOf = (actor: Actor | null) => (actor?.kind === 'agent' ? actor.host : null);
const statusOf = (r: Row, resultKey: string) => (r['ended_at'] ? (r[resultKey] ?? 'ended') : 'running');
const isCheck = (r: Row) => r['kind'] === 'check';
const isRemoteCheck = (r: Row) => r['kind'] === 'remote_check';
const isLocal = (r: Row) => !isRemoteCheck(r);
const failedCommands = (r: Row) => (Array.isArray(r['commands']) ? (r['commands'] as Row[]) : []).filter((c) => c['status'] === 'failed').length;
const commandCount = (r: Row) => (Array.isArray(r['commands']) ? r['commands'].length : 0);

/**
 * Agent runs, check runs and failed remote checks as one list, each with its kind, role, host and status in the same
 * columns. A remote check is placed by its end, the one time the remote gives, and holds nothing of a run.
 */
export function runsAndChecks(runs: readonly Row[], checks: readonly Row[], remoteChecks: readonly FailedRemoteCheck[] = []): Row[] {
  return [
    ...runs.map((r) => ({ ...r, id: `run:${String(r['id'])}`, kind: 'run', role: r['role'] ?? roleOf(actorOf(r)), host: r['host'] ?? hostOf(actorOf(r)), status: statusOf(r, 'outcome') })),
    ...checks.map((c) => ({ ...c, id: `check:${String(c['id'])}`, kind: 'check', role: roleOf(actorOf(c)), host: hostOf(actorOf(c)), model: null, status: statusOf(c, 'result') })),
    ...remoteChecks.map((c) => ({
      id: `remote_check:${c.id}`,
      kind: 'remote_check',
      task_title: c.name,
      url: c.url,
      pull_request_url: c.pull_request_url,
      ending: c.ending,
      status: endingStatus(c.ending),
      started_at: c.ended_at,
    })),
  ];
}

const capitalized = (v: string) => {
  const words = statusText(v);
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const ENDINGS = ['open', 'merged_red', 'closed', 'fixed', 'rerun'];

export const RUN_FILTERS: readonly FilterField[] = [
  { key: 'kind', label: 'Kind', icon: StackIcon, values: textValues('kind'), name: (v) => KIND_NAME[v as RunKind] ?? v, order: ['run', 'check', 'remote_check'] },
  { key: 'role', label: 'Role', icon: PersonIcon, values: textValues('role'), noneLabel: 'No role', appliesTo: isLocal },
  { key: 'outcome', label: 'Outcome', icon: VerifiedIcon, values: textValues('status'), name: capitalized, appliesTo: isLocal },
  { key: 'ended_as', label: 'Ended as', icon: IterationsIcon, values: textValues('ending'), name: (v) => capitalized(endingWord(v)), noneLabel: capitalized(endingWord(null)), order: ENDINGS, appliesTo: isRemoteCheck },
  { key: 'model', label: 'Model', icon: CpuIcon, values: textValues('model'), noneLabel: 'No model', appliesTo: (r) => !isCheck(r) && isLocal(r) },
  { key: 'host', label: 'Host', icon: ServerIcon, values: textValues('host'), noneLabel: 'No host', appliesTo: isLocal },
];

export const RUN_DEFAULT_SORT: TableSort = { key: 'started_at', desc: true };

const muted = (v: unknown) => <span className="text-fg-muted">{v === null || v === undefined || v === '' ? '—' : String(v)}</span>;

/** A cell whose column has no meaning for a check run, which runs shell commands, not a model: blank, but explained to a screen reader. */
const NOT_APPLICABLE = <span className="sr-only">not applicable to a check run</span>;

const modelCell = (r: Row) => {
  const model = runModelText(r['model'], r['requested_model']);
  if (model === null) return muted(null);
  return (
    <span className="block max-w-48 truncate text-fg-muted" title={model}>
      {model}
    </span>
  );
};

const KIND_ICON: Record<RunKind, Icon> = { run: PlayIcon, check: ChecklistIcon, remote_check: CloudIcon };

function KindCell({ kind }: { kind: unknown }) {
  const KindIcon = KIND_ICON[kind as RunKind] ?? PlayIcon;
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

const durationMs = (r: Row) => {
  const ms = Date.parse(String(r['ended_at'] ?? '')) - Date.parse(String(r['started_at'] ?? ''));
  return Number.isNaN(ms) ? undefined : ms;
};

/** A remote check's name and pull request, each a link to the remote. */
const remoteCheckCell = (r: Row) => (
  <>
    <RemoteLink href={r['url'] as string | null}>{String(r['task_title'])}</RemoteLink>
    <span className="text-fg-muted">
      {' on '}
      <RemoteLink href={String(r['pull_request_url'])}>{pullRequestName(String(r['pull_request_url']))}</RemoteLink>
    </span>
  </>
);

const taskCell = entityLink('task', 'task_id', 'task_title');

/** A column that says nothing of a remote check, which no agent runs: its cell is empty there. */
const localOnly = (column: Column): Column => ({ ...column, cell: (r) => (isRemoteCheck(r) ? null : column.cell!(r)) });

export const RUN_LIST_COLUMNS: Column[] = [
  { key: 'kind', header: 'Kind', cell: (r) => <KindCell kind={r['kind']} /> },
  localOnly({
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
  }),
  { key: 'status', header: 'Outcome', cell: (r) => <OutcomeCell row={r} /> },
  { key: 'task_title', header: 'Task', main: true, truncate: true, cell: (r) => (isRemoteCheck(r) ? remoteCheckCell(r) : taskCell(r)) },
  localOnly({ key: 'feature_name', header: 'Feature branch', cell: (r) => <span className="block max-w-40 truncate font-mono text-xs">{entityLink('feature', 'feature_id', 'feature_name')(r)}</span>, hideBelow: '2xl' }),
  localOnly({ key: 'model', header: 'Model', cell: (r) => (isCheck(r) ? NOT_APPLICABLE : modelCell(r)), hideBelow: 'xl' }),
  localOnly({ key: 'host', header: 'Host', cell: (r) => muted(r['host']), hideBelow: '2xl' }),
  localOnly({ key: 'tokens', header: 'Tokens', sortValue: runTokenTotal, cell: (r) => (isCheck(r) ? NOT_APPLICABLE : runTokensCell(r)), hideBelow: 'xl' }),
  localOnly(amountColumn({ title: "What an agent run's tokens cost at the vendors' list prices", cell: runAmountCell, hideBelow: 'xl' })),
  localOnly({ key: 'duration', header: 'Duration', sortValue: durationMs, cell: runDurationCell, hideBelow: 'lg' }),
  { key: 'started_at', header: 'Started', title: 'When a run started; for a remote check, when it ended', cell: (r) => (isRemoteCheck(r) && r['started_at'] === null ? null : time('started_at')(r)) },
];

const matches = (r: Row, needle: string) =>
  matchesSearch(needle, [r['id'], r['task_title'], r['feature_name'], r['model'], r['requested_model'], r['role'], r['host'], r['runner'], r['stop_cause'], r['commit_sha'], r['pull_request_url']]);

/** A listed run's id is its kind and its record id, `run:<id>` or `check:<id>`, as runsAndChecks gives it. */
const RUN_PINS: PinShape = {
  refOf: (r) => ({ kind: String(r['kind']), id: String(r['id']).slice(String(r['kind']).length + 1) }),
  rowOf: (pin) => runsAndChecks(pin.kind === 'run' ? [pin.row] : [], pin.kind === 'check' ? [pin.row] : [])[0]!,
  canPin: isLocal,
  nameOf: (r) => `${KIND_NAME[r['kind'] as RunKind] ?? String(r['kind'])} of ${String(r['task_title'] || r['role'] || 'no task')}, started ${String(r['started_at'] ?? 'at no time')}`,
};

export function RunList({ runs, checks, remoteChecks, pins }: { runs: Row[]; checks: Row[]; remoteChecks?: FailedRemoteCheck[]; pins?: TablePins }) {
  const rows = useMemo(() => runsAndChecks(runs, checks, remoteChecks), [runs, checks, remoteChecks]);
  const query = useListQuery(RUN_FILTERS, RUN_DEFAULT_SORT);
  const searched = rows.filter((r) => matches(r, query.needle));
  const shown = applyFilters(searched, RUN_FILTERS, query.choice);
  const counted = unpinned(shown, pins).length;
  return (
    <div className="space-y-4">
      <FilterBar list={query} rows={searched} searchLabel="Search runs" searchPlaceholder="Search by task, feature branch, remote check, pull request, model, role or host" />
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
  const remoteChecks = useRepoRead<FailedRemoteCheck[]>('failed-checks?limit=300');
  const guards = useRepoRead<Row[]>('gate-decisions?limit=300');
  const pins = useListPins('runs', RUN_PINS);
  return (
    <div className="space-y-8">
      <section>
        <Subhead>Agent Runs, Check Runs and Failed Remote Checks</Subhead>
        <Loading q={runs}>
          {(runRows) => (
            <Loading q={checks}>
              {(checkRows) => <Loading q={remoteChecks}>{(remoteRows) => <RunList runs={runRows} checks={checkRows} remoteChecks={remoteRows} pins={pins} />}</Loading>}
            </Loading>
          )}
        </Loading>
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

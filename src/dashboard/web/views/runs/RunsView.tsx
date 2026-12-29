import { CalendarIcon, ChecklistIcon, CloudIcon, IterationsIcon, PersonIcon, PlayIcon, ServerIcon, StackIcon, StopIcon, VerifiedIcon, type Icon } from '@primer/octicons-react';
import { type ReactNode, useMemo } from 'react';
import { type Actor, type FailedRemoteCheck, type InsightFilterOptions, type Intent, type LinkedTask, type NamedSession, type Row, type RunListPage, type RunTotals, useApiPages, type WorkDelivery } from '../../api/index.ts';
import { browserTzOffset, Button } from '../../ui/index.ts';
import {
  amountColumn,
  AppName,
  type Author,
  AuthorCell,
  Badge,
  BILLING_FIELD,
  capitalized,
  type Column,
  DataTable,
  authorCell,
  authorName,
  badge,
  durationText,
  endingStatus,
  endingWord,
  entityLink,
  fieldParams,
  FilterBar,
  type FilterChoice,
  FilteredEmpty,
  type FilterField,
  type FilterPair,
  intentField,
  MODEL_FIELDS,
  namedAuthor,
  plannerColumn,
  ModelMenu,
  type ModelOptionsRead,
  modelTokensCell,
  NO_MODEL_CELL,
  MayComeFrom,
  RanOn,
  RemoteLink,
  readChoice,
  repoRead,
  ReviewedDelivery,
  runAmountCell,
  recorderOf,
  runAuthor,
  runDurationCell,
  runModelText,
  runTokensCell,
  runTokenTotal,
  SessionName,
  sessionText,
  statusText,
  type TableSort,
  textValues,
  timeRangeField,
  time,
  Loading,
  Subhead,
  useChosenRepo,
  useDropExcluded,
  useListPins,
  type PinShape,
  type TablePins,
  type ListQuery,
  useListParams,
  useListQuery,
  useRepoFilter,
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

const sessionIn = (r: Row) => r as unknown as NamedSession;

export const SESSION_MEASURE_COLUMNS: Column[] = [
  { key: 'session', header: 'Session', sortValue: (r) => sessionText(sessionIn(r)), cell: (r) => <SessionName session={sessionIn(r)} /> },
  { key: 'role', header: 'Role' },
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

const KIND_PLURAL: Record<RunKind, string> = { run: 'agent runs', check: 'check runs', remote_check: 'remote checks' };

const KINDS = Object.keys(KIND_NAME) as RunKind[];

/** The columns each kind of row can fill; a column shows while the Kind filter leaves a kind that fills it. */
export const KIND_COLUMNS: Record<RunKind, readonly string[]> = {
  run: ['kind', 'role', 'status', 'task_title', 'planner', 'model', 'host', 'tokens', 'amount', 'duration', 'started_at'],
  check: ['kind', 'status', 'task_title', 'planner', 'host', 'duration', 'started_at'],
  remote_check: ['kind', 'status', 'task_title', 'started_at'],
};

/** The kinds the Kind filter leaves: every kind when it names none this page knows. */
export function kindsShown(choice: FilterChoice): RunKind[] {
  const chosen = KINDS.filter((kind) => choice['kind']?.includes(kind));
  return chosen.length === 0 ? KINDS : chosen;
}

const fillsAny = (kinds: readonly RunKind[], column: string) => kinds.some((kind) => KIND_COLUMNS[kind].includes(column));

export const columnsFor = (kinds: readonly RunKind[]): Column[] => RUN_LIST_COLUMNS.filter((column) => fillsAny(kinds, column.key));

/** Why the Model menu is off, in words: the kinds shown have no model; undefined when one has. */
function noModelReason(kinds: readonly RunKind[]): string | undefined {
  if (fillsAny(kinds, 'model')) return undefined;
  return `${capitalized(kinds.map((kind) => KIND_PLURAL[kind]).join(' and '))} have no model`;
}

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
      pull_request_id: c.pull_request_id,
      pull_request_url: c.pull_request_url,
      ran_on: c.ran_on,
      branch: c.branch,
      head_commit: c.head_commit,
      commit_url: c.commit_url,
      may_come_from: c.may_come_from,
      ending: c.ending,
      status: endingStatus(c.ending),
      started_at: c.ended_at,
    })),
  ];
}

const ENDINGS = ['open', 'merged_red', 'closed', 'fixed', 'rerun'];

/** The Model menu's fields, whose choice the runs' read has already applied: a choice here leaves out the checks, which have no model. */
const RUN_MODEL_FIELDS: readonly FilterField[] = MODEL_FIELDS.map((field) => ({ ...field, filteredByRead: true, appliesTo: (r) => !isCheck(r) && isLocal(r) }));

const runFilters = (intents: readonly Intent[]): readonly FilterField[] => [
  { key: 'kind', label: 'Kind', icon: StackIcon, values: textValues('kind'), multi: 'any', name: (v) => KIND_NAME[v as RunKind] ?? v, order: ['run', 'check', 'remote_check'] },
  { key: 'role', label: 'Role', icon: PersonIcon, values: textValues('role'), name: authorName, noneLabel: 'No role', appliesTo: isLocal },
  { key: 'outcome', label: 'Status', icon: VerifiedIcon, values: textValues('status'), name: capitalized, appliesTo: isLocal },
  { key: 'ended_as', label: 'Ended as', icon: IterationsIcon, values: textValues('ending'), name: (v) => capitalized(endingWord(v)), noneLabel: capitalized(endingWord(null)), order: ENDINGS, appliesTo: isRemoteCheck },
  ...RUN_MODEL_FIELDS,
  { key: 'host', label: 'Host', icon: ServerIcon, values: textValues('host'), noneLabel: 'No host', appliesTo: isLocal },
  BILLING_FIELD,
  { ...intentField(intents), filteredByRead: true },
  { key: 'stop_cause', label: 'Stop cause', icon: StopIcon, values: textValues('stop_cause'), name: capitalized, chipOnly: true, filteredByRead: true },
  timeRangeField({ key: 'started', label: 'Started', icon: CalendarIcon, filteredByRead: true }, (r) => (typeof r['started_at'] === 'string' ? r['started_at'] : null)),
];

export const RUN_FILTERS = runFilters([]);

/** The filters a reader narrows together: who ran it and where. Status and Ended as stay apart, since no row holds both. */
export const RUN_FILTER_PAIRS: readonly FilterPair[] = [['role', 'host']];

/** The filters whose choice narrows what the Model menu counts. */
const OPTION_FIELDS = RUN_FILTERS.filter(({ key }) => key === 'role' || key === 'billing' || key === 'intent' || MODEL_FIELDS.some((field) => field.key === key));

export const RUN_DEFAULT_SORT: TableSort = { key: 'started_at', desc: true };

const NO_OPTIONS: ModelOptionsRead = { isPlaceholderData: false };

/** What the Model menu offers for `filters`, over every day. */
const useRunModelOptions = (filters: FilterChoice) =>
  useRepoRead<InsightFilterOptions>(withParams(`insights/filters?days=all&tz_offset=${browserTzOffset()}`, fieldParams(OPTION_FIELDS, filters)), { keepPrevious: true });

const muted = (v: unknown) => <span className="text-fg-muted">{v === null || v === undefined || v === '' ? '—' : String(v)}</span>;

/** A cell whose column has no meaning for a check run, which runs shell commands, not a model: blank, but explained to a screen reader. */
const NOT_APPLICABLE = <span className="sr-only">not applicable to a check run</span>;

const modelCell = (r: Row) => {
  const model = runModelText(r);
  if (model === null) return NO_MODEL_CELL;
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
function StatusCell({ row }: { row: Row }) {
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

/** A remote check's name, a link to the remote, where it ran (RanOn), and the tasks it may come from. */
const remoteCheckCell = (r: Row) => (
  <>
    <RemoteLink href={r['url'] as string | null}>{String(r['task_title'])}</RemoteLink>
    <span className="text-fg-muted">
      {' on '}
      <RanOn check={r as unknown as FailedRemoteCheck} />
    </span>
    <div className="mt-1 max-w-md text-xs whitespace-normal empty:hidden">
      <MayComeFrom tasks={r['may_come_from'] as LinkedTask[]} />
    </div>
  </>
);

const taskCell = entityLink('task', 'task_id', 'task_title');

/** A column that says nothing of a remote check, which no agent runs: its cell is empty there. */
const localOnly = (column: Column): Column => ({ ...column, cell: (r) => (isRemoteCheck(r) ? null : column.cell!(r)) });

/** Who ran the row; null when it names no one. A check's maker is who recorded it. */
function whoRan(r: Row): Author | null {
  if (!r['role']) return null;
  if (!isCheck(r)) return runAuthor(r);
  return hostOf(actorOf(r)) === null ? namedAuthor(String(r['role'])) : recorderOf(r);
}

export const RUN_LIST_COLUMNS: Column[] = [
  { key: 'kind', header: 'Kind', cell: (r) => <KindCell kind={r['kind']} /> },
  localOnly({
    key: 'role',
    header: 'Role',
    cell: (r) => <AuthorCell author={whoRan(r)} />,
  }),
  { key: 'status', header: 'Status', cell: (r) => <StatusCell row={r} /> },
  { key: 'task_title', header: 'Task', main: true, truncate: true, cell: (r) => (isRemoteCheck(r) ? remoteCheckCell(r) : r['delivery'] ? <ReviewedDelivery delivery={r['delivery'] as WorkDelivery} /> : taskCell(r)) },
  localOnly(plannerColumn('lg')),
  localOnly({ key: 'model', header: 'Model', cell: (r) => (isCheck(r) ? NOT_APPLICABLE : modelCell(r)), hideBelow: 'monitor' }),
  localOnly({ key: 'host', header: 'Host', cell: (r) => (r['host'] ? <AppName host={String(r['host'])} /> : muted(null)), hideBelow: '3xl' }),
  localOnly({ key: 'tokens', header: 'Tokens', sortValue: runTokenTotal, cell: (r) => (isCheck(r) ? NOT_APPLICABLE : runTokensCell(r)), hideBelow: 'xl' }),
  localOnly(amountColumn({ title: "What an agent run's tokens cost at the vendors' list prices", cell: (r) => (isCheck(r) ? NOT_APPLICABLE : runAmountCell(r)), hideBelow: 'desktop' })),
  localOnly({ key: 'duration', header: 'Duration', sortValue: durationMs, cell: runDurationCell, hideBelow: '3xl' }),
  { key: 'started_at', header: 'Started', title: 'When a run started; for a remote check, when it ended', cell: (r) => (isRemoteCheck(r) && r['started_at'] === null ? null : time('started_at')(r)) },
];

/** A row the list's or the pins' read answers, in the list's own shape. */
const listedRow = (entry: RunListPage['rows'][number]): Row =>
  (entry.kind === 'remote_check' ? runsAndChecks([], [], [entry.row]) : entry.kind === 'run' ? runsAndChecks([entry.row], []) : runsAndChecks([], [entry.row]))[0]!;

/** A listed run's id is its kind and its record id, `run:<id>` or `check:<id>`, as runsAndChecks gives it. */
const RUN_PINS: PinShape = {
  refOf: (r) => ({ kind: String(r['kind']), id: String(r['id']).slice(String(r['kind']).length + 1) }),
  rowOf: (pin) => listedRow({ kind: pin.kind === 'check' ? 'check' : 'run', row: pin.row }),
  canPin: isLocal,
  nameOf: (r) => `${KIND_NAME[r['kind'] as RunKind] ?? String(r['kind'])} of ${String(r['task_title'] || authorName(String(r['role'] ?? '')) || 'no task')}, started ${String(r['started_at'] ?? 'at no time')}`,
};

/** The most rows Per Session and Per Day answer, the server's own cap. */
const MEASURE_LIMIT = 1000;
/** The most gate decisions their read answers. */
const GATE_LIMIT = 300;

/** Says that a list is cut at its limit, how many rows it has in all and what the filters can reach; nothing for a whole list. */
function CutNote({ total, limit, noun, filteredFirst }: { total: number; limit: number; noun: string; filteredFirst: boolean }) {
  if (total <= limit) return null;
  const shown = limit.toLocaleString();
  return (
    <p data-cut-list className="text-sm text-fg-muted">
      Shown: the newest {shown} of {total.toLocaleString()} {noun}. The filters narrow {filteredFirst ? 'the list and reach the older ones too' : `only these ${shown}`}.
    </p>
  );
}

/** The address's sort, or newest first when it names a column the kinds shown do not have. */
const sortInForce = ({ choice, sort }: ListQuery): TableSort => (columnsFor(kindsShown(choice)).some((column) => column.key === sort.key) ? sort : RUN_DEFAULT_SORT);

/** The server sorts over the whole record, so a header here only says which way: the rows keep the order they came in. */
function inOrderOf(rows: readonly Row[], columns: readonly Column[], { desc }: TableSort): Column[] {
  const place = new Map(rows.map((row, at) => [row, at]));
  const direction = desc ? -1 : 1;
  return columns.map((column) => ({ ...column, compare: (a, b) => direction * (place.get(a)! - place.get(b)!) }));
}

/**
 * The runs, check runs and failed remote checks in one list, as the server filtered, searched and sorted them:
 * `pages` are those read so far, and `onMore` reads the next one, left out once every matching row shows.
 * `useModelOptions` reads what the Model menu offers for the filters it is given.
 */
export function RunList({ pages, onMore, loadingMore = false, pins, useModelOptions = () => NO_OPTIONS }: { pages: readonly RunListPage[]; onMore?: () => void; loadingMore?: boolean; pins?: TablePins; useModelOptions?: (filters: FilterChoice) => ModelOptionsRead }) {
  const { matching, total, offered, intents } = pages.at(-1)!;
  const fields = useMemo(() => runFilters(intents), [intents]);
  const query = useListQuery(fields, RUN_DEFAULT_SORT);
  const kinds = kindsShown(query.choice);
  const sort = sortInForce(query);
  // A run that starts between two reads moves the later rows down by one, so the next page can begin with a row already shown.
  const rows = useMemo(() => [...new Map(pages.flatMap((page) => page.rows).map((entry) => [`${entry.kind}:${String(entry.row.id)}`, listedRow(entry)])).values()], [pages]);
  const offeredRows = useMemo(() => offered.flatMap(({ count, ...values }) => Array<Row>(count).fill(values)), [offered]);
  const columns = inOrderOf(rows, columnsFor(kinds), sort);
  const modelMenu = <ModelMenu filters={query.choice} useOptions={useModelOptions} onApply={query.setChoices} disabledReason={noModelReason(kinds)} />;
  return (
    <div className="space-y-4">
      <FilterBar list={query} rows={offeredRows} searchLabel="Search runs" searchPlaceholder="Search by task, remote check, pull request, model, role or host" overflow={{ fields: RUN_MODEL_FIELDS, menu: modelMenu }} pairs={RUN_FILTER_PAIRS} />
      <p data-list-count aria-live="polite" className="text-sm text-fg-muted">
        Showing {rows.length.toLocaleString()} of {matching.toLocaleString()} matching, {total.toLocaleString()} in all
      </p>
      <DataTable rows={rows} columns={columns} filter={false} compact sort={sort} onSort={query.setSort} pins={pins} empty={<FilteredEmpty list={query} noun="runs" />} />
      {onMore && (
        <div className="flex justify-center">
          <Button data-show-more="" onClick={onMore} disabled={loadingMore}>
            Show more
          </Button>
        </div>
      )}
    </div>
  );
}

/** The runs per day, saying above the table when its limit cuts it. */
export function DayList({ rows, total = rows.length, empty }: { rows: Row[]; total?: number; empty?: ReactNode }) {
  return (
    <>
      <CutNote total={total} limit={MEASURE_LIMIT} noun="days" filteredFirst />
      <DataTable rows={rows} columns={DAY_MEASURE_COLUMNS} empty={empty} />
    </>
  );
}

const withParams = (path: string, params: Array<[string, string]>) => (params.length === 0 ? path : `${path}${path.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`);

/** Mounted afresh for each repo, so that the rows kept while a filter's read loads are never another repo's. */
export function RunsView() {
  return <RunsPage key={useChosenRepo()} />;
}

function RunsPage() {
  const params = useListParams();
  const filters = useMemo(() => readChoice(params, RUN_FILTERS), [params]);
  const tzOffset = browserTzOffset();
  const options = useRunModelOptions(filters);
  useDropExcluded(filters, options);
  const intents = options.data?.intents;
  const fields = useMemo(() => runFilters(intents ?? []), [intents]);
  const query = useListQuery(fields, RUN_DEFAULT_SORT);
  const search: Array<[string, string]> = query.needle ? [['q', query.needle]] : [];
  const everyFilter = [...fieldParams(RUN_FILTERS, filters), ...search];
  const { chosen: repo, ready } = useRepoFilter();
  const sort = sortInForce(query);
  const inZone: Array<[string, string]> = [...everyFilter, ['tz_offset', String(tzOffset)]];
  const list = useApiPages<RunListPage>(repoRead(withParams(`run-list?sort=${sort.key}&order=${sort.desc ? 'desc' : 'asc'}`, inZone), repo), { enabled: ready });
  const sessions = useRepoRead<Row[]>(withParams(`run-measures/sessions?limit=${MEASURE_LIMIT}`, inZone), { keepPrevious: true });
  const days = useRepoRead<Row[]>(withParams(`run-measures/days?tz_offset=${tzOffset}&limit=${MEASURE_LIMIT}`, everyFilter), { keepPrevious: true });
  const guards = useRepoRead<Row[]>(`gate-decisions?limit=${GATE_LIMIT}`);
  const totals = useRepoRead<RunTotals>(withParams(`run-totals?tz_offset=${tzOffset}`, everyFilter), { keepPrevious: true }).data;
  const pins = useListPins('runs', RUN_PINS);
  const noneMatch = (rows: Row[], noun: string) => (rows.length === 0 && query.active ? <FilteredEmpty list={query} noun={noun} /> : undefined);
  return (
    <div className="space-y-8">
      <section>
        <Subhead>Agent Runs, Check Runs and Failed Remote Checks</Subhead>
        <Loading q={list}>
          {({ pages }) => <RunList pages={pages} onMore={list.hasNextPage ? () => void list.fetchNextPage() : undefined} loadingMore={list.isFetchingNextPage || list.isPlaceholderData} pins={pins} useModelOptions={useRunModelOptions} />}
        </Loading>
      </section>
      <section>
        <Subhead data-tour="per-session">Per Session</Subhead>
        {totals && <CutNote total={totals.sessions} limit={MEASURE_LIMIT} noun="sessions" filteredFirst />}
        <Loading q={sessions}>{(rows) => <DataTable rows={rows} columns={SESSION_MEASURE_COLUMNS} empty={noneMatch(rows, 'sessions')} />}</Loading>
      </section>
      <section>
        <Subhead>Per Day</Subhead>
        <Loading q={days}>{(rows) => <DayList rows={rows} total={totals?.days} empty={noneMatch(rows, 'agent runs')} />}</Loading>
      </section>
      <section>
        <Subhead data-tour="gate-decisions">Gate Decisions</Subhead>
        {totals && <CutNote total={totals.gateDecisions} limit={GATE_LIMIT} noun="gate decisions" filteredFirst={false} />}
        <Loading q={guards}>{(rows) => <DataTable rows={rows} columns={GATE_DECISION_COLUMNS} />}</Loading>
      </section>
    </div>
  );
}

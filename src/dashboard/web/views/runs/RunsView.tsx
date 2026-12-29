import { CalendarIcon, IterationsIcon, PersonIcon, ServerIcon, StackIcon, StopIcon, VerifiedIcon } from '@primer/octicons-react';
import { type ReactNode, useMemo } from 'react';
import { type InsightFilterOptions, type Intent, type NamedSession, type PinChange, type Row, type RunListPage, type RunTotals, useApiPages } from '../../api/index.ts';
import {
  authorCell,
  authorName,
  badge,
  BILLING_FIELD,
  billingMark,
  capitalized,
  type Changing,
  type Column,
  DataTable,
  durationText,
  endingWord,
  fieldParams,
  type FilterChoice,
  FilteredEmpty,
  type FilterField,
  type FilterWheels,
  goQuery,
  intentField,
  ListHeader,
  type ListQuery,
  ListRows,
  Loading,
  MODEL_FIELDS,
  type ModelOptionsRead,
  modelTokensCell,
  paramValues,
  type PinnedRows,
  type PinnedShape,
  readChoice,
  repoRead,
  SessionName,
  sessionText,
  type SortChoice,
  Subhead,
  type TabField,
  tabCounts,
  type TableSort,
  textValues,
  time,
  timeRangeField,
  unpinned,
  useChosenRepo,
  useDropExcluded,
  useKeptPlaces,
  useListParams,
  useListQuery,
  usePinChanging,
  usePinnedRows,
  usePinSelecting,
  useRepoFilter,
  useRepoRead,
} from '../../shared/index.ts';
import { browserTzOffset, Button } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { endingMark, hostMark, roleMark, statusMark } from './filterMarks.tsx';
import { isAgentRun, isRemoteCheck, listedRow, type RunKind, runRow } from './runRow.tsx';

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

/** What the page calls the rows of each kind, in running text. */
const KIND_PLURAL: Record<RunKind, string> = { run: 'agent runs', check: 'check runs', remote_check: 'remote checks' };

const KINDS = Object.keys(KIND_PLURAL) as RunKind[];

const ALL_KINDS = 'all';
const TAB_NAME: Readonly<Record<string, string>> = { [ALL_KINDS]: 'All', run: 'Agent runs', check: 'Checks', remote_check: 'Remote checks' };

/** The tabs a row is under. An address that names several kinds opens All, which holds them. */
export const RUN_TABS: TabField = {
  key: 'kind',
  label: 'Kind',
  icon: StackIcon,
  values: (r) => [ALL_KINDS, ...textValues('kind')(r)],
  name: (v) => TAB_NAME[v] ?? v,
  order: [ALL_KINDS, 'run', 'check', 'remote_check'],
  defaults: [ALL_KINDS],
  all: ALL_KINDS,
};

const tabOf = (choice: FilterChoice) => choice[RUN_TABS.key]![0]!;

const kindsUnder = (tab: string): readonly RunKind[] => (tab === ALL_KINDS ? KINDS : [tab as RunKind]);

/** What each kind of row can be sorted by: a sort is offered while the tab holds a kind with a value for it. */
const KIND_SORTS: Record<RunKind, readonly string[]> = {
  run: ['kind', 'role', 'status', 'task_title', 'planner', 'model', 'host', 'tokens', 'amount', 'duration', 'started_at'],
  check: ['kind', 'status', 'task_title', 'planner', 'host', 'duration', 'started_at'],
  remote_check: ['kind', 'status', 'task_title', 'started_at'],
};

const fillsAny = (kinds: readonly RunKind[], key: string) => kinds.some((kind) => KIND_SORTS[kind].includes(key));

/** Why the Model menu is off, in words: the kinds shown have no model; undefined when one has. */
const noModelReason = (kinds: readonly RunKind[]): string | undefined => (fillsAny(kinds, 'model') ? undefined : `${capitalized(kinds.map((kind) => KIND_PLURAL[kind]).join(' and '))} have no model`);

export const RUN_DEFAULT_SORT: TableSort = { key: 'started_at', desc: true };

const NEWEST_FIRST: SortChoice = { name: 'Newest first', sort: RUN_DEFAULT_SORT };

const OTHER_SORTS: readonly SortChoice[] = [
  { name: 'Oldest first', sort: { key: 'started_at', desc: false } },
  { name: 'Task name', sort: { key: 'task_title', desc: false } },
  { name: 'Kind', sort: { key: 'kind', desc: false } },
  { name: 'Role', sort: { key: 'role', desc: false } },
  { name: 'Status', sort: { key: 'status', desc: false } },
  { name: 'Planner', sort: { key: 'planner', desc: false } },
  { name: 'Model', sort: { key: 'model', desc: false } },
  { name: 'Host', sort: { key: 'host', desc: false } },
  { name: 'Most tokens', sort: { key: 'tokens', desc: true } },
  { name: 'Fewest tokens', sort: { key: 'tokens', desc: false } },
  { name: 'Highest amount', sort: { key: 'amount', desc: true } },
  { name: 'Lowest amount', sort: { key: 'amount', desc: false } },
  { name: 'Longest', sort: { key: 'duration', desc: true } },
  { name: 'Shortest', sort: { key: 'duration', desc: false } },
];

/** The Sort menu's choices for the kinds a tab holds, the default first. */
const sortsFor = (kinds: readonly RunKind[]): readonly [SortChoice, ...SortChoice[]] => [NEWEST_FIRST, ...OTHER_SORTS.filter(({ sort }) => fillsAny(kinds, sort.key))];

/** Name a sort an address holds in the direction the menu does not offer. */
const SORT_COLUMNS: readonly Column[] = [
  { key: 'task_title', header: 'Task name' },
  ...['kind', 'role', 'status', 'planner', 'model', 'host'].map((key) => ({ key, header: capitalized(key) })),
];

/** The address's sort, or newest first when it names one the kinds shown have no value for. */
const sortInForce = (kinds: readonly RunKind[], { sort }: ListQuery): TableSort => (fillsAny(kinds, sort.key) ? sort : RUN_DEFAULT_SORT);

const isLocal = (r: Row) => !isRemoteCheck(r);

const ENDINGS = ['open', 'merged_red', 'closed', 'fixed', 'rerun'];

/** The Model menu's fields, whose choice the runs' read has already applied: a choice here leaves out the checks, which have no model. */
const RUN_MODEL_FIELDS: readonly FilterField[] = MODEL_FIELDS.map((field) => ({ ...field, filteredByRead: true, appliesTo: isAgentRun }));

/** The filters, in the order their buttons stand. */
const runFilters = (intents: readonly Intent[]): readonly FilterField[] => [
  { key: 'role', label: 'Role', icon: PersonIcon, values: textValues('role'), name: authorName, noneLabel: 'No role', appliesTo: isLocal, mark: roleMark },
  { key: 'outcome', label: 'Status', icon: VerifiedIcon, values: textValues('status'), name: capitalized, appliesTo: isLocal, mark: statusMark },
  { key: 'ended_as', label: 'Ended as', anyName: 'Any ending', icon: IterationsIcon, values: textValues('ending'), name: (v) => capitalized(endingWord(v)), noneLabel: capitalized(endingWord(null)), order: ENDINGS, appliesTo: isRemoteCheck, mark: endingMark },
  ...RUN_MODEL_FIELDS,
  { key: 'host', label: 'Host', icon: ServerIcon, values: textValues('host'), noneLabel: 'No host', appliesTo: isLocal, mark: hostMark },
  { ...BILLING_FIELD, mark: billingMark },
  { ...intentField(intents), filteredByRead: true },
  { key: 'stop_cause', label: 'Stop cause', icon: StopIcon, values: textValues('stop_cause'), name: capitalized, chipOnly: true, filteredByRead: true },
  timeRangeField({ key: 'started', label: 'Started', icon: CalendarIcon, filteredByRead: true }, (r) => (typeof r['started_at'] === 'string' ? r['started_at'] : null)),
];

export const RUN_FILTERS = runFilters([]);

/** The filters chosen by wheel picker: who ran it and where, how it stands or, for a remote check, how it ended, and its intent. */
export const RUN_FILTER_WHEELS: readonly FilterWheels[] = [{ keys: ['role', 'host'], icon: PersonIcon }, { keys: ['outcome', 'ended_as'], icon: VerifiedIcon }, { keys: ['intent'] }];

/** The filters whose choice narrows what the Model menu counts. */
const OPTION_FIELDS = RUN_FILTERS.filter(({ key }) => key === 'role' || key === 'billing' || key === 'intent' || MODEL_FIELDS.some((field) => field.key === key));

const NO_OPTIONS: ModelOptionsRead = { isPlaceholderData: false };

/** What the Model menu offers for `filters`, over every day. */
const useRunModelOptions = (filters: FilterChoice) =>
  useRepoRead<InsightFilterOptions>(withParams(`insights/filters?days=all&tz_offset=${browserTzOffset()}`, fieldParams(OPTION_FIELDS, filters)), { keepPrevious: true });

/** A listed run's id is its kind and its record id, `run:<id>` or `check:<id>`, as runsAndChecks gives it. */
export const RUN_PINS: PinnedShape = {
  refOf: (r) => ({ kind: String(r['kind']), id: String(r['id']).slice(String(r['kind']).length + 1) }),
  rowOf: (pin) => listedRow({ kind: pin.kind === 'check' ? 'check' : 'run', row: pin.row }),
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

interface RunListProps {
  pages: readonly RunListPage[];
  onMore?: () => void;
  loadingMore?: boolean;
  /** Set while `pages` still answer the filters before those in force. */
  isStale?: boolean;
  pins?: PinnedRows;
  /** Left out, no row can be selected. */
  changing?: Changing<PinChange>;
  useModelOptions?: (filters: FilterChoice) => ModelOptionsRead;
}

/**
 * The runs, check runs and failed remote checks in one list, as the server filtered, searched and sorted them:
 * `pages` are those read so far, and `onMore` reads the next one, left out once every matching row shows.
 * `useModelOptions` reads what the Model menu offers for the filters it is given.
 */
export function RunList({ pages, onMore, loadingMore = false, isStale = false, pins, changing, useModelOptions = () => NO_OPTIONS }: RunListProps) {
  const { matching, total, offered, intents } = pages.at(-1)!;
  const fields = useMemo(() => runFilters(intents), [intents]);
  const query = useListQuery(fields, RUN_DEFAULT_SORT, RUN_TABS);
  const tab = tabOf(query.choice);
  const kinds = kindsUnder(tab);
  const sort = sortInForce(kinds, query);
  // A run that starts between two reads moves the later rows down by one, so the next page can begin with a row already shown.
  const rows = useMemo(() => [...new Map(pages.flatMap((page) => page.rows).map((entry) => [`${entry.kind}:${String(entry.row.id)}`, listedRow(entry)])).values()], [pages]);
  const offeredRows = useMemo(() => offered.flatMap(({ count, ...values }) => Array<Row>(count).fill(values)), [offered]);
  const tabs = tabCounts(offeredRows, query.narrowing, query.choice, RUN_TABS).map(({ value, name, count }) => ({ value, label: name, count }));
  const chosenRepo = useChosenRepo();
  const view = JSON.stringify([query.choice, query.needle, sort, chosenRepo, isStale]);
  const places = useKeptPlaces({ pinned: pins?.rows ?? [], listed: unpinned(rows, pins) }, rows, view, (changing?.collected.changes.size ?? 0) > 0);
  const selecting = usePinSelecting({ changing, pins, canPin: isLocal, noun: 'run', places, rowOf: runRow });
  return (
    <div className="space-y-4">
      <ListRows
        header={
          <>
            <ListHeader
              list={query}
              filters={fields}
              wheels={RUN_FILTER_WHEELS}
              model={{ useOptions: useModelOptions, disabledReason: noModelReason(kinds) }}
              rows={offeredRows}
              searchLabel="Search runs"
              searchPlaceholder="Search by task, remote check, pull request, model, role or host"
              tabs={<SegmentedControl data-tour="run-tabs" label="Runs by kind" segments={tabs} value={tab} onChange={(next) => goQuery({ [RUN_TABS.key]: paramValues(RUN_TABS, [next]) })} />}
              sort={{ choices: sortsFor(kinds), sort, columns: SORT_COLUMNS }}
              {...selecting.header}
            />
            {selecting.report}
          </>
        }
        {...places}
        rowOf={runRow}
        selection={selecting.selection}
        empty={<FilteredEmpty list={query} noun={tab === ALL_KINDS ? 'runs' : KIND_PLURAL[tab as RunKind]} />}
      />
      <p data-list-count aria-live="polite" className="text-sm text-fg-muted">
        Showing {rows.length.toLocaleString()} of {matching.toLocaleString()} matching, {total.toLocaleString()} in all
      </p>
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
  const query = useListQuery(fields, RUN_DEFAULT_SORT, RUN_TABS);
  const tab = tabOf(query.choice);
  const ofKind: Array<[string, string]> = tab === ALL_KINDS ? [] : [[RUN_TABS.key, tab]];
  const search: Array<[string, string]> = query.needle ? [['q', query.needle]] : [];
  const everyFilter = [...ofKind, ...fieldParams(RUN_FILTERS, filters), ...search];
  const { chosen: repo, ready } = useRepoFilter();
  const sort = sortInForce(kindsUnder(tab), query);
  const inZone: Array<[string, string]> = [...everyFilter, ['tz_offset', String(tzOffset)]];
  const list = useApiPages<RunListPage>(repoRead(withParams(`run-list?sort=${sort.key}&order=${sort.desc ? 'desc' : 'asc'}`, inZone), repo), { enabled: ready });
  const sessions = useRepoRead<Row[]>(withParams(`run-measures/sessions?limit=${MEASURE_LIMIT}`, inZone), { keepPrevious: true });
  const days = useRepoRead<Row[]>(withParams(`run-measures/days?tz_offset=${tzOffset}&limit=${MEASURE_LIMIT}`, everyFilter), { keepPrevious: true });
  const guards = useRepoRead<Row[]>(`gate-decisions?limit=${GATE_LIMIT}`);
  const totals = useRepoRead<RunTotals>(withParams(`run-totals?tz_offset=${tzOffset}`, everyFilter), { keepPrevious: true }).data;
  const pins = usePinnedRows('runs', RUN_PINS);
  const changing = usePinChanging('runs', RUN_PINS);
  // The tab narrows the lists below, which have none of their own, so there it is one more filter to name and clear.
  const narrowed: ListQuery = tab === ALL_KINDS ? query : { ...query, fields: query.narrowing, clearChanges: { ...query.clearChanges, [RUN_TABS.key]: null }, active: true };
  const noneMatch = (rows: Row[], noun: string) => (rows.length === 0 && narrowed.active ? <FilteredEmpty list={narrowed} noun={noun} /> : undefined);
  return (
    <div className="space-y-8">
      <section>
        <Subhead>Agent Runs, Check Runs and Failed Remote Checks</Subhead>
        <Loading q={list}>
          {({ pages }) => <RunList pages={pages} onMore={list.hasNextPage ? () => void list.fetchNextPage() : undefined} loadingMore={list.isFetchingNextPage || list.isPlaceholderData} isStale={list.isPlaceholderData} pins={pins} changing={changing} useModelOptions={useRunModelOptions} />}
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

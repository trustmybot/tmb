import { CalendarIcon, CommentDiscussionIcon, IterationsIcon, PersonIcon, PlayIcon, SearchIcon, ServerIcon, ShieldCheckIcon, StackIcon, StopIcon, VerifiedIcon, XIcon } from '@primer/octicons-react';
import { CircleDollarSign } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { type ConversationMeasures, type GateDecisionPage, type InsightFilterOptions, type Intent, type PinChange, type Row, type RunKind, type RunListPage, type RunTotals, type SessionMeasures, useApiPages } from '../../api/index.ts';
import {
  amountColumn,
  authorCell,
  authorName,
  badge,
  BILLING_FIELD,
  capitalized,
  type Changing,
  type Column,
  type ColumnOf,
  CONVERSATION_MEANING,
  CopyLine,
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
  modelTokenTotal,
  paramValues,
  type PinnedRows,
  type PinnedShape,
  queryHref,
  readChoice,
  repoRead,
  RowFigure,
  SessionName,
  sessionText,
  Sha,
  LoadMoreOnScroll,
  type SortChoice,
  type TabField,
  tabCounts,
  type TableSort,
  TaskAmountNote,
  TaskAmountOrNone,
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
  valueName,
} from '../../shared/index.ts';
import { Blankslate, browserTzOffset, Button, ExpandingSearch } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { endingMark, hostMark, roleMark, statusMark } from './filterMarks.tsx';
import { isAgentRun, isRemoteCheck, listedRow, runRow } from './runRow.tsx';

/** A gate decision's event in plain words by its type ("After agent stop"); the event as it is when it names none. */
export function gateEventWords(event: string): string {
  try {
    const type = (JSON.parse(event) as { type?: unknown } | null)?.type;
    return typeof type === 'string' ? capitalized(type.replaceAll('-', ' ')) : event;
  } catch {
    return event;
  }
}

/** The server sorts the decisions over every page, so the table keeps the order they come in. */
const AS_READ = { compare: () => 0 };

export const GATE_DECISION_COLUMNS: ColumnOf<Row>[] = [
  { key: 'created_at', header: 'At', cell: time('created_at'), ...AS_READ },
  { key: 'author', header: 'Agent', cell: authorCell, hideBelow: 'sm', ...AS_READ },
  { key: 'event', header: 'Event', truncate: true, cell: (r) => gateEventWords(String(r['event'])), ...AS_READ },
  { key: 'decision', header: 'Decision', cell: badge('decision'), ...AS_READ },
  { key: 'reason', header: 'Reason', truncate: 'fill', ...AS_READ },
];

const count = (key: string) => (r: Row) => (typeof r[key] === 'number' ? r[key].toLocaleString() : '—');

type Figures = Pick<SessionMeasures, 'runs' | 'unmeasured' | 'tokens' | 'amount'>;
export type DayMeasures = Figures & { day: string; duration_ms: number };

const figureColumns = (unmeasuredHiddenBelow: Column['hideBelow']): readonly ColumnOf<Figures>[] => [
  { key: 'runs', header: 'Runs', align: 'end', cell: count('runs') },
  { key: 'unmeasured', header: 'Unmeasured', align: 'end', cell: count('unmeasured'), hideBelow: unmeasuredHiddenBelow },
  { key: 'tokens', header: 'Tokens', align: 'end', sortValue: modelTokenTotal('tokens'), emptyLast: true, cell: modelTokensCell('tokens') },
];

const AMOUNT_COLUMN: ReturnType<typeof amountColumn> = amountColumn({
  title: "What the same tokens as under Tokens come to at the vendors' list prices, per currency",
  cell: (r) => (
    // A long table keeps the widths of its first rows, so without a width of its own the column could cut the start of a later amount or its note off.
    <span className="flex min-w-40 flex-col items-end">
      <RowFigure of={AMOUNT_COLUMN} icon={CircleDollarSign}>
        <TaskAmountOrNone amount={(r as unknown as SessionMeasures).amount} bare />
      </RowFigure>
      <TaskAmountNote amount={(r as unknown as SessionMeasures).amount} />
    </span>
  ),
});

const conversationIn = (r: Row) => r as unknown as ConversationMeasures;

export const CONVERSATION_MEASURE_COLUMNS: ColumnOf<ConversationMeasures>[] = [
  { key: 'conversation', header: 'Conversation', title: CONVERSATION_MEANING, sortValue: (r) => sessionText(conversationIn(r)), cell: (r) => <SessionName session={conversationIn(r)} /> },
  { key: 'started_at', header: 'Started', title: 'When its first session started', cell: time('started_at'), hideBelow: '2xl' },
  { key: 'last_event_at', header: 'Last event', title: 'The newest event of any of its sessions', cell: time('last_event_at') },
  { key: 'sessions', header: 'Sessions', align: 'end', title: 'How many sessions its app kept of it', sortValue: (r) => conversationIn(r).sessions.length, cell: (r) => conversationIn(r).sessions.length.toLocaleString() },
  ...figureColumns('desktop'),
  AMOUNT_COLUMN,
];

const SESSION_MEASURE_COLUMNS: ColumnOf<SessionMeasures>[] = [
  {
    key: 'host_session_id',
    header: 'Session',
    title: "The app's own id of the session",
    cell: (r) => {
      const id = String(r['host_session_id']);
      return (
        <CopyLine value={id} label={`Copy session id ${id}`}>
          <Sha sha={id} />
        </CopyLine>
      );
    },
  },
  { key: 'started_at', header: 'Started', cell: time('started_at') },
  { key: 'ended_at', header: 'Ended', cell: (r) => (r['ended_at'] === null ? 'open' : time('ended_at')(r)) },
  ...figureColumns('sm'),
  AMOUNT_COLUMN,
];

/** The sessions of a conversation, under its row. */
const CONVERSATION_SESSIONS = {
  idOf: (r: Row) => conversationIn(r).id,
  label: (r: Row) => `Sessions of ${sessionText(conversationIn(r))}`,
  render: (r: Row) => <DataTable filter={false} compact rows={conversationIn(r).sessions} columns={SESSION_MEASURE_COLUMNS} />,
};

export const DAY_MEASURE_COLUMNS: ColumnOf<DayMeasures>[] = [
  { key: 'day', header: 'Day' },
  ...figureColumns('sm'),
  { key: 'duration_ms', header: 'Duration', align: 'end', cell: (r) => durationText(Number(r['duration_ms'] ?? 0)), hideBelow: 'sm' },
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

const ENDINGS = ['open', 'merged_red', 'closed', 'gone', 'fixed', 'rerun'];

/** The Model menu's fields, whose choice the runs' read has already applied: a choice here leaves out the checks, which have no model. */
const RUN_MODEL_FIELDS: readonly FilterField[] = MODEL_FIELDS.map((field) => ({ ...field, filteredByRead: true, appliesTo: isAgentRun }));

/** The filters, in the order their buttons stand. */
const runFilters = (intents: readonly Intent[]): readonly FilterField[] => [
  { key: 'role', label: 'Role', icon: PersonIcon, values: textValues('role'), name: authorName, noneLabel: 'No role', appliesTo: isLocal, mark: roleMark },
  { key: 'outcome', label: 'Status', icon: VerifiedIcon, values: textValues('status'), name: capitalized, appliesTo: isLocal, mark: statusMark },
  { key: 'ended_as', label: 'Ended as', anyName: 'Any ending', icon: IterationsIcon, values: textValues('ending'), name: (v) => capitalized(endingWord(v)), noneLabel: capitalized(endingWord(null)), order: ENDINGS, appliesTo: isRemoteCheck, mark: endingMark },
  ...RUN_MODEL_FIELDS,
  { key: 'host', label: 'Host', icon: ServerIcon, values: textValues('host'), noneLabel: 'No host', appliesTo: isLocal, mark: hostMark },
  BILLING_FIELD,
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

/** The most rows Conversations and Days answer, the server's own cap. */
const MEASURE_LIMIT = 1000;

/** Says that a list is cut at its limit, how many rows it has in all and that the filters reach the rest; nothing for a whole list. */
function CutNote({ total, limit, noun, first = 'newest' }: { total: number; limit: number; noun: string; first?: string }) {
  if (total <= limit) return null;
  return (
    <p data-cut-list className="text-sm text-fg-muted">
      Shown: the {first} {limit.toLocaleString()} of {total.toLocaleString()} {noun}. The filters narrow the list and reach the older ones too.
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
  const { matching, offered, intents } = pages.at(-1)!;
  const fields = useMemo(() => runFilters(intents), [intents]);
  const query = useListQuery(fields, RUN_DEFAULT_SORT, RUN_TABS);
  const tab = tabOf(query.choice);
  const kinds = kindsUnder(tab);
  const sort = sortInForce(kinds, query);
  // A run that starts between two reads moves the later rows down by one, so the next page can begin with a row already shown.
  const rows = useMemo(() => [...new Map(pages.flatMap((page) => page.rows).map((entry) => [`${entry.kind}:${String(entry.row.id)}`, listedRow(entry)])).values()], [pages]);
  const offeredRows = useMemo(() => offered.flatMap(({ count, ...values }) => Array<Row>(count).fill(values)), [offered]);
  const tabs = tabCounts(offeredRows, query.narrowing, query.choice, RUN_TABS).map(({ value, name, count }) => ({ value, label: name, count }));
  const noun = tab === ALL_KINDS ? 'runs' : KIND_PLURAL[tab as RunKind];
  const chosenRepo = useChosenRepo();
  const view = JSON.stringify([query.choice, query.needle, sort, chosenRepo, isStale]);
  const places = useKeptPlaces({ pinned: pins?.rows ?? [], listed: unpinned(rows, pins) }, rows, view, (changing?.collected.changes.size ?? 0) > 0);
  const selecting = usePinSelecting({ changing, pins, canPin: isLocal, noun: 'run', places, rowOf: runRow });
  return (
    <div className="space-y-4">
      <p className="sr-only" aria-live="polite">
        {matching} {matching === 1 ? noun.replace(/s$/, '') : noun}
      </p>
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
        empty={<FilteredEmpty list={query} noun={noun} />}
      />
      {onMore && <LoadMoreOnScroll onMore={onMore} isLoading={loadingMore} />}
    </div>
  );
}

/** The runs per day, saying above the table when its limit cuts it. */
export function DayList({ rows, total = rows.length, empty }: { rows: DayMeasures[]; total?: number; empty?: ReactNode }) {
  return (
    <>
      <CutNote total={total} limit={MEASURE_LIMIT} noun="days" />
      <DataTable stickyHead rows={rows} columns={DAY_MEASURE_COLUMNS} empty={empty} />
    </>
  );
}

const withParams = (path: string, params: Array<[string, string]>) => (params.length === 0 ? path : `${path}${path.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`);

/** Mounted afresh for each repo, so that the rows kept while a filter's read loads are never another repo's. */
export function RunsView() {
  return <RunsPage key={useChosenRepo()} />;
}

/** The page's lists, one shown at a time under its tab. */
const LISTS = [
  { value: 'runs', label: 'Runs', icon: PlayIcon },
  { value: 'conversations', label: 'Conversations', icon: CommentDiscussionIcon },
  { value: 'days', label: 'Days', icon: CalendarIcon },
  { value: 'gates', label: 'Gate Decisions', icon: ShieldCheckIcon },
] as const;

type RunsPageList = (typeof LISTS)[number]['value'];

const LIST_PARAM = 'list';

/** The lists an address may still open by an earlier name. */
const EARLIER_NAMES: Readonly<Record<string, RunsPageList>> = { sessions: 'conversations' };

/** The list an address opens, Runs when it names none. */
function listOf(params: URLSearchParams): RunsPageList {
  const asked = params.get(LIST_PARAM) ?? '';
  return LISTS.find(({ value }) => value === asked)?.value ?? (Object.hasOwn(EARLIER_NAMES, asked) ? EARLIER_NAMES[asked]! : 'runs');
}

const LIST_VIEW: Record<RunsPageList, () => ReactNode> = { runs: RunsTab, conversations: ConversationsTab, days: DaysTab, gates: GateDecisionsTab };

function RunsPage() {
  const list = listOf(useListParams());
  const List = LIST_VIEW[list];
  return (
    <div className="space-y-4">
      <SegmentedControl data-tour="run-lists" label="Lists of this page" segments={LISTS} value={list} onChange={(next) => goQuery({ [LIST_PARAM]: next === 'runs' ? null : next })} />
      <List />
    </div>
  );
}

/** What the address asks of the runs: its filters, kind and search, which Runs, Conversations and Days all answer. */
function useAskedRuns() {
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
  const asked: Array<[string, string]> = [...ofKind, ...fieldParams(RUN_FILTERS, filters), ...search, ['tz_offset', String(tzOffset)]];
  // Conversations and Days have no kind tabs, so there the kind is one more filter to name and clear.
  const narrowed: ListQuery = tab === ALL_KINDS ? query : { ...query, fields: query.narrowing, clearChanges: { ...query.clearChanges, [RUN_TABS.key]: null }, active: true };
  return { query, tab, asked, narrowed };
}

function RunsTab() {
  const { query, tab, asked } = useAskedRuns();
  const { chosen: repo, ready } = useRepoFilter();
  const sort = sortInForce(kindsUnder(tab), query);
  const list = useApiPages<RunListPage>(repoRead(withParams(`run-list?sort=${sort.key}&order=${sort.desc ? 'desc' : 'asc'}`, asked), repo), { enabled: ready });
  const pins = usePinnedRows('runs', RUN_PINS);
  const changing = usePinChanging('runs', RUN_PINS);
  return (
    <Loading q={list}>
      {({ pages }) => <RunList pages={pages} onMore={list.hasNextPage ? () => void list.fetchNextPage() : undefined} loadingMore={list.isFetchingNextPage || list.isPlaceholderData} isStale={list.isPlaceholderData} pins={pins} changing={changing} useModelOptions={useRunModelOptions} />}
    </Loading>
  );
}

/** Names the runs' filters, kind and search in force over a list that has no controls for them, and clears them; nothing without any. */
function FiltersInForce({ list }: { list: ListQuery }) {
  if (!list.active) return null;
  const chosen = list.fields.flatMap((field) => (list.choice[field.key] ?? []).map((value) => `${field.label}: ${valueName(field, value)}`));
  const named = list.needle ? [...chosen, `search “${list.search.trim()}”`] : chosen;
  return (
    <div data-filters-in-force="" className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
      <p>Filters in force: {named.join(', ')}</p>
      <Button href={queryHref(list.clearChanges)} size="small" leadingVisual={XIcon} className="no-underline">
        Clear filters
      </Button>
    </div>
  );
}

const useRunTotals = (asked: Array<[string, string]>) => useRepoRead<RunTotals>(withParams('run-totals', asked), { keepPrevious: true }).data;

const noneMatch = (list: ListQuery, rows: readonly unknown[], noun: string) => (rows.length === 0 && list.active ? <FilteredEmpty list={list} noun={noun} /> : undefined);

/** Says how many of the runs no row of Conversations counts, so that the rows and this line add up to every run; nothing without any. */
function InNoConversation({ runs }: { runs: number }) {
  if (runs === 0) return null;
  return (
    <p data-runs-in-no-conversation="" className="text-sm text-fg-muted">
      {runs.toLocaleString()} {runs === 1 ? 'run is' : 'runs are'} in no recorded conversation; the Runs tab lists {runs === 1 ? 'it' : 'them'}.
    </p>
  );
}

const LAST_USED_FIRST: TableSort = { key: 'last_event_at', desc: true };

function ConversationsTab() {
  const [sort, setSort] = useState(LAST_USED_FIRST);
  const { asked, narrowed } = useAskedRuns();
  const conversations = useRepoRead<ConversationMeasures[]>(withParams(`run-measures/conversations?limit=${MEASURE_LIMIT}`, asked), { keepPrevious: true });
  const totals = useRunTotals(asked);
  return (
    <>
      <FiltersInForce list={narrowed} />
      {totals && <CutNote total={totals.conversations} limit={MEASURE_LIMIT} noun="conversations" first="most recently used" />}
      {totals && <InNoConversation runs={totals.runsInNoConversation} />}
      <Loading q={conversations}>{(rows) => <DataTable stickyHead rows={rows} columns={CONVERSATION_MEASURE_COLUMNS} sort={sort} onSort={(next) => setSort(next ?? LAST_USED_FIRST)} detail={CONVERSATION_SESSIONS} empty={noneMatch(narrowed, rows, 'conversations')} />}</Loading>
    </>
  );
}

function DaysTab() {
  const { asked, narrowed } = useAskedRuns();
  const days = useRepoRead<DayMeasures[]>(withParams(`run-measures/days?limit=${MEASURE_LIMIT}`, asked), { keepPrevious: true });
  const totals = useRunTotals(asked);
  return (
    <>
      <FiltersInForce list={narrowed} />
      <Loading q={days}>{(rows) => <DayList rows={rows} total={totals?.days} empty={noneMatch(narrowed, rows, 'agent runs')} />}</Loading>
    </>
  );
}

const GATES_NEWEST_FIRST: TableSort = { key: 'created_at', desc: true };

function GateDecisionsTab() {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState(GATES_NEWEST_FIRST);
  const needle = search.trim();
  const { chosen: repo, ready } = useRepoFilter();
  const asked: Array<[string, string]> = [['sort', sort.key], ['order', sort.desc ? 'desc' : 'asc'], ...(needle ? [['q', needle] as [string, string]] : [])];
  const list = useApiPages<GateDecisionPage>(repoRead(withParams('gate-decisions', asked), repo), { enabled: ready });
  return (
    <>
      <ExpandingSearch label="Search gate decisions" placeholder="Search by agent, event, decision or reason" value={search} onValueChange={setSearch} openWidth="24rem" />
      <p data-gates-note className="text-sm text-fg-muted">Calls the gate allows are no longer listed, unless it could not judge them or opened no run for a start line.</p>
      <Loading q={list}>
        {({ pages }) => {
          // A decision made between two reads moves the later ones down by one, so the next page can begin with one already shown.
          const rows = [...new Map(pages.flatMap((page) => page.rows).map((row) => [row['id'], row])).values()];
          return (
            <div className="space-y-3">
              <DataTable
                stickyHead
                filter={false}
                rows={rows}
                columns={GATE_DECISION_COLUMNS}
                sort={sort}
                onSort={(next) => setSort(next ?? GATES_NEWEST_FIRST)}
                empty={needle ? <Blankslate icon={SearchIcon} heading="No gate decisions match this search" /> : undefined}
              />
              <p data-list-count aria-live="polite" className="text-sm text-fg-muted">
                {pages.at(-1)!.matching.toLocaleString()} gate decisions {needle ? 'match' : 'in all'}
              </p>
              {list.hasNextPage && <LoadMoreOnScroll onMore={() => void list.fetchNextPage()} isLoading={list.isFetchingNextPage || list.isPlaceholderData} />}
            </div>
          );
        }}
      </Loading>
    </>
  );
}

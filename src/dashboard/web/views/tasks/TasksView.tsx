import { CalendarIcon, CloudIcon, GitPullRequestIcon, IssueOpenedIcon, PackageIcon, PlayIcon, TasklistIcon } from '@primer/octicons-react';
import { useMemo } from 'react';
import type { BoundPullRequest, Row, TaskAmountTotal } from '../../api/index.ts';
import { scrollspyStops } from '../../ui/index.ts';
import {
  amountColumn,
  applyFilters,
  Badge,
  capitalized,
  type Column,
  DataTable,
  ENTITY_LINK,
  fieldParams,
  FilterBar,
  FilteredEmpty,
  hasRuns,
  hrefFor,
  intentField,
  intentsIn,
  type FilterField,
  type FilterPair,
  type ListField,
  listValues,
  Loading,
  matchesSearch,
  NOT_IN_PULL_REQUEST,
  plannerColumn,
  PULL_REQUEST_COLUMN,
  readChoice,
  statusLook,
  type TableSort,
  TaskAmountOrNone,
  TaskTokens,
  TokenFigure,
  taskState,
  textValues,
  timeRangeField,
  time,
  unpinned,
  useChosenRepo,
  useListParams,
  useListPins,
  type PinShape,
  type TablePins,
  useListQuery,
  useRepoRead,
} from '../../shared/index.ts';
import { BILLING_FIELD } from '../../shared/filters/index.ts';

export const TASK_STATES = ['in_progress', 'in_review', 'approved', 'failed', 'done', 'abandoned'] as const;

export const TASK_DEFAULT_SORT: TableSort = { key: 'updated_at', desc: true };

const stateRank = (r: Row) => {
  const at = TASK_STATES.indexOf(String(r['state'] ?? '') as (typeof TASK_STATES)[number]);
  return at === -1 ? TASK_STATES.length : at;
};

/** The name each id in `idKey` goes by in `nameKey`, read from the rows. */
const namesBy = (rows: readonly Row[], idKey: string, nameKey: string) => {
  const names = new Map<string, string>();
  for (const r of rows) if (r[idKey] !== null && r[idKey] !== undefined && r[nameKey]) names.set(String(r[idKey]), String(r[nameKey]));
  return (id: string) => names.get(id) ?? id;
};

const agentRuns = (task: Row) => (typeof task['agent_runs'] === 'number' ? task['agent_runs'] : null);

/** How a task is tied to a failed remote check, by the engine's read; a candidate is never named the cause. */
const REMOTE_CHECK_NAME: Readonly<Record<string, string>> = { may_come_from: 'A failed remote check may come from it', fixes: 'Fixes a failed remote check' };

const DELIVERY_NAME = { none: NOT_IN_PULL_REQUEST, open: 'In an open pull request', merged: 'Merged', closed: 'Closed without merging' } as const;
const DELIVERIES = Object.keys(DELIVERY_NAME);

/** An abandoned task in no pull request waits for none, so it holds no delivery. */
const deliveriesOf = (task: Row): string[] => {
  const pullRequest = task['pull_request'] as BoundPullRequest | null | undefined;
  if (pullRequest) return [pullRequest.state];
  return task['state'] === 'abandoned' ? [] : ['none'];
};

const DELIVERY_FIELD: FilterField = {
  key: 'delivery',
  label: 'Delivery',
  icon: GitPullRequestIcon,
  values: deliveriesOf,
  name: (value) => (DELIVERY_NAME as Readonly<Record<string, string>>)[value] ?? value,
  order: DELIVERIES,
  offered: DELIVERIES,
  filteredByRead: true,
};

/** The Tasks page's filters. Issue keeps the id the address has always held under `issue`, so a link from an issue still shows its tasks. */
export function taskFilters(rows: readonly Row[]): ListField[] {
  return [
    { key: 'state', label: 'State', icon: TasklistIcon, values: textValues('state'), name: capitalized, order: TASK_STATES },
    { key: 'kind', label: 'Kind', icon: PackageIcon, values: textValues('kind'), name: capitalized },
    DELIVERY_FIELD,
    { key: 'issue', label: 'Issue', icon: IssueOpenedIcon, values: textValues('issue_id'), name: namesBy(rows, 'issue_id', 'issue_title') },
    intentField(intentsIn(rows)),
    BILLING_FIELD,
    { key: 'remote_check', label: 'Remote check', icon: CloudIcon, values: listValues('remote_checks'), name: (v) => REMOTE_CHECK_NAME[v] ?? v, order: Object.keys(REMOTE_CHECK_NAME) },
    timeRangeField({ key: 'closed', label: 'Closed', icon: CalendarIcon }, (r) => (typeof r['closed_at'] === 'string' ? r['closed_at'] : null)),
    { kind: 'number', key: 'agent_runs', label: 'Agent runs', icon: PlayIcon, number: agentRuns },
  ];
}

/** The filters a reader narrows together: a task's progress. The others keep their own menus. */
export const TASK_FILTER_PAIRS: readonly FilterPair[] = [['state', 'remote_check']];

const muted = (v: unknown) => <span className="text-fg-muted">{v === null || v === undefined || v === '' ? '—' : String(v)}</span>;

const narrowLink = (href: string, text: string) => (
  <a href={href} className={`${ENTITY_LINK} block max-w-40 truncate text-fg-muted`} title={text} onClick={(e) => e.stopPropagation()}>
    {text}
  </a>
);

function StateCell({ task }: { task: Row }) {
  const { icon: StateIcon, className } = taskState(task['state']);
  return (
    <span className="inline-flex items-center gap-1.5">
      <StateIcon size={16} aria-hidden="true" className={className} />
      {capitalized(String(task['state'] ?? ''))}
    </span>
  );
}

const RUNS_COUNTED =
  "the task's own agent runs and every review that covered it. A review covering several tasks is counted in each of them, so their totals add up to more than was used.";

export const TASK_COLUMNS: Column[] = [
  { key: 'state', header: 'State', sortValue: stateRank, cell: (r) => <StateCell task={r} /> },
  {
    key: 'title',
    header: 'Title',
    main: true,
    truncate: true,
    cell: (r) => (
      <>
        <a href={hrefFor('task', r['id'])} className={`${ENTITY_LINK} block truncate font-semibold text-fg`} title={String(r['title'] ?? '')} onClick={(e) => e.stopPropagation()}>
          {String(r['title'] || `Task ${String(r['id'])}`)}
        </a>
      </>
    ),
  },
  plannerColumn('lg'),
  PULL_REQUEST_COLUMN,
  { key: 'kind', header: 'Kind', cell: (r) => muted(r['kind'] ? capitalized(String(r['kind'])) : null), hideBelow: '3xl' },
  {
    key: 'issue_title',
    header: 'Issue',
    hideBelow: '2xl',
    cell: (r) => (r['issue_id'] ? narrowLink(hrefFor('issue', r['issue_id']), String(r['issue_title'] ?? r['issue_id'])) : muted(null)),
  },
  {
    key: 'branch',
    header: 'Branch',
    hideBelow: '3xl',
    cell: (r) => (r['branch'] ? <span className="block max-w-48 truncate font-mono text-xs text-fg-muted" title={String(r['branch'])}>{String(r['branch'])}</span> : muted(null)),
  },
  {
    key: 'last_check',
    header: 'Last check',
    hideBelow: 'monitor',
    cell: (r) => (r['last_check'] ? <Badge value={r['last_check']} /> : muted(null)),
  },
  { key: 'agent_runs', header: 'Agent runs', title: 'Agent runs of every role, check runs not counted', hideBelow: '3xl' },
  {
    key: 'tokens',
    header: 'Tokens',
    title: `Tokens of every kind, summed over ${RUNS_COUNTED}`,
    hideBelow: 'md',
    sortValue: (r) => (hasRuns(r['tokens']) ? r['tokens'].total : null),
    cell: (r) => (
      <span data-tour="task-tokens" className="flex flex-col">
        {hasRuns(r['tokens']) ? <TaskTokens tokens={r['tokens']} stacked /> : <TokenFigure total={null} />}
      </span>
    ),
  },
  amountColumn({
    title: `What the tokens of the same runs as under Tokens cost at the vendors' list prices, per currency: ${RUNS_COUNTED}`,
    hideBelow: 'md',
    cell: (r) => (
      <span className="flex min-w-32 flex-col items-end">
        <TaskAmountOrNone amount={r['amount'] as TaskAmountTotal | null | undefined} />
      </span>
    ),
  }),
  { key: 'updated_at', header: 'Updated', cell: time('updated_at') },
];

const matches = (task: Row, needle: string) =>
  matchesSearch(needle, [task['id'], task['title'], task['branch'], task['issue_title']]);

const TASK_PINS: PinShape = { refOf: (r) => ({ kind: 'task', id: String(r['id']) }), nameOf: (r) => String(r['title'] || `Task ${String(r['id'])}`) };

export function TaskList({ rows, pins }: { rows: Row[]; pins?: TablePins }) {
  const fields = useMemo(() => taskFilters(rows), [rows]);
  const query = useListQuery(fields, TASK_DEFAULT_SORT);
  const searched = rows.filter((r) => matches(r, query.needle));
  const shown = applyFilters(searched, fields, query.choice);
  const counted = unpinned(shown, pins).length;
  return (
    <div className="space-y-4" {...scrollspyStops('Task')}>
      <FilterBar list={query} rows={searched} searchLabel="Search tasks" searchPlaceholder="Search by title, branch, issue or id" pairs={TASK_FILTER_PAIRS} />
      <p className="sr-only" aria-live="polite">
        {counted} {counted === 1 ? 'task' : 'tasks'}
      </p>
      <DataTable
        rows={shown}
        columns={TASK_COLUMNS}
        filter={false}
        compact
        sort={query.sort}
        onSort={query.setSort}
        pins={pins}
        rowTone={(r) => statusLook(r['state']).tone}
        onRowClick={(r) => (window.location.hash = hrefFor('task', r['id']))}
        empty={<FilteredEmpty list={query} noun="tasks" />}
      />
    </div>
  );
}

/** Mounted afresh for each repo, so that the rows kept while a filter's read loads are never another repo's. */
export function TasksView() {
  return <TasksPage key={useChosenRepo()} />;
}

function TasksPage() {
  const chosen = fieldParams([DELIVERY_FIELD], readChoice(useListParams(), [DELIVERY_FIELD]));
  const q = useRepoRead<Row[]>(chosen.length === 0 ? 'tasks' : `tasks?${new URLSearchParams(chosen)}`, { keepPrevious: true });
  const pins = useListPins('tasks', TASK_PINS);
  return <Loading q={q}>{(rows) => <TaskList rows={rows} pins={pins} />}</Loading>;
}

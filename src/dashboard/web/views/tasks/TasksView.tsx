import { CalendarIcon, CloudIcon, GitPullRequestIcon, IssueOpenedIcon, PackageIcon, PlayIcon, TasklistIcon } from '@primer/octicons-react';
import { useMemo } from 'react';
import type { BoundPullRequest, PinChange, Row } from '../../api/index.ts';
import { scrollspyStops } from '../../ui/index.ts';
import {
  applyFilters,
  BILLING_FIELD,
  capitalized,
  type Changing,
  fieldParams,
  FilteredEmpty,
  type FilterField,
  type FilterWheels,
  goQuery,
  intentField,
  intentsIn,
  type ListField,
  ListHeader,
  ListRows,
  listValues,
  Loading,
  matchesSearch,
  NOT_IN_PULL_REQUEST,
  paramValues,
  type PinnedRows,
  type PinnedShape,
  readChoice,
  type TabField,
  tabCounts,
  textValues,
  timeRangeField,
  unpinned,
  useChosenRepo,
  useKeptPlaces,
  useListParams,
  useListQuery,
  useNamedRows,
  useOrderedRows,
  usePinChanging,
  usePinnedRows,
  usePinSelecting,
  useRepoRead,
} from '../../shared/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { knownSort, TASK_COLUMNS, TASK_DEFAULT_SORT, TASK_SORTS, TASK_STATES } from './taskColumns.ts';
import { deliveryMark, issueMark, kindMark, stateMark, taskRow } from './taskRow.tsx';

const ALL_TASKS = 'all';
const ENDED_STATES: readonly string[] = ['done', 'abandoned'];

/** The tabs a task is under, by a key of their own: `state` in a link is the State filter's. */
export const TASK_TABS: TabField = {
  key: 'tab',
  label: 'Tab',
  icon: TasklistIcon,
  values: ({ state }) => [ALL_TASKS, ENDED_STATES.includes(String(state)) ? String(state) : 'open'],
  name: capitalized,
  order: [ALL_TASKS, 'open', ...ENDED_STATES],
  defaults: [ALL_TASKS],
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
  mark: deliveryMark,
  filteredByRead: true,
};

/** The Tasks page's filters. Issue keeps the id the address has always held under `issue`, so a link from an issue still shows its tasks. */
export function taskFilters(rows: readonly Row[]): ListField[] {
  return [
    { key: 'state', label: 'State', icon: TasklistIcon, values: textValues('state'), name: capitalized, order: TASK_STATES, mark: stateMark },
    { key: 'kind', label: 'Kind', icon: PackageIcon, values: textValues('kind'), name: capitalized, mark: kindMark },
    DELIVERY_FIELD,
    { key: 'issue', label: 'Issue', icon: IssueOpenedIcon, values: textValues('issue_id'), name: namesBy(rows, 'issue_id', 'issue_title'), mark: issueMark },
    intentField(intentsIn(rows)),
    BILLING_FIELD,
    { key: 'remote_check', label: 'Remote check', icon: CloudIcon, values: listValues('remote_checks'), name: (v) => REMOTE_CHECK_NAME[v] ?? v, order: Object.keys(REMOTE_CHECK_NAME) },
    timeRangeField({ key: 'closed', label: 'Closed', icon: CalendarIcon }, (r) => (typeof r['closed_at'] === 'string' ? r['closed_at'] : null)),
    { kind: 'number', key: 'agent_runs', label: 'Agent runs', icon: PlayIcon, number: agentRuns },
  ];
}

/** The filters chosen by wheel picker; a task's runs can be billed several ways, so Billing is a drop-down list. */
export const TASK_FILTER_WHEELS: readonly FilterWheels[] = [
  { keys: ['state', 'remote_check'], icon: TasklistIcon },
  { keys: ['kind', 'delivery'], icon: PackageIcon },
  { keys: ['issue'] },
  { keys: ['intent'] },
];

const matches = (task: Row, needle: string) =>
  matchesSearch(needle, [task['id'], task['title'], task['branch'], task['issue_title']]);

const TASK_PINS: PinnedShape = { refOf: (r) => ({ kind: 'task', id: String(r['id']) }) };

/** Without `changing` no task can be selected. */
export function TaskList({ rows: all, pins: allPins, changing }: { rows: Row[]; pins?: PinnedRows; changing?: Changing<PinChange> }) {
  const { rows, notice } = useNamedRows(all, 'task');
  const pins = notice === null ? allPins : undefined;
  const fields = useMemo(() => taskFilters(rows), [rows]);
  const query = useListQuery(fields, TASK_DEFAULT_SORT, TASK_TABS);
  const searched = rows.filter((r) => matches(r, query.needle));
  const shown = applyFilters(searched, query.narrowing, query.choice);
  const tab = query.choice[TASK_TABS.key]![0]!;
  const tabs = tabCounts(searched, query.narrowing, query.choice, TASK_TABS).map(({ value, name, count }) => ({ value, label: name, count }));
  const sort = knownSort(query.sort);
  const ordered = useOrderedRows(unpinned(shown, pins), TASK_COLUMNS, sort, TASK_DEFAULT_SORT);
  const places = useKeptPlaces({ pinned: pins?.rows ?? [], listed: ordered }, rows, JSON.stringify([query.choice, query.needle, sort]), (changing?.collected.changes.size ?? 0) > 0);
  const selecting = usePinSelecting({ changing, pins, noun: 'task', places, rowOf: taskRow });
  const counted = places.listed.length;
  const ofTab = tab === ALL_TASKS ? '' : `${tab} `;
  return (
    <div className="space-y-4" {...scrollspyStops('Task')}>
      <p className="sr-only" aria-live="polite">
        {counted} {ofTab}
        {counted === 1 ? 'task' : 'tasks'}
      </p>
      {notice}
      <ListRows
        header={
          <>
            <ListHeader
              list={query}
              filters={fields}
              wheels={TASK_FILTER_WHEELS}
              rows={searched}
              searchLabel="Search tasks"
              searchPlaceholder="Search by title, branch, issue or id"
              tabs={<SegmentedControl label="Tasks by state" segments={tabs} value={tab} onChange={(next) => goQuery({ [TASK_TABS.key]: paramValues(TASK_TABS, [next]) })} />}
              sort={{ choices: TASK_SORTS, sort, columns: TASK_COLUMNS }}
              {...selecting.header}
            />
            {selecting.report}
          </>
        }
        {...places}
        rowOf={taskRow}
        selection={selecting.selection}
        empty={<FilteredEmpty list={query} noun={`${ofTab}tasks`} />}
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
  const pins = usePinnedRows('tasks', TASK_PINS);
  const changing = usePinChanging('tasks', TASK_PINS);
  return <Loading q={q}>{(rows) => <TaskList rows={rows} pins={pins} changing={changing} />}</Loading>;
}

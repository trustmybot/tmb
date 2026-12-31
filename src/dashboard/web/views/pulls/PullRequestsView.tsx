import { ChecklistIcon, GitPullRequestIcon, LinkIcon, XCircleIcon } from '@primer/octicons-react';
import { useMemo } from 'react';
import type { Row } from '../../api/index.ts';
import {
  applyFilters,
  AUTHOR_FIELD,
  authorOf,
  authorText,
  BILLING_FIELD,
  capitalized,
  checksStatus,
  type Column,
  FilteredEmpty,
  type FilterField,
  type FilterWheels,
  goQuery,
  intentField,
  intentsIn,
  ListHeader,
  ListRows,
  listValues,
  loginAsSpelled,
  Loading,
  matchesSearch,
  NO_VALUE,
  paramValues,
  personOf,
  PLANNER_COLUMN,
  pullRequestStatus,
  type SortChoice,
  StatusCircle,
  statusLook,
  type TabField,
  tabCounts,
  type TableSort,
  textValues,
  useListQuery,
  useNamedRows,
  useOrderedRows,
  useRepoRead,
  useSelectedAccount,
} from '../../shared/index.ts';
import { scrollspyStops } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { authorMark } from '../issues/index.ts';
import { pullRequestName, pullRequestTitle } from './looks.tsx';
import { LINKED_NAME, linkedMark, linkedTo, pullRequestRow } from './pullRequestRow.tsx';

const ALL = 'all';
const STATE_ORDER = ['open', 'draft', 'merged', 'closed'];
const stateWord = (r: Row) => statusLook(pullRequestStatus(r)).word;
const CHECKS_ORDER = ['failed', 'pending', 'passed'];
const LINKED_ORDER = Object.keys(LINKED_NAME);

export const PULL_REQUEST_TABS: TabField = { key: 'state', label: 'State', icon: GitPullRequestIcon, values: (r) => [ALL, stateWord(r)], name: capitalized, order: [ALL, ...STATE_ORDER], defaults: [ALL] };

export const PULL_REQUEST_DEFAULT_SORT: TableSort = { key: 'opened_at', desc: true };

/** The authors the list starts on when an account is selected: its login as the rows spell it, since logins ignore case, and no author. */
const startingAuthors = (rows: readonly Row[], account: string): readonly string[] => [personOf(loginAsSpelled(rows.flatMap(textValues('author')), account)), NO_VALUE];

/** The filters, in the order their buttons stand. */
const pullRequestFilters = (rows: readonly Row[], account: string | null): readonly FilterField[] => [
  { key: 'failed_check', label: 'Has a failed check', anyName: 'Any checks', icon: XCircleIcon, values: (r) => [Number(r['failed_checks']) > 0 ? 'yes' : 'no'], name: capitalized, order: ['yes', 'no'], mark: (v) => (v === 'yes' ? <StatusCircle status="failed" /> : null) },
  { key: 'linked_to', label: 'Linked to', anyName: 'Any link', icon: LinkIcon, values: (r) => [linkedTo(r)], name: (v) => LINKED_NAME[v] ?? v, order: LINKED_ORDER, mark: linkedMark },
  { ...AUTHOR_FIELD, multi: 'any', noneLabel: 'No author', mark: authorMark, defaults: account === null ? [] : startingAuthors(rows, account) },
  intentField(intentsIn(rows)),
  BILLING_FIELD,
];

export const PULL_REQUEST_FILTERS = pullRequestFilters([], null);

/** The filters chosen by wheel picker. Author, whose starting choice can hold two values, and Billing are drop-down lists. */
export const PULL_REQUEST_FILTER_WHEELS: readonly FilterWheels[] = [{ keys: ['failed_check', 'linked_to'], icon: ChecklistIcon }, { keys: ['intent'] }];

const rank = (order: readonly string[], value: string) => (order.includes(value) ? order.indexOf(value) : order.length);

/** What the list can be sorted by, under the keys its address holds. */
export const PULL_REQUEST_SORT_COLUMNS: readonly Column[] = [
  { key: 'state', header: 'State', sortValue: (r) => rank(STATE_ORDER, stateWord(r)) },
  { key: 'title', header: 'Title', sortValue: pullRequestTitle },
  { key: 'url', header: 'Remote', sortValue: pullRequestName },
  PLANNER_COLUMN,
  {
    key: 'author',
    header: 'Author',
    sortValue: (r) => {
      const author = authorOf(r);
      return author === null ? undefined : authorText(author);
    },
  },
  {
    key: 'checks',
    header: 'Checks',
    sortValue: (r) => {
      const status = checksStatus(r['checks']);
      return status === null ? undefined : rank(CHECKS_ORDER, status);
    },
    emptyLast: true,
  },
  { key: 'linked_to', header: 'Linked to', sortValue: (r) => rank(LINKED_ORDER, linkedTo(r)) },
  { key: 'opened_at', header: 'Opened' },
];

/** The Sort menu's choices, the default first. */
export const PULL_REQUEST_SORTS: readonly [SortChoice, ...SortChoice[]] = [
  { name: 'Newest first', sort: PULL_REQUEST_DEFAULT_SORT },
  { name: 'Oldest first', sort: { key: 'opened_at', desc: false } },
  { name: 'Title, A to Z', sort: { key: 'title', desc: false } },
  { name: 'Title, Z to A', sort: { key: 'title', desc: true } },
  { name: 'Remote, A to Z', sort: { key: 'url', desc: false } },
  { name: 'Remote, Z to A', sort: { key: 'url', desc: true } },
  { name: 'Planner, A to Z', sort: { key: 'planner', desc: false } },
  { name: 'Planner, Z to A', sort: { key: 'planner', desc: true } },
  { name: 'Author, A to Z', sort: { key: 'author', desc: false } },
  { name: 'Author, Z to A', sort: { key: 'author', desc: true } },
  { name: 'Failed checks first', sort: { key: 'checks', desc: false } },
  { name: 'Passed checks first', sort: { key: 'checks', desc: true } },
  { name: 'Linked to', sort: { key: 'linked_to', desc: false } },
  { name: 'State', sort: { key: 'state', desc: false } },
];

/** The sort the address names, or the default when it names no column of the list. */
const knownSort = (sort: TableSort) => (PULL_REQUEST_SORT_COLUMNS.some(({ key }) => key === sort.key) ? sort : PULL_REQUEST_DEFAULT_SORT);

export const matchesPullRequest = (r: Row, needle: string) => matchesSearch(needle, [r['id'], r['title'], pullRequestName(r), r['author'], r['task_title'], ...listValues('labels')(r)]);

/** `account` is the selected account, whose pull requests the Author filter starts on until the address names an author. */
export function PullRequestList({ rows: all, account = null }: { rows: Row[]; account?: string | null }) {
  const { rows, notice } = useNamedRows(all, 'pull request');
  const fields = useMemo(() => pullRequestFilters(rows, account), [rows, account]);
  const query = useListQuery(fields, PULL_REQUEST_DEFAULT_SORT, PULL_REQUEST_TABS);
  const searched = rows.filter((r) => matchesPullRequest(r, query.needle));
  const shown = applyFilters(searched, query.narrowing, query.choice);
  const tab = query.choice[PULL_REQUEST_TABS.key]![0]!;
  const tabs = tabCounts(searched, query.narrowing, query.choice, PULL_REQUEST_TABS).map(({ value, name, count }) => ({ value, label: name, count }));
  const sort = knownSort(query.sort);
  const ordered = useOrderedRows(shown, PULL_REQUEST_SORT_COLUMNS, sort, PULL_REQUEST_DEFAULT_SORT);
  const tabWord = tab === ALL ? '' : `${tab} `;
  return (
    <div className="space-y-4" {...scrollspyStops('Pull request')}>
      <p className="sr-only" aria-live="polite">
        {ordered.length} {tabWord}
        {ordered.length === 1 ? 'pull request' : 'pull requests'}
      </p>
      {notice}
      <ListRows
        header={
          <ListHeader
            list={query}
            filters={fields}
            wheels={PULL_REQUEST_FILTER_WHEELS}
            rows={searched}
            searchLabel="Search pull requests"
            searchPlaceholder="Search by title, repo, number, author, label or task"
            tabs={<SegmentedControl label="Pull requests by state" segments={tabs} value={tab} onChange={(next) => goQuery({ [PULL_REQUEST_TABS.key]: paramValues(PULL_REQUEST_TABS, [next]) })} />}
            sort={{ choices: PULL_REQUEST_SORTS, sort, columns: PULL_REQUEST_SORT_COLUMNS }}
          />
        }
        pinned={[]}
        listed={ordered}
        rowOf={pullRequestRow}
        empty={<FilteredEmpty list={query} noun={`${tabWord}pull requests`} />}
      />
    </div>
  );
}

export function PullRequestsView() {
  const q = useRepoRead<Row[]>('pull-requests');
  const identity = useSelectedAccount();
  return <Loading q={identity.isPending ? { error: q.error } : q}>{(rows) => <PullRequestList rows={rows} account={identity.data?.account} />}</Loading>;
}

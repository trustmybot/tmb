import { GitBranchIcon, GitPullRequestIcon, IssueOpenedIcon, LinkIcon, PersonIcon, TasklistIcon, XCircleIcon } from '@primer/octicons-react';
import { useMemo } from 'react';
import type { Row } from '../../api/index.ts';
import {
  applyFilters,
  Avatar,
  capitalized,
  checksStatus,
  type Column,
  DataTable,
  ENTITY_LINK,
  FilterBar,
  FilteredEmpty,
  type FilterField,
  type FilterPair,
  hrefFor,
  intentField,
  intentsIn,
  listValues,
  loginAsSpelled,
  Loading,
  matchesSearch,
  MUTED_DASH,
  NO_VALUE,
  ONLY_BELOW_MD,
  pullRequestStatus,
  RemoteLink,
  statusLook,
  type TableSort,
  textValues,
  time,
  useListQuery,
  useRepoRead,
  useSelectedAccount,
} from '../../shared/index.ts';
import { scrollspyStops } from '../../ui/index.ts';
import { ChecksCell, NOT_READ, NOTHING_LINKED, pullRequestName, pullRequestTitle, StatusWord } from './looks.tsx';

const STATE_ORDER = ['open', 'draft', 'merged', 'closed'];
const stateWord = (r: Row) => statusLook(pullRequestStatus(r)).word;
const CHECKS_ORDER = ['failed', 'pending', 'passed'];
const LINKED_NAME: Readonly<Record<string, string>> = { task: 'Task', feature: 'Feature branch', issue: 'Issue only', unread: NOT_READ, nothing: 'Nothing' };
const LINKED_ORDER = Object.keys(LINKED_NAME);

export const PULL_REQUEST_DEFAULT_SORT: TableSort = { key: 'opened_at', desc: true };

/** The authors the list starts on when an account is selected: its login as the rows spell it, since logins ignore case, and no author. */
const startingAuthors = (rows: readonly Row[], account: string): readonly string[] => [loginAsSpelled(rows.flatMap(textValues('author')), account), NO_VALUE];

const pullRequestFilters = (rows: readonly Row[], account: string | null): readonly FilterField[] => [
  { key: 'state', label: 'State', icon: GitPullRequestIcon, values: (r) => [stateWord(r)], name: capitalized, order: STATE_ORDER },
  { key: 'author', label: 'Author', icon: PersonIcon, multi: 'any', values: textValues('author'), noneLabel: 'No author', defaults: account === null ? [] : startingAuthors(rows, account) },
  { key: 'failed_check', label: 'Has a failed check', icon: XCircleIcon, values: (r) => [Number(r['failed_checks']) > 0 ? 'yes' : 'no'], name: capitalized, order: ['yes', 'no'] },
  { key: 'linked_to', label: 'Linked to', icon: LinkIcon, values: textValues('linked_to'), name: (v) => LINKED_NAME[v] ?? v, order: LINKED_ORDER },
  intentField(intentsIn(rows)),
];

export const PULL_REQUEST_FILTERS = pullRequestFilters([], null);

/** The filters a reader narrows together: the progress and the goal. Author, the only filter on people, keeps its own menu. */
export const PULL_REQUEST_FILTER_PAIRS: readonly FilterPair[] = [
  ['state', 'failed_check'],
  ['linked_to', 'intent'],
];

const rank = (order: readonly string[], value: string) => (order.includes(value) ? order.indexOf(value) : order.length);

function LinkedCell({ row }: { row: Row }) {
  const linked = String(row['linked_to']);
  if (linked === 'nothing') return <span className="text-fg-muted">{NOTHING_LINKED}</span>;
  if (linked === 'unread') return <span className="text-fg-muted">{NOT_READ}</span>;
  if (linked === 'issue') {
    return (
      <span className="inline-flex items-center gap-1.5 text-fg-muted">
        <IssueOpenedIcon size={16} aria-hidden="true" />
        {LINKED_NAME['issue']}
      </span>
    );
  }
  const own = linked === 'task';
  const name = String(own ? row['task_title'] || `Task ${String(row['task_id'])}` : row['feature_name']);
  const LinkedIcon = own ? TasklistIcon : GitBranchIcon;
  return (
    <span className="flex max-w-56 items-center gap-1.5">
      <LinkedIcon size={16} className="shrink-0 text-fg-muted" aria-label={LINKED_NAME[linked]} />
      <a href={own ? hrefFor('task', row['task_id']) : hrefFor('feature', row['feature_id'])} title={name} className={`${ENTITY_LINK} min-w-0 truncate ${own ? '' : 'font-mono text-xs'}`} onClick={(e) => e.stopPropagation()}>
        {name}
      </a>
    </span>
  );
}

export const PULL_REQUEST_COLUMNS: Column[] = [
  { key: 'state', header: 'State', sortValue: (r) => rank(STATE_ORDER, stateWord(r)), cell: (r) => <StatusWord value={pullRequestStatus(r)} /> },
  {
    key: 'title',
    header: 'Title',
    main: true,
    truncate: true,
    sortValue: pullRequestTitle,
    cell: (r) => (
      <>
        <a href={hrefFor('pull_request', r['id'])} className={`${ENTITY_LINK} block truncate font-semibold text-fg`} title={pullRequestTitle(r)} onClick={(e) => e.stopPropagation()}>
          {pullRequestTitle(r)}
        </a>
        {r['title'] ? <span className={`block truncate text-xs text-fg-muted ${ONLY_BELOW_MD}`}>{pullRequestName(r)}</span> : null}
      </>
    ),
  },
  { key: 'url', header: 'Remote', title: 'Its page on GitHub', sortValue: pullRequestName, hideBelow: 'md', cell: (r) => <span className="text-fg-muted"><RemoteLink href={String(r['url'])}>{pullRequestName(r)}</RemoteLink></span> },
  {
    key: 'author',
    header: 'Author',
    hideBelow: 'md',
    cell: (r) =>
      r['author'] ? (
        <span className="inline-flex items-center gap-1.5">
          <Avatar author={String(r['author'])} size="small" />
          {String(r['author'])}
        </span>
      ) : (
        MUTED_DASH
      ),
  },
  {
    key: 'checks',
    header: 'Checks',
    title: 'How its checks on GitHub stand, and how many failed ones the record holds',
    sortValue: (r) => {
      const status = checksStatus(r['checks']);
      return status === null ? undefined : rank(CHECKS_ORDER, status);
    },
    emptyLast: true,
    cell: (r) => <ChecksCell row={r} />,
  },
  { key: 'linked_to', header: 'Linked to', sortValue: (r) => rank(LINKED_ORDER, String(r['linked_to'])), cell: (r) => <LinkedCell row={r} /> },
  { key: 'opened_at', header: 'Opened', cell: time('opened_at') },
];

export const matchesPullRequest = (r: Row, needle: string) => matchesSearch(needle, [r['id'], r['title'], pullRequestName(r), r['author'], r['task_title'], r['feature_name'], ...listValues('labels')(r)]);

/** `account` is the selected account, whose pull requests the Author filter starts on until the address names an author. */
export function PullRequestList({ rows, account = null }: { rows: Row[]; account?: string | null }) {
  const fields = useMemo(() => pullRequestFilters(rows, account), [rows, account]);
  const query = useListQuery(fields, PULL_REQUEST_DEFAULT_SORT);
  const searched = rows.filter((r) => matchesPullRequest(r, query.needle));
  const shown = applyFilters(searched, fields, query.choice);
  return (
    <div className="space-y-4" {...scrollspyStops('Pull request')}>
      <FilterBar list={query} rows={searched} searchLabel="Search pull requests" searchPlaceholder="Search by title, repo, number, author, label, task or feature branch" pairs={PULL_REQUEST_FILTER_PAIRS} />
      <p className="sr-only" aria-live="polite">
        {shown.length} {shown.length === 1 ? 'pull request' : 'pull requests'}
      </p>
      <DataTable
        rows={shown}
        columns={PULL_REQUEST_COLUMNS}
        filter={false}
        compact
        sort={query.sort}
        onSort={query.setSort}
        rowTone={(r) => statusLook(pullRequestStatus(r)).tone}
        onRowClick={(r) => (window.location.hash = hrefFor('pull_request', r['id']))}
        empty={<FilteredEmpty list={query} noun="pull requests" />}
      />
    </div>
  );
}

export function PullRequestsView() {
  const q = useRepoRead<Row[]>('pull-requests');
  const identity = useSelectedAccount();
  return <Loading q={identity.isPending ? { error: q.error } : q}>{(rows) => <PullRequestList rows={rows} account={identity.data?.account} />}</Loading>;
}

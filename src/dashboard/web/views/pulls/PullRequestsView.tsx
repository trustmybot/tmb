import { GitPullRequestIcon, IssueOpenedIcon, LinkExternalIcon, LinkIcon, PersonIcon, TasklistIcon, XCircleIcon } from '@primer/octicons-react';
import { useMemo } from 'react';
import type { IssueOfPullRequest, Row } from '../../api/index.ts';
import {
  applyFilters,
  authorCell,
  authorOf,
  authorText,
  BILLING_FIELD,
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
  NamedLink,
  NO_VALUE,
  ONLY_BELOW_MD,
  plannerColumn,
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
import { ChecksCell, NOT_READ, pullRequestName, pullRequestTitle, StatusWord } from './looks.tsx';

const STATE_ORDER = ['open', 'draft', 'merged', 'closed'];
const stateWord = (r: Row) => statusLook(pullRequestStatus(r)).word;
const CHECKS_ORDER = ['failed', 'pending', 'passed'];
const LINKED_NAME: Readonly<Record<string, string>> = { task: 'Task', issue: 'Issue', unread: NOT_READ, nothing: 'Nothing' };
const LINKED_ORDER = Object.keys(LINKED_NAME);
const linkedIssues = (r: Row) => (r['linked_issues'] ?? []) as IssueOfPullRequest[];
/** What a row is linked to: its own task, else the issues it closes or its tasks serve; not read while neither is known. */
const linkedTo = (r: Row) => (r['linked_to'] === 'task' ? 'task' : linkedIssues(r).length > 0 ? 'issue' : r['closes'] === null ? 'unread' : 'nothing');

export const PULL_REQUEST_DEFAULT_SORT: TableSort = { key: 'opened_at', desc: true };

/** The authors the list starts on when an account is selected: its login as the rows spell it, since logins ignore case, and no author. */
const startingAuthors = (rows: readonly Row[], account: string): readonly string[] => [loginAsSpelled(rows.flatMap(textValues('author')), account), NO_VALUE];

const pullRequestFilters = (rows: readonly Row[], account: string | null): readonly FilterField[] => [
  { key: 'state', label: 'State', icon: GitPullRequestIcon, values: (r) => [stateWord(r)], name: capitalized, order: STATE_ORDER },
  { key: 'author', label: 'Author', icon: PersonIcon, multi: 'any', values: textValues('author'), noneLabel: 'No author', defaults: account === null ? [] : startingAuthors(rows, account) },
  { key: 'failed_check', label: 'Has a failed check', icon: XCircleIcon, values: (r) => [Number(r['failed_checks']) > 0 ? 'yes' : 'no'], name: capitalized, order: ['yes', 'no'] },
  { key: 'linked_to', label: 'Linked to', icon: LinkIcon, values: (r) => [linkedTo(r)], name: (v) => LINKED_NAME[v] ?? v, order: LINKED_ORDER },
  intentField(intentsIn(rows)),
  BILLING_FIELD,
];

export const PULL_REQUEST_FILTERS = pullRequestFilters([], null);

/** The filters a reader narrows together: the progress and the goal. Author, the only filter on people, keeps its own menu. */
export const PULL_REQUEST_FILTER_PAIRS: readonly FilterPair[] = [
  ['state', 'failed_check'],
  ['linked_to', 'intent'],
];

const rank = (order: readonly string[], value: string) => (order.includes(value) ? order.indexOf(value) : order.length);

const LINKED_LINE = 'flex max-w-40 items-center gap-1.5 @min-[86rem]:max-w-56';
const LINKED_LINK = `${ENTITY_LINK} min-w-0 truncate`;

/** The first issue the row is linked to and how many more, over its own task when it has one. */
function LinkedCell({ row }: { row: Row }) {
  const linked = linkedTo(row);
  if (linked === 'nothing' || linked === 'unread') return <span className="text-fg-muted">{LINKED_NAME[linked]}</span>;
  const [first, ...others] = linkedIssues(row);
  return (
    <>
      {first ? (
        <span className={LINKED_LINE}>
          <IssueOpenedIcon size={16} className="shrink-0 text-fg-muted" aria-label={LINKED_NAME['issue']} />
          {first.id === null ? <RemoteLink href={first.url} truncate>{`#${first.number}, not in this record`}</RemoteLink> : <NamedLink href={hrefFor('issue', first.id)} name={first.title} className={LINKED_LINK} />}
          {others.length > 0 ? <span className="shrink-0 text-fg-muted">{`and ${others.length} more`}</span> : null}
        </span>
      ) : null}
      {linked === 'task' ? (
        <span className={`${LINKED_LINE} text-xs`}>
          <TasklistIcon size={16} className="shrink-0 text-fg-muted" aria-label={LINKED_NAME['task']} />
          <NamedLink href={hrefFor('task', row['task_id'])} name={String(row['task_title'] || `Task ${String(row['task_id'])}`)} className={LINKED_LINK} />
        </span>
      ) : null}
    </>
  );
}

/** As wide as this name and the icon need in the skin's own font, with 4px to spare since browsers round text widths, whatever repo a row names, so that the longest one never makes the list scroll sideways. */
const REMOTE_WIDTH = "inline-grid before:invisible before:h-0 before:pr-5 before:content-['trustmybot/tmb#1345']";

/** Its repo, cut when it is long and whole on hover, and its number, never cut. */
function RemoteCell({ row }: { row: Row }) {
  const name = pullRequestName(row);
  const [repo, number] = name.split(/(?=#\d+$)/);
  return (
    <a href={String(row['url'])} title={name} target="_blank" rel="noreferrer noopener" className={`${ENTITY_LINK} ${REMOTE_WIDTH} whitespace-nowrap text-fg-muted`} onClick={(e) => e.stopPropagation()}>
      <span className="flex w-0 min-w-full items-center">
        <span className="min-w-0 truncate">{repo}</span>
        {number !== undefined && <span className="shrink-0">{number}</span>}
        <LinkExternalIcon size={12} className="ml-1 shrink-0" aria-label="opens on the remote" />
      </span>
    </a>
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
  { key: 'url', header: 'Remote', title: 'Its page on GitHub', sortValue: pullRequestName, hideBelow: 'md', cell: (r) => <RemoteCell row={r} /> },
  plannerColumn('lg'),
  {
    key: 'author',
    header: 'Author',
    hideBelow: 'monitor',
    sortValue: (r) => {
      const author = authorOf(r);
      return author === null ? undefined : authorText(author);
    },
    cell: (r) => <div className="max-w-28">{authorCell(r)}</div>,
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
  { key: 'linked_to', header: 'Linked to', sortValue: (r) => rank(LINKED_ORDER, linkedTo(r)), cell: (r) => <LinkedCell row={r} /> },
  { key: 'opened_at', header: 'Opened', cell: time('opened_at') },
];

export const matchesPullRequest = (r: Row, needle: string) => matchesSearch(needle, [r['id'], r['title'], pullRequestName(r), r['author'], r['task_title'], ...listValues('labels')(r)]);

/** `account` is the selected account, whose pull requests the Author filter starts on until the address names an author. */
export function PullRequestList({ rows, account = null }: { rows: Row[]; account?: string | null }) {
  const fields = useMemo(() => pullRequestFilters(rows, account), [rows, account]);
  const query = useListQuery(fields, PULL_REQUEST_DEFAULT_SORT);
  const searched = rows.filter((r) => matchesPullRequest(r, query.needle));
  const shown = applyFilters(searched, fields, query.choice);
  return (
    <div className="space-y-4" {...scrollspyStops('Pull request')}>
      <FilterBar list={query} rows={searched} searchLabel="Search pull requests" searchPlaceholder="Search by title, repo, number, author, label or task" pairs={PULL_REQUEST_FILTER_PAIRS} />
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

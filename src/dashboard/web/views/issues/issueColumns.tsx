import { TasklistIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { authorCell, authorOf, authorText, type Column, ENTITY_LINK, hrefFor, listValues, plannerColumn, statusLook, time, toneClass } from '../../shared/index.ts';
import { Label, ProgressBar } from '../../ui/index.ts';
import { IssueStatusCircle } from './IssueStatusCircle.tsx';
import { capitalized, ISSUE_STATUS_ORDER, PRIORITIES, shownStatus, words } from './issueWords.ts';
import { RemoteIssue, remoteNumber, SyncStatus } from './remote.tsx';

/** A value's place in `order`, after them all when it is not one of them, and none for a row that holds no value. */
const rankIn = (order: readonly string[], key: string) => (r: Row) => {
  if (!r[key]) return undefined;
  const at = order.indexOf(String(r[key]));
  return at === -1 ? order.length : at;
};

const priorityRank = rankIn(PRIORITIES, 'priority');

const muted = (v: unknown) => <span className="text-fg-muted">{v === null || v === undefined || v === '' ? '—' : String(v)}</span>;

const narrow = (v: string) => (v === '' ? muted(null) : <span className="block max-w-28 truncate text-fg-muted" title={v}>{v}</span>);

const chips = (values: string[]) =>
  values.length === 0 ? (
    muted(null)
  ) : (
    <span className="flex max-w-32 items-center gap-1" title={values.join(', ')}>
      <span className="min-w-0 truncate">
        <Label>{values[0]}</Label>
      </span>
      {values.length > 1 && <span className="text-xs text-fg-muted">+{values.length - 1}</span>}
    </span>
  );

/** The circle's own name says the status, so the word beside it is for the eye alone. */
const StatusCell = ({ issue }: { issue: Row }) => (
  <span className="inline-flex items-center gap-1.5">
    <IssueStatusCircle issue={issue} />
    <span aria-hidden="true">{words(shownStatus(issue))}</span>
  </span>
);

export function SubIssues({ issue }: { issue: Row }) {
  const total = Number(issue['sub_issue_count'] ?? 0);
  if (total === 0) return null;
  const closed = Number(issue['sub_issues_closed'] ?? 0);
  const words = `${closed} of ${total} sub-issues closed`;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-fg-muted tabular-nums" title={words} data-sub-issues="">
      <span aria-hidden="true">
        {closed}/{total}
      </span>
      <ProgressBar value={closed} max={total} label={words} fill={`${toneClass(statusLook('closed').tone)} bg-(--tone)`} className="h-2! w-12" />
    </span>
  );
}

/** An issue's closed tasks of all its tasks. */
export const TaskCount = ({ issue }: { issue: Row }) => (
  <span className="inline-flex items-center gap-1 text-fg-muted tabular-nums">
    <TasklistIcon size={14} aria-hidden="true" />
    {String(issue['tasks_done'] ?? 0)}/{String(issue['task_count'] ?? 0)}
  </span>
);

/** An issue's columns, as a table of issues shows them. */
export const ISSUE_COLUMNS: Column[] = [
  { key: 'priority', header: 'Priority', sortValue: priorityRank, cell: (r) => muted(r['priority'] ? capitalized(String(r['priority'])) : null) },
  { key: 'state', header: 'Status', sortValue: (r) => words(shownStatus(r)), cell: (r) => <StatusCell issue={r} /> },
  {
    key: 'title',
    header: 'Title',
    main: true,
    truncate: true,
    cell: (r) => (
      <span className="flex items-center gap-2">
        <a href={hrefFor('issue', r['id'])} className={`${ENTITY_LINK} block min-w-0 truncate font-semibold text-fg`} title={String(r['title'] ?? '')} onClick={(e) => e.stopPropagation()}>
          {String(r['title'] ?? '')}
        </a>
        <span className="shrink-0 text-xs text-fg-muted tabular-nums empty:hidden @min-[40rem]:hidden" data-remote-beside-title="">
          <RemoteIssue row={r} />
        </span>
        <SubIssues issue={r} />
      </span>
    ),
  },
  {
    key: 'remote_url',
    header: 'Sync',
    title: "Local for an issue kept only in this record; Synced, with the issue's number on its remote, such as GitHub, for one that is there too; Pending while a change to it waits for the remote; Conflict while one waits for you to choose a value",
    sortValue: remoteNumber,
    emptyLast: true,
    hideBelow: 'sm',
    cell: (r) => (
      <span className="inline-flex items-center gap-2 text-fg-muted tabular-nums">
        <SyncStatus row={r} />
        <RemoteIssue row={r} />
      </span>
    ),
  },
  plannerColumn('xl'),
  {
    key: 'author',
    header: 'Author',
    sortValue: (r) => {
      const author = authorOf(r);
      return author === null ? undefined : authorText(author);
    },
    cell: (r) => <div className="max-w-28">{authorCell(r)}</div>,
    hideBelow: 'monitor',
  },
  { key: 'milestone', header: 'Milestone', cell: (r) => narrow(String(r['milestone'] ?? '')), hideBelow: 'monitor' },
  { key: 'type', header: 'Type', cell: (r) => muted(r['type']), hideBelow: 'laptop' },
  { key: 'labels', header: 'Labels', sortValue: (r) => listValues('labels')(r).join(', ') || undefined, cell: (r) => chips(listValues('labels')(r)), hideBelow: 'lg' },
  { key: 'assignees', header: 'Assignees', sortValue: (r) => listValues('assignees')(r).join(', ') || undefined, cell: (r) => narrow(listValues('assignees')(r).join(', ')), hideBelow: 'monitor' },
  {
    key: 'task_count',
    header: 'Tasks',
    title: 'Tasks closed of all its tasks',
    hideBelow: 'sm',
    cell: (r) => <TaskCount issue={r} />,
  },
  { key: 'opened_at', header: 'Opened', cell: time('opened_at'), hideBelow: 'laptop' },
  { key: 'updated_at', header: 'Updated', cell: time('updated_at'), hideBelow: '3xl' },
];

/** What the Issues page's rows differ in from a table of issues: an issue with no priority or no status stands last in both directions, and statuses stand in the engine's order. */
const LIST_SORTS: Readonly<Record<string, Partial<Column>>> = { priority: { emptyLast: true }, state: { sortValue: rankIn(ISSUE_STATUS_ORDER, 'status'), emptyLast: true } };

/** The columns the Issues page's rows are sorted by. */
export const ISSUE_LIST_COLUMNS: Column[] = ISSUE_COLUMNS.map((column) => ({ ...column, ...LIST_SORTS[column.key] }));

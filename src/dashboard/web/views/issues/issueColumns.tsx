import { TasklistIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { authorOf, authorText, type Column, listValues, PLANNER_COLUMN, statusLook, toneClass } from '../../shared/index.ts';
import { ProgressBar } from '../../ui/index.ts';
import { ISSUE_STATUS_ORDER, PRIORITIES } from './issueWords.ts';
import { remoteNumber } from './remote.tsx';

/** A value's place in `order`, after them all when it is not one of them, and none for a row that holds no value. */
const rankIn = (order: readonly string[], key: string) => (r: Row) => {
  if (!r[key]) return undefined;
  const at = order.indexOf(String(r[key]));
  return at === -1 ? order.length : at;
};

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

/** What the Issues page's rows are sorted by: an issue with no priority or no status stands last in both directions, and statuses stand in the engine's order. */
export const ISSUE_LIST_COLUMNS: Column[] = [
  { key: 'priority', header: 'Priority', sortValue: rankIn(PRIORITIES, 'priority'), emptyLast: true },
  { key: 'state', header: 'Status', sortValue: rankIn(ISSUE_STATUS_ORDER, 'status'), emptyLast: true },
  { key: 'title', header: 'Title' },
  { key: 'remote_url', header: 'Sync', sortValue: remoteNumber, emptyLast: true },
  PLANNER_COLUMN,
  {
    key: 'author',
    header: 'Author',
    sortValue: (r) => {
      const author = authorOf(r);
      return author === null ? undefined : authorText(author);
    },
  },
  { key: 'milestone', header: 'Milestone' },
  { key: 'type', header: 'Type' },
  { key: 'labels', header: 'Labels', sortValue: (r) => listValues('labels')(r).join(', ') || undefined },
  { key: 'assignees', header: 'Assignees', sortValue: (r) => listValues('assignees')(r).join(', ') || undefined },
  { key: 'task_count', header: 'Tasks' },
  { key: 'opened_at', header: 'Opened' },
  { key: 'updated_at', header: 'Updated' },
];

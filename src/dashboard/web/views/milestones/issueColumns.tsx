import { TasklistIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { Badge, type Column, ENTITY_LINK, hrefFor, listValues, time } from '../../shared/index.ts';

const PRIORITY_ORDER = ['urgent', 'high', 'medium', 'low'];

const capitalized = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);
const muted = (text: string) => <span className="block max-w-40 truncate text-fg-muted" title={text || undefined}>{text || '—'}</span>;
const joined = (key: string) => (r: Row) => listValues(key)(r).join(', ');

const priorityRank = (r: Row) => {
  if (!r['priority']) return undefined;
  const at = PRIORITY_ORDER.indexOf(String(r['priority']));
  return at === -1 ? PRIORITY_ORDER.length : at;
};

/** A milestone's issues as the Issues list shows them, without the milestone itself. */
export const ISSUE_COLUMNS: Column[] = [
  { key: 'priority', header: 'Priority', sortValue: priorityRank, cell: (r) => muted(capitalized(String(r['priority'] ?? ''))), hideBelow: 'sm' },
  { key: 'state', header: 'State', cell: (r) => <Badge value={r['state']}>{capitalized(String(r['state']))}</Badge> },
  {
    key: 'title',
    header: 'Title',
    main: true,
    truncate: true,
    cell: (r) => (
      <a href={hrefFor('issue', r['id'])} className={`${ENTITY_LINK} block truncate font-semibold text-fg`} onClick={(e) => e.stopPropagation()}>
        {String(r['title'])}
      </a>
    ),
  },
  { key: 'type', header: 'Type', cell: (r) => muted(String(r['type'] ?? '')), hideBelow: '2xl' },
  { key: 'labels', header: 'Labels', sortValue: (r) => joined('labels')(r) || undefined, cell: (r) => muted(joined('labels')(r)), hideBelow: 'lg' },
  { key: 'assignees', header: 'Assignees', sortValue: (r) => joined('assignees')(r) || undefined, cell: (r) => muted(joined('assignees')(r)), hideBelow: 'lg' },
  {
    key: 'task_count',
    header: 'Tasks',
    title: 'Tasks closed of all its tasks',
    hideBelow: 'sm',
    cell: (r) => (
      <span className="inline-flex items-center gap-1 text-fg-muted tabular-nums">
        <TasklistIcon size={14} aria-hidden="true" />
        {String(r['tasks_done'] ?? 0)}/{String(r['task_count'] ?? 0)}
      </span>
    ),
  },
  { key: 'opened_at', header: 'Opened', cell: time('opened_at') },
  { key: 'updated_at', header: 'Updated', cell: time('updated_at'), hideBelow: '2xl' },
];

import { IssueOpenedIcon, MilestoneIcon, PeopleIcon, TagIcon, TasklistIcon, TypographyIcon, FlameIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import {
  applyFilters,
  type Column,
  DataTable,
  ENTITY_LINK,
  FilterBar,
  FilteredEmpty,
  type FilterField,
  hrefFor,
  statusLook,
  type TableSort,
  time,
  toneClass,
  useListQuery,
} from '../../shared/index.ts';
import { Label } from '../../ui/index.ts';

const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;

const text = (key: string) => (r: Row) => (r[key] === null || r[key] === undefined || r[key] === '' ? [] : [String(r[key])]);
const list = (key: string) => (r: Row) => (Array.isArray(r[key]) ? (r[key] as unknown[]).map(String) : []);
const capitalized = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);

export const ISSUE_FILTERS: readonly FilterField[] = [
  { key: 'state', label: 'State', icon: IssueOpenedIcon, values: text('state'), name: capitalized, order: ['open', 'closed'], defaults: ['open'] },
  { key: 'type', label: 'Type', icon: TypographyIcon, values: text('type'), noneLabel: 'No type' },
  { key: 'label', label: 'Label', icon: TagIcon, values: list('labels'), multi: true, noneLabel: 'No labels' },
  { key: 'milestone', label: 'Milestone', icon: MilestoneIcon, values: text('milestone'), noneLabel: 'No milestone' },
  { key: 'assignee', label: 'Assignee', icon: PeopleIcon, values: list('assignees'), multi: true, noneLabel: 'No assignee' },
  { key: 'priority', label: 'Priority', icon: FlameIcon, values: text('priority'), name: capitalized, order: PRIORITIES, noneLabel: 'No priority' },
];

export const ISSUE_DEFAULT_SORT: TableSort = { key: 'opened_at', desc: true };

const priorityRank = (r: Row) => {
  const at = PRIORITIES.indexOf(String(r['priority'] ?? '') as (typeof PRIORITIES)[number]);
  return r['priority'] ? (at === -1 ? PRIORITIES.length : at) : undefined;
};

const muted = (v: unknown) => <span className="text-fg-muted">{v === null || v === undefined || v === '' ? '—' : String(v)}</span>;

const narrow = (v: string) => (v === '' ? muted(null) : <span className="block max-w-28 truncate text-fg-muted" title={v}>{v}</span>);

const chips = (values: string[]) =>
  values.length === 0 ? (
    muted(null)
  ) : (
    <span className="flex max-w-40 items-center gap-1" title={values.join(', ')}>
      <span className="min-w-0 truncate">
        <Label>{values[0]}</Label>
      </span>
      {values.length > 1 && <span className="text-xs text-fg-muted">+{values.length - 1}</span>}
    </span>
  );

function StateCell({ issue }: { issue: Row }) {
  const open = issue['state'] === 'open';
  const { icon: StateIcon, tone } = statusLook(open ? 'open' : 'closed');
  return (
    <span className="inline-flex items-center gap-1.5">
      <StateIcon size={16} aria-hidden="true" className={`${toneClass(tone)} text-(--tone-text)`} />
      {open ? 'Open' : 'Closed'}
    </span>
  );
}

const COLUMNS: Column[] = [
  { key: 'state', header: 'State', cell: (r) => <StateCell issue={r} /> },
  {
    key: 'title',
    header: 'Title',
    truncate: 'fill',
    cell: (r) => (
      <a href={hrefFor('issue', r['id'])} className={`${ENTITY_LINK} block min-w-64 truncate font-semibold text-fg`} title={String(r['title'] ?? '')} onClick={(e) => e.stopPropagation()}>
        {String(r['title'] ?? '')}
      </a>
    ),
  },
  { key: 'type', header: 'Type', cell: (r) => muted(r['type']), hideBelow: 'md' },
  { key: 'priority', header: 'Priority', sortValue: priorityRank, cell: (r) => muted(r['priority'] ? capitalized(String(r['priority'])) : null) },
  { key: 'labels', header: 'Labels', sortValue: (r) => list('labels')(r).join(', ') || undefined, cell: (r) => chips(list('labels')(r)), hideBelow: 'md' },
  { key: 'milestone', header: 'Milestone', cell: (r) => narrow(String(r['milestone'] ?? '')), hideBelow: 'md' },
  { key: 'assignees', header: 'Assignees', sortValue: (r) => list('assignees')(r).join(', ') || undefined, cell: (r) => narrow(list('assignees')(r).join(', ')), hideBelow: 'md' },
  { key: 'opened_at', header: 'Opened', cell: time('opened_at') },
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
];

const matches = (issue: Row, needle: string) =>
  !needle ||
  [issue['id'], issue['title'], issue['milestone'], issue['type'], ...list('labels')(issue), ...list('assignees')(issue)]
    .map((v) => String(v ?? ''))
    .join(' ')
    .toLowerCase()
    .includes(needle);

export function IssueList({ rows }: { rows: Row[] }) {
  const query = useListQuery(ISSUE_FILTERS, ISSUE_DEFAULT_SORT);
  const searched = rows.filter((r) => matches(r, query.needle));
  const shown = applyFilters(searched, ISSUE_FILTERS, query.choice);
  return (
    <div className="space-y-4">
      <FilterBar list={query} rows={searched} searchLabel="Search issues" searchPlaceholder="Search by title, label, milestone or id" />
      <p className="sr-only" aria-live="polite">
        {shown.length} {shown.length === 1 ? 'issue' : 'issues'}
      </p>
      <DataTable
        rows={shown}
        columns={COLUMNS}
        filter={false}
        sort={query.sort}
        onSort={query.setSort}
        onRowClick={(r) => (window.location.hash = hrefFor('issue', r['id']))}
        empty={<FilteredEmpty list={query} noun="issues" />}
      />
    </div>
  );
}

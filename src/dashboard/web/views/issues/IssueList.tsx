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
  listValues,
  matchesSearch,
  statusLook,
  type TableSort,
  textValues,
  time,
  toneClass,
  unpinned,
  type PinShape,
  type TablePins,
  useListQuery,
} from '../../shared/index.ts';
import { Label } from '../../ui/index.ts';

// The engine's ISSUE_STATUSES, in its order: the dashboard's web code may not import the engine (a test keeps the two equal).
export const ISSUE_STATUS_ORDER = ['draft', 'backlog', 'todo', 'in_progress', 'in_review', 'done', 'not_planned', 'duplicate'] as const;

const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;

const capitalized = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);

const words = (v: string) => capitalized(v.replace(/_/g, ' '));

// The status an issue shows: its own, or its state when it has none.
const shownStatus = (r: Row) => String(r['status'] || (r['state'] === 'open' ? 'open' : 'closed'));

export const ISSUE_FILTERS: readonly FilterField[] = [
  { key: 'state', label: 'State', icon: IssueOpenedIcon, values: textValues('state'), name: capitalized, order: ['open', 'closed'], defaults: ['open'] },
  { key: 'status', label: 'Status', icon: IssueOpenedIcon, values: textValues('status'), name: words, order: ISSUE_STATUS_ORDER, noneLabel: 'No status' },
  { key: 'milestone', label: 'Milestone', icon: MilestoneIcon, values: textValues('milestone'), noneLabel: 'No milestone' },
  { key: 'type', label: 'Type', icon: TypographyIcon, values: textValues('type'), noneLabel: 'No type' },
  { key: 'label', label: 'Label', icon: TagIcon, values: listValues('labels'), multi: true, noneLabel: 'No labels' },
  { key: 'assignee', label: 'Assignee', icon: PeopleIcon, values: listValues('assignees'), multi: true, noneLabel: 'No assignee' },
  { key: 'priority', label: 'Priority', icon: FlameIcon, values: textValues('priority'), name: capitalized, order: PRIORITIES, noneLabel: 'No priority' },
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
  const shown = shownStatus(issue);
  const { icon: StateIcon, tone } = statusLook(shown);
  return (
    <span className="inline-flex items-center gap-1.5">
      <StateIcon size={16} aria-hidden="true" className={`${toneClass(tone)} text-(--tone-text)`} />
      {words(shown)}
    </span>
  );
}

const COLUMNS: Column[] = [
  { key: 'priority', header: 'Priority', sortValue: priorityRank, cell: (r) => muted(r['priority'] ? capitalized(String(r['priority'])) : null) },
  { key: 'status', header: 'Status', sortValue: (r) => words(shownStatus(r)), cell: (r) => <StateCell issue={r} /> },
  {
    key: 'title',
    header: 'Title',
    main: true,
    truncate: true,
    cell: (r) => (
      <a href={hrefFor('issue', r['id'])} className={`${ENTITY_LINK} block truncate font-semibold text-fg`} title={String(r['title'] ?? '')} onClick={(e) => e.stopPropagation()}>
        {String(r['title'] ?? '')}
      </a>
    ),
  },
  { key: 'milestone', header: 'Milestone', cell: (r) => narrow(String(r['milestone'] ?? '')), hideBelow: 'xl' },
  { key: 'type', header: 'Type', cell: (r) => muted(r['type']), hideBelow: '2xl' },
  { key: 'labels', header: 'Labels', sortValue: (r) => listValues('labels')(r).join(', ') || undefined, cell: (r) => chips(listValues('labels')(r)), hideBelow: 'lg' },
  { key: 'assignees', header: 'Assignees', sortValue: (r) => listValues('assignees')(r).join(', ') || undefined, cell: (r) => narrow(listValues('assignees')(r).join(', ')), hideBelow: 'lg' },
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

const matches = (issue: Row, needle: string) =>
  matchesSearch(needle, [issue['id'], issue['title'], issue['milestone'], issue['type'], ...listValues('labels')(issue), ...listValues('assignees')(issue)]);

export const ISSUE_PINS: PinShape = { refOf: (r) => ({ kind: 'issue', id: String(r['id']) }), nameOf: (r) => String(r['title'] || r['id']) };

export function IssueList({ rows, pins }: { rows: Row[]; pins?: TablePins }) {
  const query = useListQuery(ISSUE_FILTERS, ISSUE_DEFAULT_SORT);
  const searched = rows.filter((r) => matches(r, query.needle));
  const shown = applyFilters(searched, ISSUE_FILTERS, query.choice);
  const counted = unpinned(shown, pins).length;
  return (
    <div className="space-y-4">
      <FilterBar list={query} rows={searched} searchLabel="Search issues" searchPlaceholder="Search by title, label, milestone or id" />
      <p className="sr-only" aria-live="polite">
        {counted} {counted === 1 ? 'issue' : 'issues'}
      </p>
      <DataTable
        rows={shown}
        columns={COLUMNS}
        filter={false}
        sort={query.sort}
        onSort={query.setSort}
        pins={pins}
        onRowClick={(r) => (window.location.hash = hrefFor('issue', r['id']))}
        empty={<FilteredEmpty list={query} noun="issues" />}
      />
    </div>
  );
}

import type { ReactNode } from 'react';
import { IssueOpenedIcon, MilestoneIcon, PeopleIcon, PersonIcon, TagIcon, TasklistIcon, TypographyIcon, FlameIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import {
  applyFilters,
  type Column,
  DataTable,
  ENTITY_LINK,
  FilterBar,
  FilteredEmpty,
  type FilterField,
  goQuery,
  hrefFor,
  listValues,
  matchesSearch,
  paramValues,
  statusLook,
  type TabField,
  tabCounts,
  type TableSort,
  textValues,
  time,
  toneClass,
  unpinned,
  type PinShape,
  type TablePins,
  useListQuery,
} from '../../shared/index.ts';
import { Label, ProgressBar } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { RemoteIssue, remoteNumber } from './remote.tsx';

// The engine's ISSUE_STATUSES, in its order: the dashboard's web code may not import the engine (a test keeps the two equal).
export const ISSUE_STATUS_ORDER = ['draft', 'backlog', 'todo', 'in_progress', 'in_review', 'done', 'not_planned', 'duplicate'] as const;

export const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;

export const capitalized = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);

export const ISSUE_TABS: TabField = { key: 'state', label: 'State', icon: IssueOpenedIcon, values: textValues('state'), name: capitalized, order: ['open', 'closed'], defaults: ['open'] };

const words = (v: string) => capitalized(v.replace(/_/g, ' '));

// The status an issue shows: its own, or its state when it has none.
const shownStatus = (r: Row) => String(r['status'] || (r['state'] === 'open' ? 'open' : 'closed'));

export const ISSUE_FILTERS: readonly FilterField[] = [
  { key: 'status', label: 'Status', icon: IssueOpenedIcon, values: textValues('status'), name: words, order: ISSUE_STATUS_ORDER, noneLabel: 'No status' },
  { key: 'author', label: 'Author', icon: PersonIcon, values: textValues('author') },
  { key: 'milestone', label: 'Milestone', icon: MilestoneIcon, values: textValues('milestone'), noneLabel: 'No milestone' },
  { key: 'type', label: 'Type', icon: TypographyIcon, values: textValues('type'), noneLabel: 'No type' },
  { key: 'label', label: 'Label', icon: TagIcon, values: listValues('labels'), multi: true, noneLabel: 'No labels' },
  { key: 'assignee', label: 'Assignee', icon: PeopleIcon, values: listValues('assignees'), multi: true, noneLabel: 'No one' },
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
    <span className="flex max-w-32 items-center gap-1" title={values.join(', ')}>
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

function SubIssues({ issue }: { issue: Row }) {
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

const COLUMNS: Column[] = [
  { key: 'priority', header: 'Priority', sortValue: priorityRank, cell: (r) => muted(r['priority'] ? capitalized(String(r['priority'])) : null) },
  { key: 'state', header: 'State', sortValue: (r) => words(shownStatus(r)), cell: (r) => <StateCell issue={r} /> },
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
    header: 'Remote',
    title: "The issue's number on its remote, such as GitHub; empty for an issue kept only in this record",
    sortValue: remoteNumber,
    emptyLast: true,
    hideBelow: 'sm',
    cell: (r) => (
      <span className="text-fg-muted tabular-nums">
        <RemoteIssue row={r} />
      </span>
    ),
  },
  { key: 'milestone', header: 'Milestone', cell: (r) => narrow(String(r['milestone'] ?? '')), hideBelow: 'xl' },
  { key: 'type', header: 'Type', cell: (r) => muted(r['type']), hideBelow: 'laptop' },
  { key: 'labels', header: 'Labels', sortValue: (r) => listValues('labels')(r).join(', ') || undefined, cell: (r) => chips(listValues('labels')(r)), hideBelow: 'lg' },
  { key: 'assignees', header: 'Assignees', sortValue: (r) => listValues('assignees')(r).join(', ') || undefined, cell: (r) => narrow(listValues('assignees')(r).join(', ')), hideBelow: 'monitor' },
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
  { key: 'opened_at', header: 'Opened', cell: time('opened_at'), hideBelow: 'laptop' },
  { key: 'updated_at', header: 'Updated', cell: time('updated_at'), hideBelow: '3xl' },
];

const matches = (issue: Row, needle: string) =>
  matchesSearch(needle, [issue['id'], issue['title'], issue['milestone'], issue['type'], ...listValues('labels')(issue), ...listValues('assignees')(issue)]);

export const ISSUE_PINS: PinShape = { refOf: (r) => ({ kind: 'issue', id: String(r['id']) }), nameOf: (r) => String(r['title'] || r['id']) };

export function IssueList({ rows, pins, action }: { rows: Row[]; pins?: TablePins; action?: ReactNode }) {
  const query = useListQuery(ISSUE_FILTERS, ISSUE_DEFAULT_SORT, ISSUE_TABS);
  const searched = rows.filter((r) => matches(r, query.needle));
  const shown = applyFilters(searched, query.narrowing, query.choice);
  const tab = query.choice[ISSUE_TABS.key]![0]!;
  const tabs = tabCounts(searched, query.narrowing, query.choice, ISSUE_TABS).map(({ value, name, count }) => ({ value, label: `${name} ${count}` }));
  const counted = unpinned(shown, pins).length;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <FilterBar list={query} rows={searched} searchLabel="Search issues" searchPlaceholder="Search by title, label, milestone or id" />
        {action}
      </div>
      <p className="sr-only" aria-live="polite">
        {counted} {tab} {counted === 1 ? 'issue' : 'issues'}
      </p>
      <SegmentedControl label="Issues by state" segments={tabs} value={tab} onChange={(next) => goQuery({ [ISSUE_TABS.key]: paramValues(ISSUE_TABS, [next]) })} />
      <DataTable
        rows={shown}
        columns={COLUMNS}
        filter={false}
        sort={query.sort}
        onSort={query.setSort}
        pins={pins}
        compact
        onRowClick={(r) => (window.location.hash = hrefFor('issue', r['id']))}
        empty={<FilteredEmpty list={query} noun={`${tab} issues`} />}
      />
    </div>
  );
}

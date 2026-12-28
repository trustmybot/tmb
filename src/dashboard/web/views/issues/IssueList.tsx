import { type ReactNode, useMemo } from 'react';
import { IssueOpenedIcon, MilestoneIcon, PeopleIcon, PersonIcon, SyncIcon, TagIcon, TypographyIcon, FlameIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import {
  applyFilters,
  authorName,
  DataTable,
  FilterBar,
  FilteredEmpty,
  type FilterField,
  type FilterPair,
  goQuery,
  hrefFor,
  intentField,
  intentsIn,
  listValues,
  loginAsSpelled,
  matchesSearch,
  paramValues,
  statusLook,
  type TabField,
  tabCounts,
  type TableSort,
  type Tone,
  textValues,
  unpinned,
  type PinShape,
  type TablePins,
  useListQuery,
} from '../../shared/index.ts';
import { BILLING_FIELD } from '../../shared/filters/index.ts';
import { scrollspyStops } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { capitalized, ISSUE_COLUMNS, PRIORITIES, words } from './issueColumns.tsx';
import { SYNC_STATUS_ORDER, syncStatus, syncStatusName } from './remote.tsx';

// The engine's ISSUE_STATUSES, in its order: the dashboard's web code may not import the engine (a test keeps the two equal).
export const ISSUE_STATUS_ORDER = ['draft', 'backlog', 'todo', 'in_progress', 'in_review', 'done', 'not_planned', 'duplicate'] as const;

// The engine's STARTED, which the web code may not import (a test keeps the two equal).
export const STARTED_CATEGORY = 'started';

/** The tabs an issue is under. Active issues are open ones too. */
const tabsOf = (r: Row) => (r['state'] !== 'open' ? ['closed'] : r['status_category'] === STARTED_CATEGORY ? ['open', 'active'] : ['open']);

export const ISSUE_TABS: TabField = { key: 'state', label: 'State', icon: IssueOpenedIcon, values: tabsOf, name: capitalized, order: ['open', 'active', 'closed'], defaults: ['open'] };

/** The assignees the list starts on when an account is selected: its login as the rows spell it, since logins ignore case. */
const startingAssignees = (rows: readonly Row[], account: string): readonly string[] => [loginAsSpelled(rows.flatMap(listValues('assignees')), account)];

const issueFilters = (rows: readonly Row[], account: string | null): readonly FilterField[] => [
  { key: 'status', label: 'Status', icon: IssueOpenedIcon, values: textValues('status'), name: words, order: ISSUE_STATUS_ORDER, noneLabel: 'No status' },
  { key: 'author', label: 'Author', icon: PersonIcon, values: textValues('author'), name: authorName },
  { key: 'milestone', label: 'Milestone', icon: MilestoneIcon, values: textValues('milestone'), noneLabel: 'No milestone' },
  intentField(intentsIn(rows)),
  BILLING_FIELD,
  { key: 'type', label: 'Type', icon: TypographyIcon, values: textValues('type'), noneLabel: 'No type' },
  { key: 'label', label: 'Label', icon: TagIcon, values: listValues('labels'), multi: true, noneLabel: 'No labels' },
  { key: 'assignee', label: 'Assignee', icon: PeopleIcon, values: listValues('assignees'), multi: true, noneLabel: 'No one', defaults: account === null ? [] : startingAssignees(rows, account) },
  { key: 'priority', label: 'Priority', icon: FlameIcon, values: textValues('priority'), name: capitalized, order: PRIORITIES, noneLabel: 'No priority' },
  { key: 'sync', label: 'Sync', icon: SyncIcon, values: (row) => [syncStatus(row)], name: syncStatusName, order: SYNC_STATUS_ORDER },
];

export const ISSUE_FILTERS = issueFilters([], null);

/** The filters a reader narrows together: the kind of work, the people, the progress and the goal. */
export const ISSUE_FILTER_PAIRS: readonly FilterPair[] = [
  ['type', 'label'],
  ['author', 'assignee'],
  ['status', 'priority'],
  ['milestone', 'intent'],
];

/** The tone of each of the engine's status categories; none of them means failed. */
const CATEGORY_TONE: Readonly<Record<string, Tone>> = { [STARTED_CATEGORY]: 'run', completed: 'ok', backlog: 'neutral', planned: 'neutral', not_planned: 'neutral', duplicate: 'neutral' };

/** A row's hover highlight tone, by its status category, or by its state when it has none. */
export const issueTone = (r: Row): Tone => CATEGORY_TONE[String(r['status_category'] ?? '')] ?? statusLook(r['state']).tone;

export const ISSUE_DEFAULT_SORT: TableSort = { key: 'opened_at', desc: true };

const matches = (issue: Row, needle: string) =>
  matchesSearch(needle, [issue['id'], issue['title'], issue['milestone'], issue['type'], ...listValues('labels')(issue), ...listValues('assignees')(issue)]);

export const ISSUE_PINS: PinShape = { refOf: (r) => ({ kind: 'issue', id: String(r['id']) }), nameOf: (r) => String(r['title'] || r['id']) };

/** `account` is the selected account, whose issues the Assignee filter starts on until the address names an assignee. */
export function IssueList({ rows, pins, action, account = null }: { rows: Row[]; pins?: TablePins; action?: ReactNode; account?: string | null }) {
  const fields = useMemo(() => issueFilters(rows, account), [rows, account]);
  const query = useListQuery(fields, ISSUE_DEFAULT_SORT, ISSUE_TABS);
  const searched = rows.filter((r) => matches(r, query.needle));
  const shown = applyFilters(searched, query.narrowing, query.choice);
  const tab = query.choice[ISSUE_TABS.key]![0]!;
  const tabs = tabCounts(searched, query.narrowing, query.choice, ISSUE_TABS).map(({ value, name, count }) => ({ value, label: `${name} ${count}` }));
  const counted = unpinned(shown, pins).length;
  return (
    <div className="space-y-4" {...scrollspyStops('Issue')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <FilterBar list={query} rows={searched} searchLabel="Search issues" searchPlaceholder="Search by title, label, milestone or id" pairs={ISSUE_FILTER_PAIRS} />
        {action}
      </div>
      <p className="sr-only" aria-live="polite">
        {counted} {tab} {counted === 1 ? 'issue' : 'issues'}
      </p>
      <SegmentedControl data-tour="issue-tabs" label="Issues by state" segments={tabs} value={tab} onChange={(next) => goQuery({ [ISSUE_TABS.key]: paramValues(ISSUE_TABS, [next]) })} />
      <DataTable
        rows={shown}
        columns={ISSUE_COLUMNS}
        filter={false}
        sort={query.sort}
        onSort={query.setSort}
        pins={pins}
        compact
        rowTone={issueTone}
        onRowClick={(r) => (window.location.hash = hrefFor('issue', r['id']))}
        empty={<FilteredEmpty list={query} noun={`${tab} issues`} />}
      />
    </div>
  );
}

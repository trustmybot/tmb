import { type ReactNode, useMemo } from 'react';
import { IssueOpenedIcon, MilestoneIcon, PeopleIcon, SyncIcon, TagIcon } from '@primer/octicons-react';
import type { BatchChange, Row } from '../../api/index.ts';
import {
  applyFilters,
  AUTHOR_FIELD,
  BILLING_FIELD,
  type Changing,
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
  matchesSearch,
  paramValues,
  rowId,
  type SortChoice,
  type TabField,
  tabCounts,
  type TableSort,
  textValues,
  unpinned,
  type PinnedRows,
  type PinnedShape,
  useChosenRepo,
  useKeptPlaces,
  useListQuery,
  useOrderedRows,
  useSelecting,
} from '../../shared/index.ts';
import { scrollspyStops } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { batchButtons } from './batchButtons.tsx';
import { changeWords, withChanges } from './collected.ts';
import { assigneeMark, authorMark, milestoneMark, priorityMark, statusAndPriorityMark, statusMark, syncMark, typeMark } from './filterMarks.tsx';
import { ISSUE_LIST_COLUMNS } from './issueColumns.tsx';
import { issueRow } from './issueRow.tsx';
import { PriorityIcon, StatusAndPriorityIcon } from './IssueStatusCircle.tsx';
import { capitalized, ISSUE_STATUS_ORDER, NEWEST_FIRST, PRIORITIES, STARTED_CATEGORY, words } from './issueWords.ts';
import { SYNC_STATUS_ORDER, syncStatus, syncStatusName } from './remote.tsx';
import { OTHER_TYPE_ICON } from './TypeIcon.tsx';

/** The tabs an issue is under. Active issues are open ones too. */
const tabsOf = (r: Row) => (r['state'] !== 'open' ? ['closed'] : r['status_category'] === STARTED_CATEGORY ? ['open', 'active'] : ['open']);

export const ISSUE_TABS: TabField = { key: 'state', label: 'State', icon: IssueOpenedIcon, values: tabsOf, name: capitalized, order: ['open', 'active', 'closed'], defaults: ['open'] };

/** The assignees the list starts on when an account is selected: its login as the rows spell it, since logins ignore case. */
const startingAssignees = (rows: readonly Row[], account: string): readonly string[] => [loginAsSpelled(rows.flatMap(listValues('assignees')), account)];

/** An issue's type in the one spelling the record's reads count it by, whatever the case it is stored in. */
const typeOf = textValues('type_spelled');

/** The filters, in the order their buttons stand. */
export const issueFilters = (rows: readonly Row[], account: string | null): readonly FilterField[] => [
  { key: 'status', label: 'Status', icon: IssueOpenedIcon, values: textValues('status'), name: words, order: ISSUE_STATUS_ORDER, noneLabel: 'No status', mark: statusMark(rows) },
  { key: 'priority', label: 'Priority', icon: PriorityIcon, values: textValues('priority'), name: capitalized, order: PRIORITIES, noneLabel: 'No priority', mark: priorityMark },
  { key: 'type', label: 'Type', icon: OTHER_TYPE_ICON, values: typeOf, valueNamed: (named) => rows.flatMap(typeOf).find((type) => type.toLowerCase() === named.toLowerCase()) ?? named, noneLabel: 'No type', mark: typeMark },
  { key: 'milestone', label: 'Milestone', icon: MilestoneIcon, values: textValues('milestone'), noneLabel: 'No milestone', mark: milestoneMark },
  { key: 'label', label: 'Label', icon: TagIcon, values: listValues('labels'), multi: true, noneLabel: 'No labels' },
  { ...AUTHOR_FIELD, mark: authorMark },
  { key: 'assignee', label: 'Assignee', icon: PeopleIcon, values: listValues('assignees'), multi: true, noneLabel: 'No one', mark: assigneeMark, defaults: account === null ? [] : startingAssignees(rows, account) },
  intentField(intentsIn(rows)),
  BILLING_FIELD,
  { key: 'sync', label: 'Sync', icon: SyncIcon, values: (row) => [syncStatus(row)], name: syncStatusName, order: SYNC_STATUS_ORDER, mark: syncMark },
];

export const ISSUE_FILTERS = issueFilters([], null);

/** The filters chosen by wheel picker, as an issue holds one value of each; those it can hold several of are drop-down lists. Assignee shares its author's button. */
const issueFilterWheels = (rows: readonly Row[]): readonly FilterWheels[] => [
  { keys: ['status', 'priority'], icon: StatusAndPriorityIcon, markBoth: statusAndPriorityMark(rows) },
  { keys: ['milestone', 'type'], icon: MilestoneIcon },
  { keys: ['author', 'assignee'], icon: PeopleIcon },
  { keys: ['intent'] },
  { keys: ['sync'] },
];

export const ISSUE_FILTER_WHEELS = issueFilterWheels([]);

/** The Sort menu's choices, the default first. Priorities are ranked from the most urgent, so the highest stand first in ascending order. */
export const ISSUE_SORTS: readonly [SortChoice, ...SortChoice[]] = [
  { name: 'Newest first', sort: NEWEST_FIRST },
  { name: 'Oldest first', sort: { key: 'opened_at', desc: false } },
  { name: 'Recently updated', sort: { key: 'updated_at', desc: true } },
  { name: 'Least recently updated', sort: { key: 'updated_at', desc: false } },
  { name: 'Highest priority', sort: { key: 'priority', desc: false } },
  { name: 'Lowest priority', sort: { key: 'priority', desc: true } },
  { name: 'Status', sort: { key: 'state', desc: false } },
];

/** The sort the address names, or the default when it names no column an issue has. */
const knownSort = (sort: TableSort) => (ISSUE_LIST_COLUMNS.some(({ key }) => key === sort.key) ? sort : NEWEST_FIRST);

const matches = (issue: Row, needle: string) =>
  matchesSearch(needle, [issue['id'], issue['title'], issue['milestone'], issue['type'], ...listValues('labels')(issue), ...listValues('assignees')(issue)]);

export const ISSUE_PINS: PinnedShape = { refOf: (r) => ({ kind: 'issue', id: String(r['id']) }) };

/** `account` is the selected account, whose issues the Assignee filter starts on until the address names an assignee. Without `changing` no issue can be selected. */
export function IssueList({ rows, pins, actions, account = null, changing }: { rows: Row[]; pins?: PinnedRows; actions?: ReactNode; account?: string | null; changing?: Changing<BatchChange> }) {
  const fields = useMemo(() => issueFilters(rows, account), [rows, account]);
  const wheels = useMemo(() => issueFilterWheels(rows), [rows]);
  const query = useListQuery(fields, NEWEST_FIRST, ISSUE_TABS);
  const searched = rows.filter((r) => matches(r, query.needle));
  const shown = applyFilters(searched, query.narrowing, query.choice);
  const tab = query.choice[ISSUE_TABS.key]![0]!;
  const tabs = tabCounts(searched, query.narrowing, query.choice, ISSUE_TABS).map(({ value, name, count }) => ({ value, label: name, count }));
  const sort = knownSort(query.sort);
  const ordered = useOrderedRows(unpinned(shown, pins), ISSUE_LIST_COLUMNS, sort, NEWEST_FIRST);
  const chosenRepo = useChosenRepo();
  const places = useKeptPlaces({ pinned: pins?.rows ?? [], listed: ordered }, rows, JSON.stringify([query.choice, query.needle, sort, chosenRepo]), (changing?.collected.changes.size ?? 0) > 0);
  const counted = places.listed.length;
  const rowOf = (issue: Row) => issueRow(withChanges(issue, changing?.collected.changes.get(rowId(issue))), sort);
  const selecting = useSelecting({ changing, noun: 'issue', places, rowOf, wordsOf: changeWords, buttons: (selected) => batchButtons(pins, selected) });
  return (
    <div className="space-y-4" {...scrollspyStops('Issue')}>
      <p className="sr-only" aria-live="polite">
        {counted} {tab} {counted === 1 ? 'issue' : 'issues'}
      </p>
      <ListRows
        header={
          <>
            <ListHeader
              list={query}
              filters={fields}
              wheels={wheels}
              rows={searched}
              searchLabel="Search issues"
              searchPlaceholder="Search by title, label, milestone or id"
              tabs={<SegmentedControl data-tour="issue-tabs" label="Issues by state" segments={tabs} value={tab} onChange={(next) => goQuery({ [ISSUE_TABS.key]: paramValues(ISSUE_TABS, [next]) })} />}
              sort={{ choices: ISSUE_SORTS, sort, columns: ISSUE_LIST_COLUMNS }}
              actions={actions}
              {...selecting.header}
            />
            {selecting.report}
          </>
        }
        {...places}
        rowOf={rowOf}
        selection={selecting.selection}
        empty={<FilteredEmpty list={query} noun={`${tab} issues`} />}
      />
    </div>
  );
}

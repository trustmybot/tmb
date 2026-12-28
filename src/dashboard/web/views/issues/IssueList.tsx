import { type ReactNode, useMemo, useRef } from 'react';
import { IssueOpenedIcon, MilestoneIcon, PeopleIcon, PersonIcon, ProjectIcon, SyncIcon, TagIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import {
  applyFilters,
  authorName,
  BILLING_FIELD,
  FilteredEmpty,
  type FilterField,
  type FilterWheels,
  goQuery,
  intentField,
  intentsIn,
  ListHeader,
  listValues,
  loginAsSpelled,
  matchesSearch,
  paramValues,
  type SortChoice,
  statusLook,
  type TabField,
  tabCounts,
  type TableSort,
  type Tone,
  textValues,
  unpinned,
  type PinnedRows,
  type PinnedShape,
  useChosenRepo,
  useListQuery,
  useOrderedRows,
} from '../../shared/index.ts';
import { scrollspyStops } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { BatchReport } from './BatchReport.tsx';
import { assigneeMark, authorMark, billingMark, milestoneMark, priorityMark, statusMark, syncMark, typeMark } from './filterMarks.tsx';
import { ISSUE_LIST_COLUMNS } from './issueColumns.tsx';
import { IssueRows } from './IssueRows.tsx';
import { PriorityIcon, StatusAndPriorityIcon } from './IssueStatusCircle.tsx';
import { capitalized, ISSUE_STATUS_ORDER, NEWEST_FIRST, PRIORITIES, STARTED_CATEGORY, words } from './issueWords.ts';
import { SYNC_STATUS_ORDER, syncStatus, syncStatusName } from './remote.tsx';
import { useKeptPlaces } from './keptPlaces.ts';
import { selectingHeader, SelectIssues, useSelecting } from './SelectingHeader.tsx';
import type { Changing } from './selection.ts';
import { OTHER_TYPE_ICON } from './TypeIcon.tsx';

/** The tabs an issue is under. Active issues are open ones too. */
const tabsOf = (r: Row) => (r['state'] !== 'open' ? ['closed'] : r['status_category'] === STARTED_CATEGORY ? ['open', 'active'] : ['open']);

export const ISSUE_TABS: TabField = { key: 'state', label: 'State', icon: IssueOpenedIcon, values: tabsOf, name: capitalized, order: ['open', 'active', 'closed'], defaults: ['open'] };

/** The assignees the list starts on when an account is selected: its login as the rows spell it, since logins ignore case. */
const startingAssignees = (rows: readonly Row[], account: string): readonly string[] => [loginAsSpelled(rows.flatMap(listValues('assignees')), account)];

const PROJECT_FIELD: FilterField = { key: 'project', label: 'Project', icon: ProjectIcon, values: listValues('projects'), multi: 'any', noneLabel: 'No project' };

/** Offered only once a row is in a Project, so that an unused filter takes no room. */
const projectFilter = (rows: readonly Row[]): readonly FilterField[] =>
  rows.some((row) => PROJECT_FIELD.values(row).length > 0) ? [PROJECT_FIELD] : [];

/** The filters, in the order their buttons stand. */
const issueFilters = (rows: readonly Row[], account: string | null): readonly FilterField[] => [
  { key: 'status', label: 'Status', icon: IssueOpenedIcon, values: textValues('status'), name: words, order: ISSUE_STATUS_ORDER, noneLabel: 'No status', mark: statusMark(rows) },
  { key: 'priority', label: 'Priority', icon: PriorityIcon, values: textValues('priority'), name: capitalized, order: PRIORITIES, noneLabel: 'No priority', mark: priorityMark },
  { key: 'type', label: 'Type', icon: OTHER_TYPE_ICON, values: textValues('type'), noneLabel: 'No type', mark: typeMark },
  { key: 'milestone', label: 'Milestone', icon: MilestoneIcon, values: textValues('milestone'), noneLabel: 'No milestone', mark: milestoneMark },
  { key: 'label', label: 'Label', icon: TagIcon, values: listValues('labels'), multi: true, noneLabel: 'No labels' },
  ...projectFilter(rows),
  { key: 'author', label: 'Author', icon: PersonIcon, values: textValues('author'), name: authorName, mark: authorMark },
  { key: 'assignee', label: 'Assignee', icon: PeopleIcon, values: listValues('assignees'), multi: true, noneLabel: 'No one', mark: assigneeMark, defaults: account === null ? [] : startingAssignees(rows, account) },
  intentField(intentsIn(rows)),
  { ...BILLING_FIELD, mark: billingMark },
  { key: 'sync', label: 'Sync', icon: SyncIcon, values: (row) => [syncStatus(row)], name: syncStatusName, order: SYNC_STATUS_ORDER, mark: syncMark },
];

export const ISSUE_FILTERS = issueFilters([], null);

/** The filters chosen by wheel picker, as an issue holds one value of each; those it can hold several of are drop-down lists. Assignee shares its author's button. */
export const ISSUE_FILTER_WHEELS: readonly FilterWheels[] = [
  { keys: ['status', 'priority'], icon: StatusAndPriorityIcon },
  { keys: ['type', 'milestone'], icon: OTHER_TYPE_ICON },
  { keys: ['author', 'assignee'], icon: PeopleIcon },
  { keys: ['intent'] },
  { keys: ['sync'] },
];

/** The tone of each of the engine's status categories; none of them means failed. */
const CATEGORY_TONE: Readonly<Record<string, Tone>> = { [STARTED_CATEGORY]: 'run', completed: 'ok', backlog: 'neutral', planned: 'neutral', not_planned: 'neutral', duplicate: 'neutral' };

/** A row's hover highlight tone, by its status category, or by its state when it has none. */
export const issueTone = (r: Row): Tone => CATEGORY_TONE[String(r['status_category'] ?? '')] ?? statusLook(r['state']).tone;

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
export function IssueList({ rows, pins, actions, account = null, changing }: { rows: Row[]; pins?: PinnedRows; actions?: ReactNode; account?: string | null; changing?: Changing }) {
  const fields = useMemo(() => issueFilters(rows, account), [rows, account]);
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
  const box = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLSpanElement>(null);
  const showing = [...places.pinned, ...places.listed];
  const isSelecting = useSelecting(changing, showing, box);
  return (
    <div className="space-y-4" {...scrollspyStops('Issue')}>
      <p className="sr-only" aria-live="polite">
        {counted} {tab} {counted === 1 ? 'issue' : 'issues'}
      </p>
      <IssueRows
        header={
          <>
            <ListHeader
              list={query}
              filters={fields}
              wheels={ISSUE_FILTER_WHEELS}
              rows={searched}
              searchLabel="Search issues"
              searchPlaceholder="Search by title, label, milestone or id"
              tabs={<SegmentedControl data-tour="issue-tabs" look="plain" label="Issues by state" segments={tabs} value={tab} onChange={(next) => goQuery({ [ISSUE_TABS.key]: paramValues(ISSUE_TABS, [next]) })} />}
              sort={{ choices: ISSUE_SORTS, sort, columns: ISSUE_LIST_COLUMNS }}
              actions={actions}
              select={changing && <SelectIssues {...changing} showing={showing} box={box} />}
              selecting={changing && isSelecting ? selectingHeader({ ...changing, showing, pins, words }) : null}
            />
            {changing && <BatchReport result={changing.batch.progress === null ? changing.batch.result : null} onDismiss={changing.batch.dismiss} />}
          </>
        }
        {...places}
        sort={sort}
        changes={changing?.collected.changes}
        selection={changing && isSelecting ? { ids: changing.selection.ids, isBusy: changing.batch.progress !== null, press: changing.selection.press } : null}
        rowTone={issueTone}
        empty={<FilteredEmpty list={query} noun={`${tab} issues`} />}
      />
    </div>
  );
}

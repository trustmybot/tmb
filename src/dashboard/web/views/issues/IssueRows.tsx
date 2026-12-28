// The Issues page's list: a two-line row per issue, its title and labels first and its other facts quieter below.
import { MilestoneIcon } from '@primer/octicons-react';
import { type KeyboardEvent, type MouseEvent, type ReactNode, useId, useMemo } from 'react';
import type { Row } from '../../api/index.ts';
import { authorCell, authorOf, Avatar, ENTITY_LINK, FOCUS_RING, hrefFor, listValues, opensOnRow, type PinnedRows, PINNED_LABEL, plannerColumn, plannersOf, type TableSort, time, type Tone, unpinned, useOrderedRows } from '../../shared/index.ts';
import { Box, Label } from '../../ui/index.ts';
import { ISSUE_LIST_COLUMNS, SubIssues, TaskCount } from './issueColumns.tsx';
import { IssueStatusCircle } from './IssueStatusCircle.tsx';
import { capitalized, NEWEST_FIRST } from './issueWords.ts';
import { Named } from './NamedIcon.tsx';
import { RemoteIssue, SyncMark } from './remote.tsx';
import { SelectBox } from './SelectBox.tsx';
import { TypeIcon } from './TypeIcon.tsx';

/** Room for the logo's tile alone: the name after it is cut away for the eye, and stays on hover and for a screen reader. */
const TILE_ONLY = 'w-6.5 overflow-x-clip';
const PLANNER = plannerColumn(undefined);

/** Lets a label longer than a narrow row wrap inside its chip. */
const WHOLE_LABEL = 'inline-flex max-w-full align-middle *:h-auto *:min-h-5 *:whitespace-normal *:wrap-anywhere';

const present = (value: unknown) => value !== null && value !== undefined && value !== '';

function TitleLine({ issue }: { issue: Row }) {
  return (
    <div data-issue-title="" className="text-base leading-6 wrap-anywhere">
      <a href={hrefFor('issue', issue['id'])} className={`${ENTITY_LINK} font-semibold text-fg`} onClick={(e) => e.stopPropagation()}>
        {String(issue['title'] ?? '')}
      </a>
      {listValues('labels')(issue).map((label) => (
        <span key={label}>
          {' '}
          <span data-issue-label="" className={WHOLE_LABEL}>
            <Label>{label}</Label>
          </span>
        </span>
      ))}
    </div>
  );
}

function FactsLine({ issue, ageBy }: { issue: Row; ageBy: 'opened_at' | 'updated_at' }) {
  const taskCount = Number(issue['task_count'] ?? 0);
  return (
    <div data-issue-facts="" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
      {present(issue['priority']) && <span>{capitalized(String(issue['priority']))}</span>}
      {present(issue['type']) && <TypeIcon type={String(issue['type'])} />}
      <span className="inline-flex min-w-0 items-center gap-1 tabular-nums">
        <SyncMark row={issue} />
        <RemoteIssue row={issue} />
      </span>
      {authorOf(issue) !== null && authorCell(issue)}
      {present(issue[ageBy]) && (
        <span>
          {ageBy === 'updated_at' ? 'updated' : 'opened'} {time(ageBy)(issue)}
        </span>
      )}
      {present(issue['milestone']) && (
        <span className="inline-flex min-w-0 items-center gap-1" title="Milestone">
          <MilestoneIcon size={14} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 wrap-anywhere">{String(issue['milestone'])}</span>
        </span>
      )}
      {taskCount > 0 && (
        <Named name={`${Number(issue['tasks_done'] ?? 0)} of ${taskCount} tasks closed`} data-issue-tasks="">
          <TaskCount issue={issue} />
        </Named>
      )}
      <SubIssues issue={issue} />
    </div>
  );
}

function People({ issue }: { issue: Row }) {
  const assignees = listValues('assignees')(issue);
  const planned = plannersOf(issue).length > 0;
  if (!planned && assignees.length === 0) return null;
  return (
    <div data-issue-people="" className="flex max-w-20 shrink-0 flex-wrap items-center justify-end gap-1 text-xs @min-[40rem]:max-w-none">
      {planned && <div className={TILE_ONLY}>{PLANNER.cell!(issue)}</div>}
      {assignees.map((login) => (
        <Named key={login} name={`Assigned to ${login}`} data-issue-assignee={login}>
          <Avatar author={login} size="small" />
        </Named>
      ))}
    </div>
  );
}

/** The rows' checkboxes, while rows are being selected. */
export interface RowsSelection {
  ids: ReadonlySet<string>;
  /** Set while a change of the selected issues runs. */
  isBusy: boolean;
  /** A press on a row, with every row's id in the order shown. */
  press: (id: string, press: { isRange: boolean; shown: readonly string[] }) => void;
}

/** What makes a whole row turn its checkbox over, by a click or Space, and select a range with Shift; Enter still opens its page. */
const selectsOnRow = (press: (isRange: boolean) => void, open: () => void) => ({
  tabIndex: 0,
  // Shift and a click would mark the text between the two rows.
  onMouseDown: (e: MouseEvent) => {
    if (e.shiftKey) e.preventDefault();
  },
  onClick: (e: MouseEvent) => press(e.shiftKey),
  onKeyDown: (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    if (e.key === ' ') press(e.shiftKey);
    else open();
  },
});

type IssueRowsProps = {
  rows: Row[];
  /** The list's own header, over the rows in the same card. */
  header?: ReactNode;
  /** One of ISSUE_LIST_COLUMNS by its key, and the direction. */
  sort: TableSort;
  /** Pinned rows drawn above the list whatever its filters and sort. */
  pins?: PinnedRows;
  selection?: RowsSelection | null;
  /** A row's tone for its hover highlight. */
  rowTone: (row: Row) => Tone;
  /** Shown in place of the rows when none is left. */
  empty: ReactNode;
};

export function IssueRows({ rows, header, sort, pins, selection = null, rowTone, empty }: IssueRowsProps) {
  const pinnedLabel = useId();
  const listed = useMemo(() => unpinned(rows, pins), [rows, pins]);
  const ordered = useOrderedRows(listed, ISSUE_LIST_COLUMNS, sort, NEWEST_FIRST);
  const ageBy = sort.key === 'updated_at' ? 'updated_at' : 'opened_at';
  const shown = [...(pins?.rows ?? []), ...ordered].map((issue) => String(issue['id']));
  const renderRow = (issue: Row, pinned: boolean) => {
    const id = String(issue['id']);
    const isSelected = selection?.ids.has(id) ?? false;
    const open = () => (window.location.hash = hrefFor('issue', id));
    const press = (isRange: boolean) => {
      if (!selection?.isBusy) selection?.press(id, { isRange, shown });
    };
    return (
      <li
        key={id}
        data-hover-highlight-row=""
        data-hover-highlight-tone={rowTone(issue)}
        data-pinned-row={pinned ? '' : undefined}
        data-selected-row={isSelected ? '' : undefined}
        className={`tmb-row-hover flex cursor-pointer items-start gap-2 border-t border-(--tmb-line) px-3 py-2 transition-colors first:border-t-0 ${isSelected ? 'bg-(--control-transparent-bgColor-selected)' : ''} ${FOCUS_RING}`}
        {...(selection ? selectsOnRow(press, open) : opensOnRow(open))}
      >
        {selection && (
          <span className="flex h-6 shrink-0 items-center">
            <SelectBox name={`Select ${String(issue['title'] || id)}`} held={isSelected ? 'all' : 'none'} disabled={selection.isBusy} />
          </span>
        )}
        {pinned && <span className="sr-only">Pinned</span>}
        <span className="flex h-6 shrink-0 items-center">
          <IssueStatusCircle issue={issue} />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <TitleLine issue={issue} />
          <FactsLine issue={issue} ageBy={ageBy} />
        </div>
        <People issue={issue} />
      </li>
    );
  };
  const hasPinned = pins !== undefined && pins.rows.length > 0;
  return (
    <Box className="text-sm">
      {header}
      <div className="@container overflow-hidden rounded-b-card">
        {hasPinned && (
          <>
            <p id={pinnedLabel} className="tmb-pinned-label">
              {PINNED_LABEL}
            </p>
            <ul role="list" aria-labelledby={pinnedLabel} data-pinned-rows="" className="border-b border-(--tmb-line-strong)">
              {pins.rows.map((issue) => renderRow(issue, true))}
            </ul>
          </>
        )}
        {ordered.length > 0 ? <ul role="list">{ordered.map((issue) => renderRow(issue, false))}</ul> : empty}
      </div>
    </Box>
  );
}

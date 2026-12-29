// The Issues page's list: a two-line row per issue, its title and labels first and its other facts quieter below.
import { MilestoneIcon, PencilIcon } from '@primer/octicons-react';
import { Fragment, type KeyboardEvent, type MouseEvent, type ReactNode, useId } from 'react';
import type { Row } from '../../api/index.ts';
import { authorCell, authorOf, Avatar, ENTITY_LINK, FOCUS_RING, hrefFor, listValues, opensOnRow, PINNED_LABEL, plannerColumn, plannersOf, type TableSort, type Tone } from '../../shared/index.ts';
import { Box, Label, RelativeTime } from '../../ui/index.ts';
import { type CollectedChanges, changeWords, withChanges } from './collected.ts';
import { SubIssues, TaskCount } from './issueColumns.tsx';
import { IssueStatusCircle } from './IssueStatusCircle.tsx';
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

/** What waits to be saved on a row, in words. */
const NotSaved = ({ changes }: { changes: readonly string[] }) => (
  <span data-issue-changes="" title="Not saved yet" className="inline-flex min-w-0 items-center gap-2 font-semibold text-fg">
    <PencilIcon size={14} aria-hidden="true" className="shrink-0" />
    <span className="sr-only">Not saved yet: </span>
    <span className="min-w-0 wrap-anywhere">
      {changes.map((change, i) => (
        <Fragment key={change}>
          {i > 0 && ', '}
          <span data-issue-change="">{change}</span>
        </Fragment>
      ))}
    </span>
  </span>
);

function FactsLine({ issue, ageBy, changes }: { issue: Row; ageBy: 'opened_at' | 'updated_at'; changes: readonly string[] }) {
  const taskCount = Number(issue['task_count'] ?? 0);
  return (
    <div data-issue-facts="" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
      {present(issue['type']) && <TypeIcon type={String(issue['type'])} />}
      <span className="inline-flex min-w-0 items-center gap-1 tabular-nums">
        <SyncMark row={issue} />
        <RemoteIssue row={issue} />
      </span>
      {authorOf(issue) !== null && authorCell(issue)}
      {present(issue[ageBy]) && <RelativeTime value={issue[ageBy]} event={ageBy === 'updated_at' ? 'Updated' : 'Opened'} />}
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
      {changes.length > 0 && <NotSaved changes={changes} />}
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
  /** The rows drawn above the list, whatever its filters and sort. */
  pinned: readonly Row[];
  /** The list's rows, in order. */
  listed: readonly Row[];
  /** The list's own header, over the rows in the same card. */
  header?: ReactNode;
  /** The sort the rows are in, by a key of ISSUE_LIST_COLUMNS. */
  sort: TableSort;
  /** The changes chosen and not saved, which their rows show. */
  changes?: CollectedChanges;
  selection?: RowsSelection | null;
  /** A row's tone for its hover highlight. */
  rowTone: (row: Row) => Tone;
  /** Shown in place of the rows when none is left. */
  empty: ReactNode;
};

export function IssueRows({ pinned, listed, header, sort, changes, selection = null, rowTone, empty }: IssueRowsProps) {
  const pinnedLabel = useId();
  const ageBy = sort.key === 'updated_at' ? 'updated_at' : 'opened_at';
  const shown = [...pinned, ...listed].map((issue) => String(issue['id']));
  const renderRow = (saved: Row, isPinned: boolean) => {
    const id = String(saved['id']);
    const chosen = changes?.get(id);
    const issue = withChanges(saved, chosen);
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
        data-pinned-row={isPinned ? '' : undefined}
        data-selected-row={isSelected ? '' : undefined}
        className={`tmb-row-hover flex cursor-pointer items-start gap-2 border-t border-(--tmb-line) px-3 py-2 transition-colors first:border-t-0 ${isSelected ? 'bg-(--control-transparent-bgColor-selected)' : ''} ${FOCUS_RING}`}
        {...(selection ? selectsOnRow(press, open) : opensOnRow(open))}
      >
        {selection && (
          <span className="flex h-6 shrink-0 items-center">
            <SelectBox name={`Select ${String(issue['title'] || id)}`} held={isSelected ? 'all' : 'none'} disabled={selection.isBusy} />
          </span>
        )}
        {isPinned && <span className="sr-only">Pinned</span>}
        <span className="flex h-6 shrink-0 items-center">
          <IssueStatusCircle issue={issue} />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <TitleLine issue={issue} />
          <FactsLine issue={issue} ageBy={ageBy} changes={chosen ? changeWords(chosen) : []} />
        </div>
        <People issue={issue} />
      </li>
    );
  };
  return (
    <Box className="text-sm">
      {header}
      <div className="@container overflow-hidden rounded-b-card">
        {pinned.length > 0 && (
          <>
            <p id={pinnedLabel} className="tmb-pinned-label">
              {PINNED_LABEL}
            </p>
            <ul role="list" aria-labelledby={pinnedLabel} data-pinned-rows="" className="border-b border-(--tmb-line-strong)">
              {pinned.map((issue) => renderRow(issue, true))}
            </ul>
          </>
        )}
        {listed.length > 0 ? <ul role="list">{listed.map((issue) => renderRow(issue, false))}</ul> : empty}
      </div>
    </Box>
  );
}

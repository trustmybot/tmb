// The Issues page's list: a two-line row per issue, its title and labels first and its other facts quieter below.
import { BeakerIcon, BookIcon, BugIcon, CheckboxIcon, DiamondIcon, type Icon, MilestoneIcon, RocketIcon, TelescopeIcon, ToolsIcon, ZapIcon } from '@primer/octicons-react';
import { type ReactNode, useId, useMemo } from 'react';
import type { Row } from '../../api/index.ts';
import { authorCell, authorOf, Avatar, ENTITY_LINK, FOCUS_RING, hrefFor, listValues, opensOnRow, PinButton, PINNED_LABEL, plannerColumn, plannersOf, type TablePins, type TableSort, time, type Tone, unpinned, useOrderedRows } from '../../shared/index.ts';
import { Box, Flash, Label } from '../../ui/index.ts';
import { ISSUE_LIST_COLUMNS, SubIssues, TaskCount } from './issueColumns.tsx';
import { IssueStatusCircle } from './IssueStatusCircle.tsx';
import { capitalized, NEWEST_FIRST } from './issueWords.ts';
import { Named } from './NamedIcon.tsx';
import { RemoteIssue, SyncMark } from './remote.tsx';

const TYPE_ICONS: Readonly<Record<string, Icon>> = {
  bug: BugIcon,
  feature: RocketIcon,
  improvement: ZapIcon,
  docs: BookIcon,
  test: BeakerIcon,
  chore: ToolsIcon,
  research: TelescopeIcon,
  task: CheckboxIcon,
};
const OTHER_TYPE_ICON = DiamondIcon;

function TypeIcon({ type }: { type: string }) {
  const IconOfType = TYPE_ICONS[type.toLowerCase()] ?? OTHER_TYPE_ICON;
  return (
    <Named name={capitalized(type)} data-issue-type={type}>
      <IconOfType size={14} aria-hidden="true" />
    </Named>
  );
}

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

type IssueRowsProps = {
  rows: Row[];
  /** The list's own header, over the rows in the same card. */
  header?: ReactNode;
  /** One of ISSUE_LIST_COLUMNS by its key, and the direction. */
  sort: TableSort;
  /** Pinned rows drawn above the list whatever its filters and sort, and a pin button on each row. */
  pins?: TablePins;
  /** A row's tone for its hover highlight. */
  rowTone: (row: Row) => Tone;
  /** Shown in place of the rows when none is left. */
  empty: ReactNode;
};

export function IssueRows({ rows, header, sort, pins, rowTone, empty }: IssueRowsProps) {
  const pinnedLabel = useId();
  const listed = useMemo(() => unpinned(rows, pins), [rows, pins]);
  const ordered = useOrderedRows(listed, ISSUE_LIST_COLUMNS, sort, NEWEST_FIRST);
  const ageBy = sort.key === 'updated_at' ? 'updated_at' : 'opened_at';
  const renderRow = (issue: Row, pinned: boolean) => (
    <li
      key={String(issue['id'])}
      data-hover-highlight-row=""
      data-hover-highlight-tone={rowTone(issue)}
      data-pinned-row={pinned ? '' : undefined}
      className={`tmb-row-hover flex cursor-pointer items-start gap-2 border-t border-(--tmb-line) px-3 py-2 transition-colors first:border-t-0 ${FOCUS_RING}`}
      {...opensOnRow(() => (window.location.hash = hrefFor('issue', issue['id'])))}
    >
      {pins && (pins.canPin?.(issue) ?? true) && (
        <span className="-my-0.5 shrink-0">
          <PinButton row={issue} pinned={pinned} pins={pins} />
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
  const hasPinned = pins !== undefined && pins.rows.length > 0;
  return (
    <div className="space-y-3">
      {pins?.error && <Flash variant="danger">{pins.error}</Flash>}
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
    </div>
  );
}

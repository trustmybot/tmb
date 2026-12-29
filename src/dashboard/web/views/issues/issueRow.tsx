// An issue as a row of the Issues page's list: its title and labels first and its other facts quieter below.
import { MilestoneIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { authorCell, authorOf, Avatar, ENTITY_LINK, hrefFor, listValues, Named, plannerColumn, plannersOf, type RowParts, statusLook, type TableSort, type Tone } from '../../shared/index.ts';
import { Label, RelativeTime } from '../../ui/index.ts';
import { SubIssues, TaskCount } from './issueColumns.tsx';
import { IssueStatusCircle } from './IssueStatusCircle.tsx';
import { STARTED_CATEGORY } from './issueWords.ts';
import { RemoteIssue, SyncMark } from './remote.tsx';
import { TypeIcon } from './TypeIcon.tsx';

/** Room for the logo's tile alone: the name after it is cut away for the eye, and stays on hover and for a screen reader. */
const TILE_ONLY = 'w-6.5 overflow-x-clip';
const PLANNER = plannerColumn(undefined);

/** Lets a label longer than a narrow row wrap inside its chip. */
const WHOLE_LABEL = 'inline-flex max-w-full align-middle *:h-auto *:min-h-5 *:whitespace-normal *:wrap-anywhere';

const present = (value: unknown) => value !== null && value !== undefined && value !== '';

/** A row's whole title, linking to its page here, then its labels as chips. */
export function TitleWithLabels({ href, title, labels }: { href: string; title: string; labels: readonly string[] }) {
  return (
    <>
      <a href={href} className={`${ENTITY_LINK} font-semibold text-fg`} onClick={(e) => e.stopPropagation()}>
        {title}
      </a>
      {labels.map((label) => (
        <span key={label}>
          {' '}
          <span data-issue-label="" className={WHOLE_LABEL}>
            <Label>{label}</Label>
          </span>
        </span>
      ))}
    </>
  );
}

type Age = 'opened_at' | 'updated_at';
const AGE_EVENT: Readonly<Record<Age, string>> = { opened_at: 'Opened', updated_at: 'Updated' };

/** When it was opened and last updated, each in words, since two bare ages would not say which is which. */
const BothAges = ({ issue }: { issue: Row }) => (
  <>
    {present(issue['opened_at']) && (
      <span>
        opened <RelativeTime value={issue['opened_at']} />
      </span>
    )}
    {present(issue['updated_at']) && (
      <span>
        updated <RelativeTime value={issue['updated_at']} />
      </span>
    )}
  </>
);

function Facts({ issue, sort }: { issue: Row; sort: TableSort | null }) {
  const ageBy: Age = sort?.key === 'updated_at' ? 'updated_at' : 'opened_at';
  const taskCount = Number(issue['task_count'] ?? 0);
  return (
    <>
      {present(issue['type']) && <TypeIcon type={String(issue['type'])} />}
      <span className="inline-flex min-w-0 items-center gap-1 tabular-nums">
        <SyncMark row={issue} />
        <RemoteIssue row={issue} />
      </span>
      {authorOf(issue) !== null && authorCell(issue)}
      {sort !== null && present(issue[ageBy]) && <RelativeTime value={issue[ageBy]} event={AGE_EVENT[ageBy]} />}
      {sort === null && <BothAges issue={issue} />}
      {sort !== null && present(issue['milestone']) && (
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
    </>
  );
}

/** The planner behind a row as the logo alone, named; null with none. */
export const plannerTile = (row: Row) => (plannersOf(row).length > 0 ? <div className={TILE_ONLY}>{PLANNER.cell!(row)}</div> : null);

/** The planner and the assignees, or null with neither. */
function peopleOf(issue: Row) {
  const assignees = listValues('assignees')(issue);
  const planner = plannerTile(issue);
  if (planner === null && assignees.length === 0) return null;
  return (
    <>
      {planner}
      {assignees.map((login) => (
        <Named key={login} name={`Assigned to ${login}`} data-issue-assignee={login}>
          <Avatar author={login} size="small" />
        </Named>
      ))}
    </>
  );
}

/** The tone of each of the engine's status categories; none of them means failed. */
const CATEGORY_TONE: Readonly<Record<string, Tone>> = { [STARTED_CATEGORY]: 'run', completed: 'ok', backlog: 'neutral', planned: 'neutral', not_planned: 'neutral', duplicate: 'neutral' };

/** A row's hover highlight tone, by its status category, or by its state when it has none. */
export const issueTone = (r: Row): Tone => CATEGORY_TONE[String(r['status_category'] ?? '')] ?? statusLook(r['state']).tone;

/** The list's row for an issue; its age is the one `sort` orders by. With null, for a milestone's own page, which has no sort and names the milestone itself, it says both ages and no milestone. */
export const issueRow = (issue: Row, sort: TableSort | null): RowParts => ({
  mark: <IssueStatusCircle issue={issue} />,
  title: <TitleWithLabels href={hrefFor('issue', issue['id'])} title={String(issue['title'] ?? '')} labels={listValues('labels')(issue)} />,
  facts: <Facts issue={issue} sort={sort} />,
  side: peopleOf(issue),
  tone: issueTone(issue),
  name: String(issue['title'] || issue['id']),
  href: hrefFor('issue', issue['id']),
});

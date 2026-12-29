// A pull request as a row of a list: its title and labels first and its other facts quieter below.
import { GitMergeIcon, GitPullRequestClosedIcon, GitPullRequestDraftIcon, GitPullRequestIcon, type Icon, IssueOpenedIcon, LinkIcon, TasklistIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import type { IssueOfPullRequest, Row } from '../../api/index.ts';
import { authorCell, authorOf, capitalized, checksStatus, hrefFor, listValues, Named, NamedLink, plannersOf, PlannerTile, pullRequestStatus, RemoteLink, type RowParts, statusLook, toneClass } from '../../shared/index.ts';
import { RelativeTime } from '../../ui/index.ts';
import { TitleWithLabels } from '../issues/index.ts';
import { ChecksCell, NOT_READ, pullRequestName, pullRequestTitle } from './looks.tsx';

/** What a pull request can be linked to, by the name of each. */
export const LINKED_NAME: Readonly<Record<string, string>> = { task: 'Task', issue: 'Issue', unread: NOT_READ, nothing: 'Nothing' };

const LINKED_ICON: Readonly<Record<string, Icon>> = { task: TasklistIcon, issue: IssueOpenedIcon, unread: LinkIcon };

const linkedIssues = (r: Row) => (r['linked_issues'] ?? []) as IssueOfPullRequest[];

/** What a row is linked to: its own task, else the issues it closes or its tasks serve; not read while neither is known. */
export const linkedTo = (r: Row) => (r['linked_to'] === 'task' ? 'task' : linkedIssues(r).length > 0 ? 'issue' : r['closes'] === null ? 'unread' : 'nothing');

/** The icon a row draws for what it is linked to; null for nothing, which a row does not draw. */
export function linkedMark(linked: string): ReactNode {
  const LinkedIcon = LINKED_ICON[linked];
  return LinkedIcon ? <LinkedIcon size={14} aria-hidden="true" /> : null;
}

const STATE_ICON: Readonly<Record<string, Icon>> = { open: GitPullRequestIcon, draft: GitPullRequestDraftIcon, merged: GitMergeIcon, pr_closed: GitPullRequestClosedIcon };

/** GitHub's icon for the state, named by its word. */
function StateMark({ row }: { row: Row }) {
  const status = pullRequestStatus(row);
  const { icon, tone, word } = statusLook(status);
  const StateIcon = STATE_ICON[status] ?? icon;
  return (
    <Named name={capitalized(word)} className={`${toneClass(tone)} text-(--tone-text)`}>
      <StateIcon size={16} aria-hidden="true" />
    </Named>
  );
}

const Linked = ({ to, name = LINKED_NAME[to]!, children }: { to: string; name?: string; children: ReactNode }) => (
  <span data-linked-to={to} className="inline-flex min-w-0 items-center gap-1">
    <Named name={name}>{linkedMark(to)}</Named>
    <span className="min-w-0 wrap-anywhere">{children}</span>
  </span>
);

/** The first issue the row is linked to and how many more, then its own task when it has one. */
function LinkedFacts({ row }: { row: Row }) {
  const linked = linkedTo(row);
  if (linked === 'unread') return <Linked to="unread" name="Linked to">{NOT_READ}</Linked>;
  const [first, ...others] = linkedIssues(row);
  return (
    <>
      {first && (
        <Linked to="issue">
          {first.id === null ? <RemoteLink href={first.url}>{`#${first.number}, not in this record`}</RemoteLink> : <NamedLink href={hrefFor('issue', first.id)} name={first.title} />}
          {others.length > 0 && ` and ${others.length} more`}
        </Linked>
      )}
      {linked === 'task' && (
        <Linked to="task">
          <NamedLink href={hrefFor('task', row['task_id'])} name={String(row['task_title'] || `Task ${String(row['task_id'])}`)} />
        </Linked>
      )}
    </>
  );
}

const hasChecks = (row: Row) => checksStatus(row['checks']) !== null || Number(row['failed_checks'] ?? 0) > 0;

const Facts = ({ row }: { row: Row }) => (
  <>
    <span className="min-w-0 tabular-nums">
      <RemoteLink href={String(row['url'])}>{pullRequestName(row)}</RemoteLink>
    </span>
    {authorOf(row) !== null && authorCell(row)}
    <RelativeTime value={row['opened_at']} event="Opened" />
    {hasChecks(row) && (
      <span data-row-checks="" className="inline-flex items-center" title="How its checks on GitHub stand, and how many failed ones the record holds">
        <span className="sr-only">Checks: </span>
        <ChecksCell row={row} />
      </span>
    )}
    <LinkedFacts row={row} />
  </>
);

/** The list's row for a pull request. */
export const pullRequestRow = (row: Row): RowParts => ({
  mark: <StateMark row={row} />,
  title: <TitleWithLabels href={hrefFor('pull_request', row['id'])} title={pullRequestTitle(row)} labels={listValues('labels')(row)} />,
  facts: <Facts row={row} />,
  side: plannersOf(row).length > 0 ? <PlannerTile row={row} /> : null,
  tone: statusLook(pullRequestStatus(row)).tone,
  name: pullRequestTitle(row),
  href: hrefFor('pull_request', row['id']),
});

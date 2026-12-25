// A task's delivery as every page shows it: its one pull request by number and state, or that it is in none yet.
import { GitPullRequestIcon } from '@primer/octicons-react';
import type { BoundPullRequest, Row, WorkDelivery } from '../api/index.ts';
import { Badge } from './Badge.tsx';
import { ENTITY_LINK, hrefFor } from './columns.tsx';
import type { Column } from './DataTable.tsx';
import { PullRequestLink, pullRequestName, pullRequestStatus } from './remoteChecks.tsx';
import { taskCount } from './TaskTimeline.tsx';

export const NOT_IN_PULL_REQUEST = 'Not in a pull request yet';

export function TaskPullRequest({ pullRequest }: { pullRequest: BoundPullRequest | null }) {
  if (pullRequest === null) {
    return (
      <span className="inline-flex items-start gap-1.5 text-fg-muted" data-task-pull-request="none">
        <GitPullRequestIcon size={16} aria-hidden="true" className="shrink-0" />
        {NOT_IN_PULL_REQUEST}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5" data-task-pull-request={pullRequest.id}>
      <PullRequestLink id={pullRequest.id} url={pullRequest.url} />
      <Badge value={pullRequestStatus(pullRequest)} />
    </span>
  );
}

type NamedLinkProps = { href: string; name: string; className?: string };

export const NamedLink = ({ href, name, className = ENTITY_LINK }: NamedLinkProps) => (
  <a href={href} title={name} className={className} onClick={(e) => e.stopPropagation()}>
    {name}
  </a>
);

/** Work on several tasks by what it delivers: its pull request, else the first issue its tasks serve and how many more. */
export function DeliveryLink({ delivery: { pull_request: pullRequest, issues }, className }: { delivery: WorkDelivery; className?: string }) {
  if (pullRequest !== null) return <NamedLink href={hrefFor('pull_request', pullRequest.id)} name={pullRequest.title ?? pullRequestName(pullRequest.url)} className={className} />;
  const [first, ...others] = issues;
  if (first === undefined) return <span className="text-fg-muted">No task or issue recorded</span>;
  return (
    <>
      <NamedLink href={hrefFor('issue', first.id)} name={first.title} className={className} />
      {others.length > 0 ? <span className="text-fg-muted">{` and ${others.length} more`}</span> : null}
    </>
  );
}

/** A review of several tasks at once: how many it covers, and a link to what they deliver. */
export const ReviewedDelivery = ({ delivery }: { delivery: WorkDelivery }) => (
  <>
    {`review covering ${taskCount(delivery.tasks)}`}
    <span className="text-fg-muted">
      {delivery.pull_request === null ? ' for ' : ' in '}
      <DeliveryLink delivery={delivery} />
      {delivery.pull_request === null ? ` · ${NOT_IN_PULL_REQUEST}` : null}
    </span>
  </>
);

const pullRequestOf = (task: Row) => (task['pull_request'] ?? null) as BoundPullRequest | null;

export const PULL_REQUEST_COLUMN: Column = {
  key: 'pull_request',
  header: 'Pull request',
  sortValue: (task) => pullRequestOf(task)?.number,
  cell: (task) => (
    <span className="block w-32 text-xs whitespace-normal">
      <TaskPullRequest pullRequest={pullRequestOf(task)} />
    </span>
  ),
};

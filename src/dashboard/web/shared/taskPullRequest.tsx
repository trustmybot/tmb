// A task's delivery as every page shows it: its one pull request by number and state, or that it is in none yet.
import { GitPullRequestIcon } from '@primer/octicons-react';
import type { BoundPullRequest, Row } from '../api/index.ts';
import { Badge } from './Badge.tsx';
import type { Column } from './DataTable.tsx';
import { PullRequestLink, pullRequestStatus } from './remoteChecks.tsx';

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

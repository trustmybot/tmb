import type { ReactNode } from 'react';
import type { TaskDetail, TaskPullRequest } from '../../api/index.ts';
import { Badge, actorText, ENTITY_LINK, hrefFor, PullRequestLink, pullRequestStatus, Sha, statusText } from '../../shared/index.ts';
import { DescriptionList, RelativeTime } from '../../ui/index.ts';

const DASH = <span className="text-fg-muted">—</span>;

const text = (v: unknown): ReactNode => (v === null || v === undefined || v === '' ? DASH : statusText(v));
const mono = (v: unknown): ReactNode => (v === null || v === undefined || v === '' ? DASH : <code className="font-mono break-all">{String(v)}</code>);

/** Whose pull request a task shows, in words. */
export const PULL_REQUEST_OF = { task: 'Task pull request', feature: 'Feature branch pull request' } as const;

export function TaskSidebar({ task }: { task: TaskDetail['task'] }) {
  const pullRequest = task['pull_request'] as TaskPullRequest | null | undefined;
  return (
    <aside aria-label="Task details" className="min-w-0 space-y-4 md:order-last">
      <DescriptionList
        items={[
          { term: 'State', detail: <Badge value={task['state']} /> },
          { term: 'Kind', detail: text(task['kind']) },
          {
            term: 'Feature',
            detail: task['feature_id'] ? (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <a href={hrefFor('feature', task['feature_id'])} className={ENTITY_LINK}>
                  {mono(task['feature_name'] ?? task['feature_id'])}
                </a>
                {task['feature_state'] ? <Badge value={task['feature_state']} /> : null}
              </span>
            ) : (
              DASH
            ),
          },
          { term: 'Branch', detail: mono(task['branch']) },
          ...(pullRequest
            ? [
                {
                  term: PULL_REQUEST_OF[pullRequest.of],
                  detail: (
                    <span className="inline-flex flex-wrap items-center gap-1.5" data-task-pull-request={pullRequest.of}>
                      <PullRequestLink id={pullRequest.id} url={pullRequest.url} />
                      <Badge value={pullRequestStatus(pullRequest)} />
                    </span>
                  ),
                },
              ]
            : []),
          { term: 'Worktree', detail: mono(task['worktree']) },
          { term: 'Base Commit', detail: <Sha sha={task['base_commit']} /> },
          { term: 'Commit', detail: <Sha sha={task['commit_sha']} /> },
          {
            term: 'Push',
            detail: task['push_result'] ? (
              <span className="space-y-1">
                <Badge value={task['push_result']} />
                {task['push_detail'] ? <span className="block break-words text-fg-muted">{String(task['push_detail'])}</span> : null}
              </span>
            ) : (
              DASH
            ),
          },
          { term: 'Recorded By', detail: actorText(task['created_by']) },
          { term: 'Created', detail: <RelativeTime value={task['created_at']} /> },
          { term: 'Updated', detail: <RelativeTime value={task['updated_at']} /> },
        ]}
      />
    </aside>
  );
}

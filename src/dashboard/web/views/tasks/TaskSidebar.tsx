import type { ReactNode } from 'react';
import type { BoundPullRequest, Row, TaskDetail } from '../../api/index.ts';
import { AuthorLine, Badge, CopyLine, PlannerFact, plannersOf, PlannerTerm, recorderOf, Sha, statusText, TaskPullRequest } from '../../shared/index.ts';
import { DescriptionList, RelativeTime } from '../../ui/index.ts';

const DASH = <span className="text-fg-muted">—</span>;

const text = (v: unknown): ReactNode => (v === null || v === undefined || v === '' ? DASH : statusText(v));

/** A path on one line, cut at its start so that its last folder stays readable. */
function PathLine({ path, name }: { path: unknown; name: string }) {
  if (path === null || path === undefined || path === '') return DASH;
  const whole = String(path);
  return (
    <CopyLine value={whole} label={`Copy ${name}`}>
      <code dir="rtl" title={whole} className="min-w-0 truncate font-mono">
        <bdi dir="ltr">{whole}</bdi>
      </code>
    </CopyLine>
  );
}

/** Why the push was skipped or failed, with the branch it pushes not named; a push that worked needs no words. */
function pushNote(task: Row): string | null {
  if (task['push_result'] === 'pushed' || !task['push_detail']) return null;
  const branch = task['feature_name'];
  const detail = String(task['push_detail']);
  return branch ? detail.replaceAll(String(branch), 'its branch') : detail;
}

export function TaskSidebar({ task }: { task: TaskDetail['task'] }) {
  const push = pushNote(task);
  const recorder = recorderOf(task);
  const isRecordedByPlanner = plannersOf(task).length > 0;
  return (
    <aside aria-label="Task details" className="min-w-0 space-y-4 md:order-last">
      <DescriptionList
        items={[
          { term: 'State', detail: <Badge value={task['state']} /> },
          { term: 'Kind', detail: text(task['kind']) },
          { term: 'Pull request', detail: <TaskPullRequest pullRequest={(task['pull_request'] ?? null) as BoundPullRequest | null} /> },
          { term: 'Worktree', detail: <PathLine path={task['worktree']} name="worktree path" /> },
          { term: 'Base Commit', detail: <Sha sha={task['base_commit']} /> },
          { term: 'Commit', detail: <Sha sha={task['commit_sha']} /> },
          {
            term: 'Push',
            detail: task['push_result'] ? (
              <span className="space-y-1">
                <Badge value={task['push_result']} />
                {push ? <span className="block break-words text-fg-muted">{push}</span> : null}
              </span>
            ) : (
              DASH
            ),
          },
          { term: <PlannerTerm />, detail: <PlannerFact row={task} /> },
          ...(isRecordedByPlanner ? [] : [{ term: 'Recorded By', detail: recorder === null ? DASH : <AuthorLine author={recorder} inText /> }]),
          { term: 'Created', detail: <RelativeTime value={task['created_at']} /> },
          { term: 'Updated', detail: <RelativeTime value={task['updated_at']} /> },
        ]}
      />
    </aside>
  );
}

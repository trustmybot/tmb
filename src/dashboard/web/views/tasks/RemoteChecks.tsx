import type { FailedRemoteCheck, LinkedTask } from '../../api/index.ts';
import { Badge, endingStatus, hrefFor, pullRequestName, RemoteLink } from '../../shared/index.ts';
import { DescriptionList, Disclosure, RelativeTime } from '../../ui/index.ts';

/** More candidates than this start folded, so the fix note stays short. */
const CANDIDATES_SHOWN = 3;

function TaskLinks({ tasks }: { tasks: LinkedTask[] }) {
  return (
    <ul className="space-y-1">
      {tasks.map((task) => (
        <li key={task.id}>
          <a href={hrefFor('task', task.id)} className="tmb-link break-words">
            {task.title || `Task ${task.id}`}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** What a failed remote check's timeline entry opens to; `others` are the tasks it may come from besides the page's own. */
export function RemoteCheckDetails({ check, others }: { check: FailedRemoteCheck; others: LinkedTask[] }) {
  return (
    <DescriptionList
      items={[
        { term: 'Remote Check', detail: <RemoteLink href={check.url}>{check.name}</RemoteLink> },
        { term: 'Pull Request', detail: <RemoteLink href={check.pull_request_url}>{pullRequestName(check.pull_request_url)}</RemoteLink> },
        ...(check.ended_at === null ? [] : [{ term: 'Ended', detail: <RelativeTime value={check.ended_at} /> }]),
        ...(others.length === 0 ? [] : [{ term: 'May Also Come From', detail: <TaskLinks tasks={others} /> }]),
      ]}
    />
  );
}

/** Says at the top of a fix task's page which failed remote checks it was started or reopened to fix; nothing for any other task. */
export function FixesRemoteChecks({ checks }: { checks: FailedRemoteCheck[] }) {
  if (checks.length === 0) return null;
  return (
    <ul aria-label="Failed remote checks this task fixes" className="space-y-2">
      {checks.map((check) => (
        <li key={check.id} className="tmb-card space-y-2 px-4 py-3 text-sm" data-fixes-remote-check>
          <div className="flex flex-wrap items-center gap-2">
            <span>This task fixes a failed remote check:</span>
            <span className="font-semibold"><RemoteLink href={check.url}>{check.name}</RemoteLink></span>
            <span>on <RemoteLink href={check.pull_request_url}>{pullRequestName(check.pull_request_url)}</RemoteLink></span>
            <Badge value={endingStatus(check.ending)} />
          </div>
          {check.may_come_from.length > 0 && (
            <Disclosure size="small" defaultOpen={check.may_come_from.length <= CANDIDATES_SHOWN} summary={`It may come from ${check.may_come_from.length === 1 ? 'one task' : `any of ${check.may_come_from.length} tasks`}`}>
              <TaskLinks tasks={check.may_come_from} />
            </Disclosure>
          )}
        </li>
      ))}
    </ul>
  );
}

import type { FailedRemoteCheck, LinkedTask } from '../../api/index.ts';
import { Badge, endingStatus, MayComeFrom, PullRequestLink, RanOn, RemoteLink, TaskLinks } from '../../shared/index.ts';
import { DescriptionList, RelativeTime } from '../../ui/index.ts';

const PullRequestLinks = ({ pullRequests }: { pullRequests: FailedRemoteCheck['pull_requests'] }) => (
  <span className="flex flex-wrap gap-x-2">
    {pullRequests.map(({ id, url }) => (
      <PullRequestLink key={id} id={id} url={url} />
    ))}
  </span>
);

/** What a failed remote check's timeline entry opens to; `others` are the tasks it may come from besides the page's own. */
export function RemoteCheckDetails({ check, others }: { check: FailedRemoteCheck; others: LinkedTask[] }) {
  return (
    <DescriptionList
      items={[
        { term: 'Remote Check', detail: <RemoteLink href={check.url}>{check.name}</RemoteLink> },
        { term: check.pull_request_id === null ? 'Ran On' : 'Pull Request', detail: <RanOn check={check} /> },
        ...(check.pull_request_id !== null || check.pull_requests.length === 0 ? [] : [{ term: check.ran_on === 'merge_queue' ? 'Pull Requests in It' : 'Merged Since It Passed', detail: <PullRequestLinks pullRequests={check.pull_requests} /> }]),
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
            <span>on <RanOn check={check} /></span>
            <Badge value={endingStatus(check.ending, check.ran_on)} />
          </div>
          <MayComeFrom tasks={check.may_come_from} />
        </li>
      ))}
    </ul>
  );
}

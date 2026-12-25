import { GitMergeIcon, GitPullRequestClosedIcon, GitPullRequestDraftIcon, GitPullRequestIcon, type Icon, TasklistIcon } from '@primer/octicons-react';
import type { TaskGroup } from '../../api/index.ts';
import { Badge, countedTasks, EntryKind, EntryTitleLink, FoldEntry, GroupTasks, hrefFor, joinedFacts, MarkerTile, NOT_IN_PULL_REQUEST, pullRequestStatus, shareLine, statesSummary, tasksSummary } from '../../shared/index.ts';
import { Section } from '../tasks/index.ts';
import { remoteName } from './remote.tsx';

/** The rail's icon for each status a pull request is shown under: always a pull request's own, so the rail tells it from an issue. */
const PULL_REQUEST_MARKER: Readonly<Record<string, Icon>> = { draft: GitPullRequestDraftIcon, merged: GitMergeIcon, pr_closed: GitPullRequestClosedIcon };

/** One pull request that cites the issue, or the tasks bound to none, as an entry of the timeline that unfolds to its tasks of this issue; one that holds none has no fold. */
function PullRequestEntry({ group: { pull_request: pullRequest, closes_issue: closesIssue, tasks }, total, rail }: { group: TaskGroup; total: number; rail: boolean }) {
  if (pullRequest === null) {
    return (
      <FoldEntry data-pull-request-group="" marker={<MarkerTile icon={TasklistIcon} />} rail={rail} label="Tasks in no pull request" heading={<span className="font-semibold">{NOT_IN_PULL_REQUEST}</span>} facts={tasksSummary(tasks)}>
        <GroupTasks tasks={tasks} />
      </FoldEntry>
    );
  }
  const status = pullRequestStatus(pullRequest);
  const title = pullRequest.title ?? remoteName(pullRequest.url);
  return (
    <FoldEntry
      data-pull-request-group={pullRequest.id}
      marker={<MarkerTile icon={PULL_REQUEST_MARKER[status] ?? GitPullRequestIcon} />}
      rail={rail}
      label={`This issue's tasks in ${title}`}
      heading={
        <>
          <EntryKind cited>Pull request</EntryKind>
          <EntryTitleLink href={hrefFor('pull_request', pullRequest.id)}>{title}</EntryTitleLink>
          <Badge value={status} />
        </>
      }
      facts={joinedFacts([closesIssue ? 'closes this issue' : 'references this issue', shareLine(pullRequest.state, countedTasks(tasks).length, total, 'in it'), statesSummary(tasks)])}
    >
      {tasks.length > 0 ? <GroupTasks tasks={tasks} /> : null}
    </FoldEntry>
  );
}

/** The pull requests that cite an issue, as a timeline, oldest first: each unfolds to the tasks the two share, if any, and a last entry holds the tasks in none. An issue of no task that no pull request cites has no such section. */
export function LinkedPullRequests({ groups }: { groups: readonly TaskGroup[] }) {
  if (groups.length === 0) return null;
  const total = groups.reduce((sum, { tasks }) => sum + countedTasks(tasks).length, 0);
  return (
    <div className="pb-4 sm:pl-14">
      <Section title="Linked pull requests">
        <ol>
          {groups.map((group, i) => (
            <PullRequestEntry key={group.pull_request?.id ?? NOT_IN_PULL_REQUEST} group={group} total={total} rail={i < groups.length - 1} />
          ))}
        </ol>
      </Section>
    </div>
  );
}

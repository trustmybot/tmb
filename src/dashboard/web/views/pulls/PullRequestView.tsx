import { IssueClosedIcon, IssueOpenedIcon, TasklistIcon } from '@primer/octicons-react';
import { type IssueTaskShare, type PullRequestDetail, type PullRequestTask, type Row, type TitledState, useApi } from '../../api/index.ts';
import {
  Badge,
  capitalized,
  type Column,
  DataTable,
  deliveryWords,
  endingStatus,
  ENTITY_LINK,
  EntryKind,
  EntryTitleLink,
  exactCount,
  FoldEntry,
  GroupTasks,
  hrefFor,
  joinedFacts,
  listValues,
  Loading,
  MayComeFrom,
  MarkerTile,
  MUTED_DASH,
  pullRequestStatus,
  RemoteLink,
  Sha,
  shaCell,
  shareLine,
  statesSummary,
  taskCount,
  tasksSummary,
  TaskTimeline,
  time,
} from '../../shared/index.ts';
import { DescriptionList, Label, Markdown, RelativeTime } from '../../ui/index.ts';
import { Muted, Section } from '../tasks/index.ts';
import { ChecksCell, NOT_READ, NOTHING_LINKED, pullRequestName, pullRequestTitle, StatusWord } from './looks.tsx';

const FAILED_CHECK_COLUMNS: Column[] = [
  {
    key: 'name',
    header: 'Check',
    main: true,
    cell: (r) => (
      <div className="space-y-1.5">
        <RemoteLink href={r['url'] as string | null}>{String(r['name'])}</RemoteLink>
        <div className="max-w-md text-xs empty:hidden">
          <MayComeFrom tasks={r['may_come_from'] as PullRequestDetail['failed_checks'][number]['may_come_from']} />
        </div>
      </div>
    ),
  },
  { key: 'conclusion', header: 'Result', title: "GitHub's own word for the result", cell: (r) => capitalized(String(r['conclusion'])) },
  { key: 'ending', header: 'Ended as', title: 'What became of the failure', sortValue: (r) => endingStatus(r['ending']), cell: (r) => <Badge value={endingStatus(r['ending'])} /> },
  { key: 'head_commit', header: 'Commit', title: 'The commit it ran on', cell: shaCell('head_commit') },
  { key: 'ended_at', header: 'Time', title: 'When it failed', cell: time('ended_at') },
];

const CLOSED = 'closed';
/** A pull request of one issue and this many tasks or fewer lists them as recorded, with nothing folded. */
const UNGROUPED_UP_TO = 5;
const OTHER_TASKS = 'Other tasks';
const SECTION_FACT = 'text-xs text-fg-muted';

type Closed = PullRequestDetail['issues'][number];
/** An issue the pull request serves with the tasks that serve it; `closed` is set when the pull request closes it. */
export type IssueGroup = { key: string; issue: TitledState | null; closed: Closed | null; tasks: PullRequestTask[] };

/** The issues a pull request serves, those it closes first, then each other issue a task serves, each with its tasks; tasks of no issue come last. */
export function issueGroups(issues: readonly Closed[], tasks: readonly PullRequestTask[]): IssueGroup[] {
  const groups = new Map<string, IssueGroup>();
  for (const closed of issues) {
    const key = closed.issue?.id ?? `#${closed.number}`;
    groups.set(key, { key, issue: closed.issue, closed, tasks: [] });
  }
  for (const task of tasks) {
    const key = task.issue?.id ?? OTHER_TASKS;
    if (!groups.has(key)) groups.set(key, { key, issue: task.issue, closed: null, tasks: [] });
    groups.get(key)!.tasks.push(task);
  }
  return [...groups.values()].sort((a, b) => Number(a.key === OTHER_TASKS) - Number(b.key === OTHER_TASKS));
}

function GroupName({ group }: { group: IssueGroup }) {
  const { issue, closed } = group;
  if (issue === null && closed === null) return <span className="font-semibold">{OTHER_TASKS}</span>;
  return (
    <>
      <EntryKind cited>Issue</EntryKind>
      {issue !== null ? (
        <>
          <EntryTitleLink href={hrefFor('issue', issue.id)}>{issue.title}</EntryTitleLink>
          <Badge value={issue.state} />
        </>
      ) : (
        <RemoteLink href={closed!.url}>{`#${closed!.number}, not in this record`}</RemoteLink>
      )}
    </>
  );
}

const groupIcon = ({ issue, closed }: IssueGroup) => (issue === null && closed === null ? TasklistIcon : issue?.state === CLOSED ? IssueClosedIcon : IssueOpenedIcon);

/** What a folded entry says of its group: how the pull request cites the issue, how many of the issue's tasks are here and what became of them by its `state`, then the tasks here by state. */
export function groupFacts({ issue, closed, tasks }: IssueGroup, share: IssueTaskShare | undefined, state: string): string {
  if (issue === null && closed === null) return tasksSummary(tasks);
  const citation = closed === null ? 'referenced' : 'this pull request closes it';
  return share === undefined ? joinedFacts([citation, tasksSummary(tasks)]) : joinedFacts([citation, shareLine(state, share.here, share.total, 'here'), statesSummary(tasks)]);
}

/** Where the issue's tasks that are not here are: one line for each other pull request, then those in none. */
function ShipsElsewhere({ share: { elsewhere, in_no_pull_request: unbound } }: { share: IssueTaskShare }) {
  if (elsewhere.length === 0 && unbound === 0) return null;
  return (
    <ul data-ships-elsewhere className={`mt-3 space-y-1 ${SECTION_FACT}`}>
      {elsewhere.map((other) => (
        <li key={other.id} className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span>{`${taskCount(other.tasks)} ${deliveryWords(other.state, other.tasks, 'in')}`}</span>
          <a href={hrefFor('pull_request', other.id)} className={`${ENTITY_LINK} min-w-0 break-words`}>
            {pullRequestTitle({ title: other.title, url: other.url })}
          </a>
          <Badge value={pullRequestStatus(other)} />
        </li>
      ))}
      {unbound > 0 ? <li>{`${taskCount(unbound)} ${unbound === 1 ? 'is' : 'are'} in no pull request yet`}</li> : null}
    </ul>
  );
}

/** One issue the pull request cites, as an entry of the timeline: its state's icon on the rail, a header that names it, and beneath, its tasks here as a timeline of their own. */
function IssueEntry({ group, share, state, rail, listsAsRecorded }: { group: IssueGroup; share: IssueTaskShare | undefined; state: string; rail: boolean; listsAsRecorded: boolean }) {
  const { issue, tasks } = group;
  return (
    <FoldEntry data-issue-group marker={<MarkerTile icon={groupIcon(group)} />} rail={rail} label={`Tasks of ${issue?.title ?? OTHER_TASKS}`} heading={<GroupName group={group} />} facts={groupFacts(group, share, state)}>
      {tasks.length > 0 ? (
        <>
          {listsAsRecorded ? <TaskTimeline tasks={tasks} /> : <GroupTasks tasks={tasks} />}
          {share ? <ShipsElsewhere share={share} /> : null}
        </>
      ) : null}
    </FoldEntry>
  );
}

/** The issues a pull request cites, as a timeline: each is an entry that unfolds to the tasks the two share. With no issue and no task there is no timeline. */
function LinkedIssues({ pull, issues, tasks, shares }: { pull: Row; issues: PullRequestDetail['issues']; tasks: PullRequestTask[]; shares: readonly IssueTaskShare[] }) {
  const groups = issueGroups(issues, tasks);
  const isUngrouped = groups.length <= 1 && tasks.length <= UNGROUPED_UP_TO;
  return (
    <Section title="Linked issues">
      {!pull['task_id'] && pull['closes'] !== null && groups.length === 0 ? <Muted>{NOTHING_LINKED}</Muted> : null}
      {pull['closes'] === null ? <Muted>The issues it closes have not been read yet.</Muted> : issues.length === 0 ? <Muted>It closes no issue.</Muted> : null}
      {groups.length > 0 ? (
        <ol>
          {groups.map((group, i) => (
            <IssueEntry key={group.key} group={group} share={shares.find((share) => share.issue.id === group.issue?.id)} state={String(pull['state'])} rail={i < groups.length - 1} listsAsRecorded={isUngrouped} />
          ))}
        </ol>
      ) : null}
    </Section>
  );
}

const LINK_SOURCE_WORDS: Readonly<Record<string, string>> = { tmb: 'recorded by tmb', commit: 'matched by commit', branch_name: 'matched by branch name' };

/** What it is linked to in words; null when it is tied to no task and no issue's task. */
const linkedWork = (pull: Row, tasks: readonly PullRequestTask[]): string | null => (pull['task_id'] ? 'Task' : tasks.length > 0 ? 'Issue' : null);

/** Its head and base branches; a pull request the syncer has not read is known by the branch tmb opened it from. */
function branchesText(pull: Row): string | null {
  const head = pull['head_branch'] ?? pull['feature_name'];
  if (!head) return null;
  return pull['base_branch'] ? `${String(head)} → ${String(pull['base_branch'])}` : String(head);
}

function PullRequestSidebar({ pull, tasks }: { pull: Row; tasks: readonly PullRequestTask[] }) {
  const labels = listValues('labels')(pull);
  const linkedTo = linkedWork(pull, tasks);
  return (
    <aside aria-label="Pull request details" className="min-w-0 md:order-last">
      <DescriptionList
        items={[
          { term: 'State', detail: <StatusWord value={pullRequestStatus({ state: pull['state'] })} /> },
          { term: 'Draft', detail: pull['draft'] === true ? 'Yes' : 'No' },
          { term: 'Checks', detail: <ChecksCell row={pull} /> },
          { term: 'Review Decision', detail: pull['review_decision'] ? capitalized(String(pull['review_decision'])) : MUTED_DASH },
          ...(pull['auto_merge'] ? [{ term: 'Auto-merge', detail: `on (${String(pull['auto_merge'])})` }] : []),
          { term: 'Author', detail: pull['author'] ? String(pull['author']) : MUTED_DASH },
          {
            term: 'Labels',
            detail: pull['labels'] === null ? <span className="text-fg-muted">{NOT_READ}</span> : labels.length === 0 ? MUTED_DASH : <span className="flex flex-wrap gap-1">{labels.map((label) => <Label key={label}>{label}</Label>)}</span>,
          },
          { term: 'Milestone', detail: pull['milestone'] ? String(pull['milestone']) : MUTED_DASH },
          ...(pull['link_source'] && linkedTo ? [{ term: 'Linked To', detail: `${linkedTo}, ${LINK_SOURCE_WORDS[String(pull['link_source'])] ?? String(pull['link_source'])}` }] : []),
          { term: 'Head Commit', detail: <Sha sha={pull['head_commit']} /> },
          { term: 'Opened', detail: <RelativeTime value={pull['opened_at']} /> },
          ...(pull['merged_at'] ? [{ term: 'Merged', detail: <RelativeTime value={pull['merged_at']} /> }] : []),
          { term: 'Updated', detail: <RelativeTime value={pull['updated_at']} /> },
          ...(pull['remote_gone_at'] ? [{ term: 'Gone From Remote', detail: <RelativeTime value={pull['remote_gone_at']} /> }] : []),
        ]}
      />
    </aside>
  );
}

function Description({ body }: { body: unknown }) {
  if (typeof body === 'string' && body.trim()) return <Markdown>{body}</Markdown>;
  return <Muted>No description is stored for this pull request. Either it has none on GitHub, or tmb has not read it since it began keeping descriptions.</Muted>;
}

function sizeText({ additions, deletions, changed_files: files }: Row): string | null {
  if (typeof additions !== 'number' || typeof deletions !== 'number' || typeof files !== 'number') return null;
  return `+${exactCount(additions)} −${exactCount(deletions)} in ${exactCount(files)} ${files === 1 ? 'file' : 'files'}`;
}

export function PullRequestPage({ detail }: { detail: PullRequestDetail }) {
  const { pull_request: pull, failed_checks: failed, issues, tasks, issue_tasks: shares } = detail;
  const url = String(pull['url']);
  const size = sizeText(pull);
  const branches = branchesText(pull);
  const commitCount = pull['commit_count'];
  return (
    <div className="space-y-6">
      <div className="space-y-2 border-b border-(--borderColor-default) pb-4">
        <h2 className="text-2xl leading-tight break-words text-fg md:text-[32px]">{pullRequestTitle(pull)}</h2>
        {pull['title'] ? <p className="text-sm text-fg-muted">{pullRequestName(pull)}</p> : null}
        <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          <Badge value={pullRequestStatus(pull)} />
          <span>
            opened <RelativeTime value={pull['opened_at']} />
            {pull['author'] ? ` by ${String(pull['author'])}` : null}
          </span>
          {pull['merged_at'] ? (
            <span>
              merged <RelativeTime value={pull['merged_at']} />
            </span>
          ) : null}
          {branches ? <span className="font-mono text-xs break-all">{branches}</span> : null}
          {size ? <span>{size}</span> : null}
          {typeof commitCount === 'number' ? <RemoteLink href={`${url}/commits`}>{`${exactCount(commitCount)} ${commitCount === 1 ? 'commit' : 'commits'}`}</RemoteLink> : null}
          <span aria-hidden="true">·</span>
          <RemoteLink href={url}>View on GitHub</RemoteLink>
        </div>
        <p className="text-sm text-fg-muted">This page mirrors the pull request. To change it, open it on GitHub.</p>
      </div>
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_256px]">
        <PullRequestSidebar pull={pull} tasks={tasks} />
        <div className="min-w-0 space-y-8">
          <Section title="Description">
            <Description body={pull['body']} />
          </Section>
          <Section title="Failed Checks">
            {failed.length > 0 ? <DataTable rows={failed as unknown as Row[]} columns={FAILED_CHECK_COLUMNS} filter={false} compact /> : <Muted>No failed check is recorded.</Muted>}
          </Section>
          <LinkedIssues pull={pull} issues={issues} tasks={tasks} shares={shares} />
        </div>
      </div>
    </div>
  );
}

export function PullRequestView({ id }: { id: string }) {
  const q = useApi<PullRequestDetail>(`pull-requests/${encodeURIComponent(id)}`);
  return <Loading q={q}>{(d) => <PullRequestPage detail={d} />}</Loading>;
}

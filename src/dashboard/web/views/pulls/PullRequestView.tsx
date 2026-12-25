import { GitBranchIcon } from '@primer/octicons-react';
import { useState } from 'react';
import { type PullRequestDetail, type PullRequestTask, type Row, type TitledState, useApi } from '../../api/index.ts';
import { Badge, capitalized, type Column, DataTable, endingStatus, ENTITY_LINK, exactCount, hrefFor, listValues, Loading, MayComeFrom, MUTED_DASH, pullRequestStatus, RemoteLink, Sha, shaCell, TaskRow, time } from '../../shared/index.ts';
import { Button, DescriptionList, Disclosure, Label, Markdown, RelativeTime } from '../../ui/index.ts';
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

/** The task states that still need someone, drawn first in a group. */
const NEEDS_ATTENTION: ReadonlySet<string> = new Set(['in_progress', 'in_review', 'failed']);
const ABANDONED = 'abandoned';
/** A group's settled tasks past this many wait behind "Show all". */
const SETTLED_SHOWN = 10;
/** A pull request of one issue and this many tasks or fewer lists them as recorded, with nothing folded. */
const UNGROUPED_UP_TO = 5;
const OTHER_TASKS = 'Other tasks';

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

const TaskRows = ({ tasks }: { tasks: readonly PullRequestTask[] }) => (
  <ol className="space-y-2">
    {tasks.map((task) => (
      <TaskRow key={task.id} task={task} />
    ))}
  </ol>
);

/** A group's tasks: those that need attention, then the settled ones newest first and cut to a few, then the abandoned ones folded. */
function GroupTasks({ tasks }: { tasks: readonly PullRequestTask[] }) {
  const [showsAll, setShowsAll] = useState(false);
  const attention = tasks.filter((task) => NEEDS_ATTENTION.has(task.state));
  const abandoned = tasks.filter((task) => task.state === ABANDONED);
  const settled = tasks.filter((task) => !NEEDS_ATTENTION.has(task.state) && task.state !== ABANDONED).reverse();
  const shown = showsAll ? settled : settled.slice(0, SETTLED_SHOWN);
  return (
    <div className="space-y-2">
      <TaskRows tasks={[...attention, ...shown]} />
      {shown.length < settled.length ? (
        <Button size="small" onClick={() => setShowsAll(true)}>{`Show all ${exactCount(settled.length)}`}</Button>
      ) : null}
      {abandoned.length > 0 ? (
        <Disclosure summary={`Abandoned (${exactCount(abandoned.length)})`}>
          <TaskRows tasks={abandoned} />
        </Disclosure>
      ) : null}
    </div>
  );
}

function GroupHeading({ group }: { group: IssueGroup }) {
  const { issue, closed, tasks } = group;
  return (
    <h4 className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-fg">
      {issue !== null ? (
        <>
          <a href={hrefFor('issue', issue.id)} title={issue.title} className={`${ENTITY_LINK} min-w-0 truncate font-semibold`}>
            {issue.title}
          </a>
          <Badge value={issue.state} />
        </>
      ) : closed !== null ? (
        <RemoteLink href={closed.url}>{`Issue #${closed.number}, not in this record`}</RemoteLink>
      ) : (
        <span className="font-semibold">{OTHER_TASKS}</span>
      )}
      <span className="text-xs font-normal text-fg-muted">{[closed === null ? null : 'this pull request closes it', tasks.length === 0 ? null : `${exactCount(tasks.length)} ${tasks.length === 1 ? 'task' : 'tasks'}`].filter((fact) => fact !== null).join(' · ')}</span>
    </h4>
  );
}

/** The work a pull request belongs to: its feature branch, then each issue it serves with the tasks beneath it. */
function IssuesAndTasks({ pull, issues, tasks }: { pull: Row; issues: PullRequestDetail['issues']; tasks: PullRequestTask[] }) {
  const groups = issueGroups(issues, tasks);
  const isUngrouped = groups.length <= 1 && tasks.length <= UNGROUPED_UP_TO;
  return (
    <Section title="Issues and Tasks">
      {pull['feature_id'] ? (
        <a href={hrefFor('feature', pull['feature_id'])} className={`${ENTITY_LINK} inline-flex items-start gap-1 font-mono text-sm break-all`}>
          <GitBranchIcon size={16} className="mt-0.5 shrink-0 text-fg-muted" aria-hidden="true" />
          {String(pull['feature_name'])}
        </a>
      ) : null}
      {!pull['task_id'] && !pull['feature_id'] ? <Muted>{NOTHING_LINKED}</Muted> : null}
      {pull['feature_id'] && tasks.length === 0 ? <Muted>This feature branch has no task.</Muted> : null}
      {pull['closes'] === null ? <Muted>The issues it closes have not been read yet.</Muted> : issues.length === 0 ? <Muted>It closes no issue.</Muted> : null}
      {groups.map((group) => (
        <div key={group.key} data-issue-group className="space-y-2">
          <GroupHeading group={group} />
          {group.tasks.length === 0 ? null : isUngrouped ? <TaskRows tasks={group.tasks} /> : <GroupTasks tasks={group.tasks} />}
        </div>
      ))}
    </Section>
  );
}

const LINK_SOURCE_WORDS: Readonly<Record<string, string>> = { tmb: 'recorded by tmb', commit: 'matched by commit', branch_name: 'matched by branch name' };

function PullRequestSidebar({ pull }: { pull: Row }) {
  const labels = listValues('labels')(pull);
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
          ...(pull['link_source'] ? [{ term: 'Linked To', detail: `${pull['task_id'] ? 'Task' : 'Feature branch'}, ${LINK_SOURCE_WORDS[String(pull['link_source'])] ?? String(pull['link_source'])}` }] : []),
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
  const { pull_request: pull, failed_checks: failed, issues, tasks } = detail;
  const url = String(pull['url']);
  const size = sizeText(pull);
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
          {pull['head_branch'] && pull['base_branch'] ? <span className="font-mono text-xs break-all">{`${String(pull['head_branch'])} → ${String(pull['base_branch'])}`}</span> : null}
          {size ? <span>{size}</span> : null}
          {typeof commitCount === 'number' ? <RemoteLink href={`${url}/commits`}>{`${exactCount(commitCount)} ${commitCount === 1 ? 'commit' : 'commits'}`}</RemoteLink> : null}
          <span aria-hidden="true">·</span>
          <RemoteLink href={url}>View on GitHub</RemoteLink>
        </div>
        <p className="text-sm text-fg-muted">This page mirrors the pull request. To change it, open it on GitHub.</p>
      </div>
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_256px]">
        <PullRequestSidebar pull={pull} />
        <div className="min-w-0 space-y-8">
          <Section title="Description">
            <Description body={pull['body']} />
          </Section>
          <Section title="Failed Checks">
            {failed.length > 0 ? <DataTable rows={failed as unknown as Row[]} columns={FAILED_CHECK_COLUMNS} filter={false} compact /> : <Muted>No failed check is recorded.</Muted>}
          </Section>
          <IssuesAndTasks pull={pull} issues={issues} tasks={tasks} />
        </div>
      </div>
    </div>
  );
}

export function PullRequestView({ id }: { id: string }) {
  const q = useApi<PullRequestDetail>(`pull-requests/${encodeURIComponent(id)}`);
  return <Loading q={q}>{(d) => <PullRequestPage detail={d} />}</Loading>;
}

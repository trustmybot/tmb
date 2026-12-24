import { GitBranchIcon } from '@primer/octicons-react';
import { type PullRequestCommits, type PullRequestDetail, type Row, type TitledState, useApi } from '../../api/index.ts';
import { Badge, capitalized, type Column, DataTable, endingStatus, ENTITY_LINK, entityLink, exactCount, hrefFor, listValues, Loading, MayComeFrom, MUTED_DASH, pullRequestStatus, RemoteLink, Sha, shaCell, time } from '../../shared/index.ts';
import { DescriptionList, Label, Markdown, RelativeTime } from '../../ui/index.ts';
import { InlineCode, Muted, Section } from '../tasks/index.ts';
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

const taskLink = entityLink('task', 'task_id', 'task_title');

const COMMIT_COLUMNS: Column[] = [
  { key: 'sha', header: 'Commit', cell: shaCell('sha') },
  { key: 'subject', header: 'Subject', title: "The commit message's first line", main: true },
  { key: 'author', header: 'Author' },
  { key: 'committed_at', header: 'Time', title: 'When it was committed', sortValue: (r) => Date.parse(String(r['committed_at'])), cell: time('committed_at') },
  { key: 'task_title', header: 'Task', title: 'The task that made it, as the record has it', truncate: true, cell: (r) => (r['task_id'] ? taskLink(r) : <span className="text-fg-muted">No task recorded</span>) },
];

const COMMITS_MISSING: Readonly<Record<NonNullable<PullRequestCommits['missing']>, string>> = {
  not_stored: 'Commits are not stored for this pull request.',
  not_in_clone: 'Commits are not in the local clone of this repository.',
};

function StoredCount({ count }: { count: number | null }) {
  return count === null ? null : <Muted>{`GitHub counts ${exactCount(count)} ${count === 1 ? 'commit' : 'commits'}.`}</Muted>;
}

export function CommitList({ read }: { read: PullRequestCommits }) {
  const { commits, total, stored_count: storedCount, missing } = read;
  if (missing !== null || commits.length === 0) {
    return (
      <>
        <Muted>{missing === null ? 'The base branch already holds every commit of this pull request, so the local clone cannot tell which are its own.' : COMMITS_MISSING[missing]}</Muted>
        <StoredCount count={storedCount} />
      </>
    );
  }
  return (
    <>
      {commits.length < total ? <Muted>{`Showing the first ${exactCount(commits.length)} of ${exactCount(total)}`}</Muted> : null}
      <DataTable rows={commits as unknown as Row[]} columns={COMMIT_COLUMNS} filter={false} compact />
    </>
  );
}

const StatedLink = ({ href, item }: { href: string; item: TitledState }) => (
  <a href={href} className={`${ENTITY_LINK} flex items-start justify-between gap-2`}>
    <span className="min-w-0 break-words">{item.title}</span>
    <Badge value={item.state} />
  </a>
);

function ClosedIssues({ closes, issues }: { closes: unknown; issues: PullRequestDetail['issues'] }) {
  if (closes === null) return <Muted>The issues it closes have not been read yet.</Muted>;
  if (issues.length === 0) return <Muted>It closes no issue.</Muted>;
  return (
    <ul className="space-y-1.5 text-sm">
      {issues.map(({ number, url, issue }) => (
        <li key={number}>{issue === null ? <RemoteLink href={url}>{`Issue #${number}, not in this record`}</RemoteLink> : <StatedLink href={hrefFor('issue', issue.id)} item={issue} />}</li>
      ))}
    </ul>
  );
}

const TaskItems = ({ tasks }: { tasks: TitledState[] }) => (
  <ul className="space-y-1.5 text-sm">
    {tasks.map((task) => (
      <li key={task.id}>
        <StatedLink href={hrefFor('task', task.id)} item={task} />
      </li>
    ))}
  </ul>
);

function LinkedWork({ pull, tasks }: { pull: Row; tasks: TitledState[] }) {
  if (pull['task_id']) {
    return (
      <Section title="Task">
        <TaskItems tasks={tasks} />
      </Section>
    );
  }
  if (!pull['feature_id']) {
    return (
      <Section title="Task or Feature Branch">
        <Muted>{NOTHING_LINKED}</Muted>
      </Section>
    );
  }
  return (
    <Section title="Feature Branch">
      <a href={hrefFor('feature', pull['feature_id'])} className={`${ENTITY_LINK} inline-flex items-start gap-1 font-mono text-sm break-all`}>
        <GitBranchIcon size={16} className="mt-0.5 shrink-0 text-fg-muted" aria-hidden="true" />
        {String(pull['feature_name'])}
      </a>
      {tasks.length > 0 ? <TaskItems tasks={tasks} /> : <Muted>This feature branch has no task.</Muted>}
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
  if (typeof body !== 'string') {
    return (
      <Muted>
        The description is not stored for this pull request yet. It is filled when the pull request next changes on GitHub, or by <InlineCode>tmb sync backfill github-fields</InlineCode>.
      </Muted>
    );
  }
  return body.trim() ? <Markdown>{body}</Markdown> : <Muted>No description provided.</Muted>;
}

function sizeText({ additions, deletions, changed_files: files }: Row): string | null {
  if (typeof additions !== 'number' || typeof deletions !== 'number' || typeof files !== 'number') return null;
  return `+${exactCount(additions)} −${exactCount(deletions)} in ${exactCount(files)} ${files === 1 ? 'file' : 'files'}`;
}

export function PullRequestPage({ detail, commits }: { detail: PullRequestDetail; commits: { data?: PullRequestCommits; error: Error | null } }) {
  const { pull_request: pull, failed_checks: failed, issues, tasks } = detail;
  const url = String(pull['url']);
  const size = sizeText(pull);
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
          <Section title="Commits">
            <Loading q={commits}>{(read) => <CommitList read={read} />}</Loading>
          </Section>
          <Section title="Failed Checks">
            {failed.length > 0 ? <DataTable rows={failed as unknown as Row[]} columns={FAILED_CHECK_COLUMNS} filter={false} compact /> : <Muted>No failed check is recorded.</Muted>}
          </Section>
          <LinkedWork pull={pull} tasks={tasks} />
          <Section title="Issues It Closes">
            <ClosedIssues closes={pull['closes']} issues={issues} />
          </Section>
        </div>
      </div>
    </div>
  );
}

export function PullRequestView({ id }: { id: string }) {
  const route = `pull-requests/${encodeURIComponent(id)}`;
  const q = useApi<PullRequestDetail>(route);
  const commits = useApi<PullRequestCommits>(`${route}/commits`, { enabled: q.data !== undefined });
  return <Loading q={q}>{(d) => <PullRequestPage detail={d} commits={commits} />}</Loading>;
}

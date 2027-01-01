import { type ReactNode, useRef } from 'react';
import { CommentIcon, IssueOpenedIcon, NoteIcon } from '@primer/octicons-react';
import { type IssueTaskShare, type PullRequestDetail, type PullRequestTask, type Row, type ShownRemoteEdit, type TitledState, useApi } from '../../api/index.ts';
import {
  AuthorLine,
  authorOf,
  Badge,
  branchPlace,
  capitalized,
  type ColumnOf,
  DataTable,
  deliveryWords,
  endingStatus,
  ENTITY_LINK,
  EntryRow,
  exactCount,
  hrefFor,
  listValues,
  Loading,
  MayComeFrom,
  MarkerTile,
  MUTED_DASH,
  PlannerFact,
  PlannerTerm,
  pullRequestStatus,
  RemoteLink,
  Sha,
  shaCell,
  shareLine,
  taskCount,
  time,
  TraceLink,
} from '../../shared/index.ts';
import { DescriptionList, firstLine, Label, Markdown, RelativeTime } from '../../ui/index.ts';
import { IssueStatusCircle, SidebarGroup, SidebarSection, useRemoteEdits } from '../issues/index.ts';
import { Muted, Section, TasksSection } from '../tasks/index.ts';
import { ChecksCell, NOT_READ, pullRequestName, pullRequestTitle, StatusWord } from './looks.tsx';

const FAILED_CHECK_COLUMNS: ColumnOf<PullRequestDetail['failed_checks'][number]>[] = [
  {
    key: 'name',
    header: 'Check',
    main: true,
    cell: (r) => (
      <div className="space-y-1.5">
        <RemoteLink href={r['url'] as string | null}>{String(r['name'])}</RemoteLink>
        <div className="text-xs text-fg-muted empty:hidden">{branchPlace(r as unknown as PullRequestDetail['failed_checks'][number])}</div>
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

/** Where the issue's tasks that are not here are: one line for each other pull request, then those in none. */
function ShipsElsewhere({ share: { elsewhere, in_no_pull_request: unbound } }: { share: IssueTaskShare }) {
  if (elsewhere.length === 0 && unbound === 0) return null;
  return (
    <ul data-ships-elsewhere className="space-y-1">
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

type LinkedIssue = { key: string; circle?: ReactNode; name: ReactNode; share: IssueTaskShare | undefined };

const heldIssue = (issue: IssueTaskShare['issue']) => ({
  circle: (
    <span className="flex h-[1lh] shrink-0 items-center">
      <IssueStatusCircle issue={issue} />
    </span>
  ),
  name: (
    <a href={hrefFor('issue', issue.id)} className={`${ENTITY_LINK} break-words`}>
      {issue.title}
    </a>
  ),
});

/** Issues by name and status, each with how many of its tasks are here and where the rest are. */
const IssueList = ({ issues, state }: { issues: readonly LinkedIssue[]; state: string }) => (
  <ul className="space-y-3">
    {issues.map(({ key, circle, name, share }) => (
      <li key={key} data-linked-issue className="flex items-start gap-2 text-fg-muted">
        {circle}
        <div className="min-w-0 flex-1 space-y-1">
          <div>{name}</div>
          {share ? <p>{shareLine(state, share.here, share.total)}</p> : null}
          {share ? <ShipsElsewhere share={share} /> : null}
        </div>
      </li>
    ))}
  </ul>
);

/** The issues the pull request closes, told apart from those its tasks only cite. */
function LinkedIssues({ detail: { pull_request: pull, issues, issue_tasks: shares } }: { detail: PullRequestDetail }) {
  const state = String(pull['state']);
  const closed = new Set(issues.flatMap(({ issue }) => issue?.id ?? []));
  const closes = issues.map(({ number, url, issue }) => ({
    key: issue?.id ?? `#${number}`,
    ...(issue === null ? { name: <RemoteLink href={url}>{`#${number}, not in this record`}</RemoteLink> } : heldIssue(issue)),
    share: shares.find((share) => share.issue.id === issue?.id),
  }));
  const cites = shares.filter(({ issue }) => !closed.has(issue.id)).map((share) => ({ key: share.issue.id, ...heldIssue(share.issue), share }));
  return (
    <SidebarSection title="Issues">
      <SidebarGroup title="Closes">
        {pull['closes'] === null ? <p className="text-fg-muted">The issues it closes have not been read yet.</p> : closes.length === 0 ? <p className="text-fg-muted">It closes no issue.</p> : <IssueList issues={closes} state={state} />}
      </SidebarGroup>
      {cites.length > 0 ? (
        <SidebarGroup title="Only Cites">
          <IssueList issues={cites} state={state} />
        </SidebarGroup>
      ) : null}
    </SidebarSection>
  );
}

const TaskIssue = ({ issue: { id, title } }: { issue: TitledState }) => (
  <span data-task-issue>
    <IssueOpenedIcon size={12} aria-hidden="true" className="mr-1 inline" />
    <span className="sr-only">Issue </span>
    <a href={hrefFor('issue', id)} className={ENTITY_LINK} onClick={(e) => e.stopPropagation()}>
      {title}
    </a>
  </span>
);

const LINK_SOURCE_WORDS: Readonly<Record<string, string>> = { tmb: 'recorded by tmb', commit: 'matched by commit', branch_name: 'matched by branch name' };

/** What it is linked to in words; null when it is tied to no task and no issue's task. */
const linkedWork = (pull: Row, tasks: readonly PullRequestTask[]): string | null => (pull['task_id'] ? 'Task' : tasks.length > 0 ? 'Issue' : null);

/** Its head and base branches; a pull request the syncer has not read is known by the branch tmb opened it from. */
function branchesText(pull: Row): string | null {
  const head = pull['head_branch'] ?? pull['feature_name'];
  if (!head) return null;
  return pull['base_branch'] ? `${String(head)} → ${String(pull['base_branch'])}` : String(head);
}

function PullRequestSidebar({ detail }: { detail: PullRequestDetail }) {
  const { pull_request: pull, tasks } = detail;
  const labels = listValues('labels')(pull);
  const linkedTo = linkedWork(pull, tasks);
  const author = authorOf(pull);
  return (
    <aside aria-label="Pull request details" className="min-w-0 space-y-4 md:order-last">
      <LinkedIssues detail={detail} />
      <DescriptionList
        items={[
          { term: 'State', detail: <StatusWord value={pullRequestStatus({ state: pull['state'] })} /> },
          { term: 'Draft', detail: pull['draft'] === true ? 'Yes' : 'No' },
          { term: 'Checks', detail: <ChecksCell row={pull} /> },
          { term: 'Review Decision', detail: pull['review_decision'] ? capitalized(String(pull['review_decision'])) : MUTED_DASH },
          ...(pull['auto_merge'] ? [{ term: 'Auto-merge', detail: `on (${String(pull['auto_merge'])})` }] : []),
          { term: <PlannerTerm />, detail: <PlannerFact row={pull} /> },
          { term: 'Author', detail: author === null ? MUTED_DASH : <AuthorLine author={author} inText /> },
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
  const text = typeof body === 'string' ? body.trim() : '';
  return (
    <Section title="Description">
      {text === '' ? (
        <Muted>No description is stored for this pull request. Either it has none on GitHub, or tmb has not read it since it began keeping descriptions.</Muted>
      ) : (
        <ol>
          <EntryRow data-description oneLine marker={<MarkerTile icon={NoteIcon} />} summary={<span data-first-line className="min-w-0 flex-1 truncate">{firstLine(text) || 'Open to read it'}</span>}>
            <Markdown>{text}</Markdown>
          </EntryRow>
        </ol>
      )}
    </Section>
  );
}

/** The user's comments that somebody else edited on GitHub: the page shows no others. */
function EditedComments({ edits, markOn }: { edits: readonly ShownRemoteEdit[]; markOn: (targetId: string) => ReactNode }) {
  if (edits.length === 0) return null;
  return (
    <Section title="Comments" total={`${exactCount(edits.length)} of yours edited on GitHub`}>
      <ol>
        {edits.map(({ target: { id }, mine }, i) => (
          <EntryRow
            key={id}
            data-comment
            entryId={id}
            oneLine
            rail={i < edits.length - 1}
            marker={<MarkerTile icon={CommentIcon} />}
            summary={<span data-first-line className="min-w-0 flex-1 truncate">{firstLine(mine) || 'Open to read it'}</span>}
            below={markOn(id)}
          >
            <Markdown>{mine}</Markdown>
          </EntryRow>
        ))}
      </ol>
    </Section>
  );
}

function sizeText({ additions, deletions, changed_files: files }: Row): string | null {
  if (typeof additions !== 'number' || typeof deletions !== 'number' || typeof files !== 'number') return null;
  return `+${exactCount(additions)} −${exactCount(deletions)} in ${exactCount(files)} ${files === 1 ? 'file' : 'files'}`;
}

export function PullRequestPage({ detail }: { detail: PullRequestDetail }) {
  const { pull_request: pull, failed_checks: failed, tasks } = detail;
  const heading = useRef<HTMLHeadingElement>(null);
  const { markOn, dialog } = useRemoteEdits(String(pull['id']), detail.remote_edits, () => heading.current);
  const url = String(pull['url']);
  const size = sizeText(pull);
  const author = authorOf(pull);
  const branches = branchesText(pull);
  const commitCount = pull['commit_count'];
  return (
    <div className="space-y-6">
      {dialog}
      <div className="space-y-2 border-b border-(--borderColor-default) pb-4">
        <h2 ref={heading} tabIndex={-1} className="text-2xl outline-none leading-tight break-words text-fg md:text-[32px]">{pullRequestTitle(pull)}</h2>
        {pull['title'] ? <p className="text-sm text-fg-muted">{pullRequestName(pull)}</p> : null}
        <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
          <Badge value={pullRequestStatus(pull)} />
          <span>
            opened <RelativeTime value={pull['opened_at']} />
            {author === null ? null : (
              <>
                {' by '}
                <AuthorLine author={author} inText />
              </>
            )}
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
          <span aria-hidden="true">·</span>
          <TraceLink kind="pull_request" id={String(pull['id'])} />
        </div>
        <p className="text-sm text-fg-muted">This page mirrors the pull request. To change it, open it on GitHub.</p>
      </div>
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_256px]">
        <PullRequestSidebar detail={detail} />
        <div className="min-w-0 space-y-8">
          <Description body={pull['body']} />
          <EditedComments edits={detail.remote_edits} markOn={markOn} />
          <TasksSection tasks={tasks} usage={detail.tasks_usage} workOf={({ issue }) => (issue === null ? null : <TaskIssue issue={issue} />)} none="No task is recorded for this pull request." />
          {failed.length > 0 ? (
            <Section title="Failed Checks" total={`${exactCount(failed.length)} failed`}>
              <DataTable rows={failed} columns={FAILED_CHECK_COLUMNS} filter={false} compact />
            </Section>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function PullRequestView({ id }: { id: string }) {
  const q = useApi<PullRequestDetail>(`pull-requests/${encodeURIComponent(id)}`);
  return <Loading q={q}>{(d) => <PullRequestPage key={id} detail={d} />}</Loading>;
}

// A record named on the Trace page: its words, its link and its state, and a link between two records as a sentence.
import { GitPullRequestIcon, type Icon, IssueOpenedIcon, LawIcon, NoteIcon, TasklistIcon } from '@primer/octicons-react';
import type { TraceEntry, TraceLink as Link, TracePullRequest, TraceRecord } from '../../api/index.ts';
import { Badge, ENTITY_LINK, entryHref, EntryKind, hrefFor, PullRequestLink, pullRequestName, pullRequestStatus } from '../../shared/index.ts';
import { firstLine } from '../../ui/index.ts';

/** In a sentence a name is cut here, without its full stop, and is whole on hover. */
const SHORT_NAME = 90;
const shortName = (name: string): string => (name.length > SHORT_NAME ? `${name.slice(0, SHORT_NAME).trimEnd()}…` : name.replace(/\.$/, ''));

export const ICON: Readonly<Record<TraceRecord['kind'], Icon>> = { issue: IssueOpenedIcon, task: TasklistIcon, pull_request: GitPullRequestIcon, decision: LawIcon, note: NoteIcon };
const KIND_WORDS: Readonly<Record<TraceRecord['kind'], string>> = { issue: 'Issue', task: 'Task', pull_request: 'Pull request', decision: 'Decision', note: 'Note' };

/** What the record is, in a word: a note that waits on an issue is an assumption. */
export const kindWords = (record: TraceRecord): string => (record.kind === 'note' && record.is_assumption ? 'Assumption' : KIND_WORDS[record.kind]);

const isEntry = (record: TraceRecord): record is TraceEntry => record.kind === 'decision' || record.kind === 'note';

export function recordName(record: TraceRecord): string {
  if (isEntry(record)) return firstLine(record.opening) || `${kindWords(record)} with no text`;
  return record.title || (record.kind === 'pull_request' ? pullRequestName(record.url) : `${kindWords(record)} ${record.id}`);
}

/** The record's own page; a decision or a note stands on that of its issue or its pull request. */
function recordHref(record: TraceRecord): string {
  if (!isEntry(record)) return hrefFor(record.kind, record.id);
  return record.issue === null ? hrefFor('pull_request', record.pull_request_id) : entryHref(`issues/${encodeURIComponent(record.issue.id)}`, record.id);
}

export function RecordLink({ record, short = false, className = ENTITY_LINK }: { record: TraceRecord; short?: boolean; className?: string }) {
  const name = recordName(record);
  return (
    <a href={recordHref(record)} title={name} className={`${className} wrap-anywhere`}>
      {short ? shortName(name) : name}
    </a>
  );
}

/** An issue's, a task's or a pull request's state; a decision and a note have none. */
export function RecordState({ record }: { record: TraceRecord }) {
  if (isEntry(record)) return null;
  return <Badge value={record.kind === 'pull_request' ? pullRequestStatus(record) : record.state} />;
}

/** The record's kind, name and state on one wrapping line. */
export const RecordLine = ({ record }: { record: TraceRecord }) => (
  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
    <EntryKind>{kindWords(record)}</EntryKind>
    <RecordLink record={record} className={`${ENTITY_LINK} min-w-0 font-semibold`} />
    <RecordState record={record} />
  </span>
);

/** The issue a task, a decision or a note is on. */
export function OnIssue({ record }: { record: TraceRecord }) {
  const issue = 'issue' in record ? record.issue : null;
  return issue === null ? null : (
    <span>
      on <RecordLink record={{ kind: 'issue', ...issue }} short />
    </span>
  );
}

export const PullRequests = ({ pullRequests }: { pullRequests: readonly TracePullRequest[] }) => (
  <>
    {pullRequests.map((each) => (
      <span key={each.id} className="inline-flex items-center gap-1.5">
        <PullRequestLink id={each.id} url={each.url} />
        <Badge value={pullRequestStatus(each)} />
      </span>
    ))}
  </>
);

const RELATION_WORDS: Readonly<Record<Exclude<Link['relation'], 'own_issue'>, string>> = {
  replaces: 'replaces',
  narrows: 'narrows',
  conflicts_with: 'conflicts with',
  waits_on: 'waits on',
  applies_to: 'applies to',
  parent: 'is a sub-issue of',
  blocked_by: 'is blocked by',
  duplicate_of: 'is a duplicate of',
};

/** One link in plain words with its own reason; an end that is `itself`, the record the line stands under, or the trace's `start` is not named again. */
export function LinkWords({ link: { relation, from, to, reason }, itself, start }: { link: Link; itself?: string; start: TraceRecord }) {
  const named = (record: TraceRecord, isFirst: boolean) => {
    if (record.id === itself) return isFirst ? 'It' : 'it';
    if (record.id === start.id) return `${isFirst ? 'This' : 'this'} ${kindWords(start).toLowerCase()}`;
    return <RecordLink record={record} short className="tmb-link" />;
  };
  const isMoved = relation === 'own_issue';
  return (
    <p className="text-xs wrap-anywhere text-fg-muted">
      {isMoved ? <>It was started after {named(from, false)}, on its issue {named(to, false)}</> : <>{named(from, true)} {RELATION_WORDS[relation]} {named(to, false)}</>}
      {reason === null ? '.' : `: ${reason}`}
    </p>
  );
}

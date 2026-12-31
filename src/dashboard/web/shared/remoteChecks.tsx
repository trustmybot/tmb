import { LinkExternalIcon } from '@primer/octicons-react';
import type { FailedRemoteCheck, LinkedTask } from '../api/index.ts';
import { Disclosure } from '../ui/index.ts';
import { ENTITY_LINK, hrefFor, Sha, SHA_LENGTH } from './columns.tsx';
import { statusLook } from './status.ts';
import { SmallTaskRow } from './TaskRow.tsx';

const NOT_KNOWN = 'not_known';

/** How a failed remote check ended, as the pages tell it apart: on a base branch, which never closes, `closed` says that the check no longer runs there. */
export const shownEnding = <Ending,>(ending: Ending, ranOn?: FailedRemoteCheck['ran_on']): Ending | 'gone' => (ranOn === 'base_branch' && ending === 'closed' ? 'gone' : ending);

/** The status a failed remote check's ending is shown under in the status map; null is one not known yet. */
export function endingStatus(ending: unknown, ranOn?: FailedRemoteCheck['ran_on']): string {
  const shown = shownEnding(ending, ranOn);
  return `check_${typeof shown === 'string' ? shown : NOT_KNOWN}`;
}

export const endingWord = (ending: unknown): string => statusLook(endingStatus(ending)).word;

/** The remote's word for a pull request's checks, as the status it is here; one not listed keeps its own words. */
const CHECKS: Readonly<Record<string, string>> = { success: 'passed', failure: 'failed', error: 'failed', pending: 'pending', expected: 'pending' };

/** The status of a pull request's checks as a whole; null when the record holds none. */
export const checksStatus = (checks: unknown): string | null => (typeof checks === 'string' && checks !== '' ? (CHECKS[checks] ?? checks) : null);

/** The status a pull request is shown under: an open one that is a draft reads as a draft, and one closed without merging has a mark apart from a closed issue's. */
export function pullRequestStatus({ state, draft }: { state?: unknown; draft?: unknown }): string {
  if (state === 'closed') return 'pr_closed';
  return state === 'open' && draft === true ? 'draft' : String(state);
}

/** `#12` from a pull request's address, or the address itself when it names no number. */
export function pullRequestName(url: string): string {
  const number = /\/(\d+)$/.exec(url)?.[1];
  return number === undefined ? url : `#${number}`;
}

type RemoteLinkProps = { href: string | null; title?: string; truncate?: boolean; children: string };

/** A page on the remote, marked by an icon as leaving the dashboard; plain text when the remote gives no page. With `truncate` it shrinks to its flex row on one line, its text cut before the icon and whole on hover. */
export function RemoteLink({ href, truncate = false, children, title = truncate ? children : undefined }: RemoteLinkProps) {
  if (href === null) return <span title={title} className={truncate ? 'min-w-0 truncate' : undefined}>{children}</span>;
  return (
    <a href={href} title={title} target="_blank" rel="noreferrer noopener" className={`${ENTITY_LINK} ${truncate ? 'flex min-w-0 items-center' : 'wrap-anywhere'}`} onClick={(e) => e.stopPropagation()}>
      {truncate ? <span className="min-w-0 truncate">{children}</span> : children}
      <LinkExternalIcon size={12} className={`ml-1 text-fg-muted ${truncate ? 'shrink-0' : 'inline'}`} aria-label="opens on the remote" />
    </a>
  );
}

/** An icon right after the name of what is changed on GitHub and not here, linked to it there; nothing when the remote gives no page. Its margins keep the 24px press area from making the name's line taller. */
export function ChangeOnGitHub({ name, href, 'data-tour': tour }: { name: string; href: string | null; 'data-tour'?: string }) {
  if (href === null) return null;
  const action = `Change ${name} on GitHub`;
  return (
    <a
      href={href}
      title={action}
      aria-label={action}
      target="_blank"
      rel="noreferrer noopener"
      data-tour={tour}
      className="tmb-plain-link -my-1.5 -ml-[2px] inline-flex size-[24px] shrink-0 items-center justify-center rounded-chip align-middle text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)"
    >
      <LinkExternalIcon size={12} aria-hidden="true" />
    </a>
  );
}

/** The link to a pull request's own page here, by its number. */
export const PullRequestLink = ({ id, url }: { id: string; url: string }) => (
  <a href={hrefFor('pull_request', id)} title={url} className={ENTITY_LINK} onClick={(e) => e.stopPropagation()}>
    {pullRequestName(url)}
  </a>
);

/** Where a failed remote check ran, in words, such as `dev` or `the merge queue of dev`; null for one on a pull request. */
export function branchPlace({ ran_on, branch }: Pick<FailedRemoteCheck, 'ran_on' | 'branch'>): string | null {
  if (ran_on === 'pull_request') return null;
  return ran_on === 'merge_queue' ? `the merge queue of ${branch}` : branch;
}

/** Where a failed remote check ran: its pull request's page here, or the branch with its commit's page on the remote. */
export function RanOn({ check }: { check: Pick<FailedRemoteCheck, 'ran_on' | 'branch' | 'pull_request_id' | 'pull_request_url' | 'head_commit' | 'commit_url'> }) {
  if (check.pull_request_id !== null && check.pull_request_url !== null) return <PullRequestLink id={check.pull_request_id} url={check.pull_request_url} />;
  return (
    <>
      {branchPlace(check)} at {check.commit_url === null ? <Sha sha={check.head_commit} /> : <RemoteLink href={check.commit_url} title={check.head_commit}>{check.head_commit.slice(0, SHA_LENGTH)}</RemoteLink>}
    </>
  );
}

export function TaskLinks({ tasks }: { tasks: readonly LinkedTask[] }) {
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

/** More candidates than this start folded, so the note stays short. */
const CANDIDATES_SHOWN = 3;

/** The tasks a failed remote check may come from: candidates, never the cause. Nothing when the record names none. */
export function MayComeFrom({ tasks }: { tasks: readonly LinkedTask[] }) {
  if (tasks.length === 0) return null;
  return (
    <Disclosure size="small" defaultOpen={tasks.length <= CANDIDATES_SHOWN} summary={`It may come from ${tasks.length === 1 ? 'one task' : `any of ${tasks.length} tasks`}`}>
      <ul className="space-y-1">
        {tasks.map((task) => (
          <SmallTaskRow key={task.id} task={task} />
        ))}
      </ul>
    </Disclosure>
  );
}

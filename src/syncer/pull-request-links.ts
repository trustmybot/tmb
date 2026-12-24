// Links a held pull request to its work by the record's evidence, as tmb's syncer: one with no link to the one work it
// belongs to, and each to its tasks. At the fold that brings it in or changes it, and in the `pull-request-links`
// backfill for those held from before. Sends nothing.
import type { Actor, EvidenceMatch, HeldPullRequest, LinkedTask, LinkEvidence, Store } from "../engine/index.ts";

/**
 * The sync_state row of `pull-request-links`: `fullPassAt` is when the pull requests held with no link were
 * listed, once, and `resume` holds the record ids of those the rule has not judged since.
 */
export const PULL_REQUEST_LINKS_ROW = "backfill_pull_request_links";

const rowOf = (store: Store, remote: string) => store.mirror.syncRows(remote).find((row) => row.list === PULL_REQUEST_LINKS_ROW);

/** Whether the pull requests of a remote held with no link were listed. */
export const linksListed = (store: Store, remote: string): boolean => (rowOf(store, remote)?.fullPassAt ?? null) !== null;

/** The pull requests of a remote not judged yet; empty when none were listed. */
export function notJudged(store: Store, remote: string): Set<string> {
  return new Set(JSON.parse(rowOf(store, remote)?.resume ?? "[]") as string[]);
}

/** Takes the judged pull requests off the remote's list, linked or not. */
export function keepJudged(store: Store, remote: string, judged: readonly string[]): void {
  const row = rowOf(store, remote);
  if (row === undefined || row.resume === null || judged.length === 0) return;
  const left = [...notJudged(store, remote)].filter((id) => !judged.includes(id));
  store.mirror.putSyncRow({ ...row, resume: left.length === 0 ? null : JSON.stringify(left) });
}

/** Applies the rule to one pull request with no link: links it when one work is named, and returns what the evidence named. */
export function linkByEvidence(store: Store, actor: Actor, evidence: LinkEvidence, pullRequest: HeldPullRequest): EvidenceMatch | null {
  const match = evidence.matchOf(pullRequest);
  if (match !== null && "link" in match) store.mirror.updateMirrored(actor, "pull_request", pullRequest.id, { ...match.link, link_source: match.by });
  return match;
}

/** The tasks a pull request is linked to once the rule is applied to the commits the record holds of it; writes nothing. */
export const tasksByEvidence = (store: Store, evidence: LinkEvidence, pullRequest: HeldPullRequest): LinkedTask[] =>
  store.pullRequestTasks.after(pullRequest.id, evidence.tasksOf(pullRequest, store.pullRequestCommits.list(pullRequest.id)));

/** Links a pull request to its tasks, in the place of the links that no longer hold, and returns them. */
export const linkTasks = (store: Store, actor: Actor, evidence: LinkEvidence, pullRequest: HeldPullRequest): LinkedTask[] =>
  store.pullRequestTasks.recordTasks(actor, pullRequest.id, evidence.tasksOf(pullRequest, store.pullRequestCommits.list(pullRequest.id)));

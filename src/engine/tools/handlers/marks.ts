// The mark on GitHub: when tmb records a review's verdict or a Human waiver, it sets a commit
// status on that exact commit, so the repo's own branch protection can require it before a merge.
// A mark that could not be sent is recorded as not sent and sent at the next occasion (a review,
// a waiver, a running listener's check once a remote-tracking branch holds the commit, once the
// syncer reads its pull request, or, with pull requests off, once features are listed after its push);
// it never fails the review. Only the newest mark of a commit is ever sent, so an old one never
// overwrites a newer verdict. tmb only reads branch protection.
import { githubRepoOf, setCommitStatus } from "../../platform/index.ts";
import type { Actor, ReviewMark, Store } from "../../record/index.ts";

/** The status check's name, the one the Human requires in the base branch's protection. */
export const MARK_CONTEXT = "tmb/review";
export type MarkKind = "pass" | "fail" | "waiver";
export type MarkState = "success" | "failure";
/** What a mark is for: a feature branch's commit, or, on an old record's mark, one task's. */
export type MarkParent = { taskId: string } | { featureId: string };

/** What became of a mark: set on GitHub or not, or skipped because origin is no GitHub repository. */
export type MarkResult = { commit: string; state: MarkState; description: string; sent: boolean; why?: string } | { skipped: string };

const NOT_GITHUB = "origin is not a GitHub repository";

function blockingCount(count: number): string {
  return `${count} blocking finding${count === 1 ? "" : "s"}`;
}

/** Who waived a review, as a mark names them: the user, or the role that waived it. */
export function waivedBy(by: Actor): string {
  if (by.kind === "human") return "the user";
  return by.kind === "agent" ? `the ${by.role}` : "tmb";
}

/** The mark's state and text for a verdict or a waiver. */
function markOf(kind: MarkKind, reason: string | number | undefined, by: Actor): { state: MarkState; description: string } {
  if (kind === "pass") return { state: "success", description: "Passed tmb's review" };
  if (kind === "fail") return { state: "failure", description: `Failed tmb's review: ${blockingCount(typeof reason === "number" ? reason : 0)}` };
  return { state: "success", description: `Passed: review waived by ${waivedBy(by)}: ${String(reason ?? "").trim()}` };
}

/**
 * Sets the mark for a verdict or a waiver on `commit` of `parent` and records it. `detail` is the
 * number of blocking findings for a fail and the reason for a waiver. Never throws: a mark that
 * could not be sent is recorded as such and sent at the next occasion. `waiver` is who waived the
 * review when it is not `actor`, as for a waiver carried over a rebase.
 */
export function markReviewed(store: Store, actor: Actor, projectDir: string, parent: MarkParent, commit: string, kind: MarkKind, detail?: string | number, waiver?: Actor): MarkResult {
  try {
    const repo = githubRepoOf(projectDir);
    if (repo === null) return { skipped: NOT_GITHUB };
    sendPendingMarks(store, actor, projectDir, (other) => other !== commit);
    const { state, description } = markOf(kind, detail, waiver ?? actor);
    const sent = setCommitStatus(projectDir, repo, commit, MARK_CONTEXT, state, description);
    store.recordReviewMark(actor, {
      ...parent,
      commitSha: commit,
      kind,
      state,
      sentAt: sent.ok ? new Date().toISOString() : null,
      description,
      ...(sent.ok ? {} : { detail: { why: sent.why } }),
    });
    return sent.ok ? { commit, state, description, sent: true } : { commit, state, description, sent: false, why: sent.why };
  } catch (error) {
    return { skipped: `the mark was not set: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** GitHub's answer for a commit it does not have: one not pushed yet, or one a rebase left behind. */
function commitNotOnGithub(why: string): boolean {
  return /\b422\b|No commit found/i.test(why);
}

/**
 * Sends each commit's newest mark that is still not sent. An older mark of a commit with a newer
 * one is never sent. `wanted` says which commits to try. A commit
 * GitHub does not have yet is passed over and its mark waits; any other failure stops the sending,
 * since GitHub is then most likely out of reach, and `refused` is told of it.
 */
function sendPendingMarks(store: Store, actor: Actor, projectDir: string, wanted: (commit: string) => boolean = () => true, refused?: (commit: string, why: string) => void): { sent: number; pending: number } {
  const repo = githubRepoOf(projectDir);
  const newest = new Map<string, ReviewMark>();
  for (const mark of store.listReviewMarks()) newest.set(mark.commitSha, mark);
  const unsent = [...newest.values()].filter((mark) => mark.sentAt === null && wanted(mark.commitSha));
  if (repo === null) return { sent: 0, pending: unsent.length };
  let sent = 0;
  for (const mark of unsent) {
    const result = setCommitStatus(projectDir, repo, mark.commitSha, MARK_CONTEXT, mark.state as MarkState, mark.description);
    if (!result.ok) {
      if (commitNotOnGithub(result.why)) continue;
      refused?.(mark.commitSha, result.why);
      break;
    }
    store.markSent(actor, mark.id, new Date().toISOString());
    sent += 1;
  }
  return { sent, pending: unsent.length - sent };
}

/** Like sendPendingMarks, but never throws: nothing waits on GitHub's statuses. */
export function trySendPendingMarks(store: Store, actor: Actor, projectDir: string, wanted?: (commit: string) => boolean, refused?: (commit: string, why: string) => void): void {
  try {
    sendPendingMarks(store, actor, projectDir, wanted, refused);
  } catch {
    // The marks stay recorded as not sent, for the next occasion.
  }
}

/** The line saying what became of a mark; null when origin is no GitHub repository. */
export function markLine(mark: MarkResult): string | null {
  if ("skipped" in mark) return mark.skipped === NOT_GITHUB ? null : `No mark was set on GitHub: ${mark.skipped}.`;
  if (mark.sent) return `Marked ${MARK_CONTEXT} ${mark.state} on ${mark.commit.slice(0, 12)} on GitHub.`;
  if (commitNotOnGithub(mark.why ?? "")) return `GitHub does not have ${mark.commit.slice(0, 12)} yet; tmb sends its mark ${MARK_CONTEXT} ${mark.state} soon after the push while a session is open, once it reads a pull request at that commit, or, with pull requests off, when feature_list runs after the push.`;
  return `The mark on GitHub was not sent (${mark.why ?? "no reason given"}); tmb sends it on the next review or waiver, soon after the push while a session is open, once it reads a pull request at that commit, or, with pull requests off, when feature_list runs after the push.`;
}

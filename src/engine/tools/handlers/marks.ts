// The mark on GitHub: when tmb records a review's verdict or a Human waiver, it sets a commit
// status on that exact commit, so the repo's own branch protection can require it before a merge.
// A mark that could not be sent is recorded as not sent and sent at the next occasion (a review,
// a waiver, the push of its commit past tmb's pre-push hook, once the syncer reads its pull request, or,
// with pull requests off, once features are listed after its push); it never fails the review. Only the
// newest mark of a commit is ever sent, so an old one never overwrites a newer verdict. tmb only reads
// branch protection.
import { type GhResult, type GithubRepo, githubRepoOf, setCommitStatus } from "../../platform/index.ts";
import type { Actor, ReviewMark, Store } from "../../record/index.ts";
import { openProjectStore } from "../../workspace/index.ts";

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

/** Each commit's newest mark. */
const newestMarks = (store: Store): Map<string, ReviewMark> => new Map(store.listReviewMarks().map((mark) => [mark.commitSha, mark]));

/**
 * Sends each commit's newest mark that is still not sent. An older mark of a commit with a newer
 * one is never sent. `wanted` says which commits to try. A commit
 * GitHub does not have yet is passed over and its mark waits; any other failure stops the sending,
 * since GitHub is then most likely out of reach.
 */
function sendPendingMarks(store: Store, actor: Actor, projectDir: string, wanted: (commit: string) => boolean = () => true): { sent: number; pending: number } {
  const repo = githubRepoOf(projectDir);
  const unsent = [...newestMarks(store).values()].filter((mark) => mark.sentAt === null && wanted(mark.commitSha));
  if (repo === null) return { sent: 0, pending: unsent.length };
  let sent = 0;
  for (const mark of unsent) {
    const result = setCommitStatus(projectDir, repo, mark.commitSha, MARK_CONTEXT, mark.state as MarkState, mark.description);
    if (!result.ok) {
      if (commitNotOnGithub(result.why)) continue;
      break;
    }
    store.markSent(actor, mark.id, new Date().toISOString());
    sent += 1;
  }
  return { sent, pending: unsent.length - sent };
}

/** Like sendPendingMarks, but never throws: nothing waits on GitHub's statuses. */
export function trySendPendingMarks(store: Store, actor: Actor, projectDir: string, wanted?: (commit: string) => boolean): void {
  try {
    sendPendingMarks(store, actor, projectDir, wanted);
  } catch {
    // The marks stay recorded as not sent, for the next occasion.
  }
}

/** The commits an allowed push brings to GitHub whose review mark waits for it, and the folder of the repo they are in. */
export type WaitingMarks = { dir: string; commits: string[] };

/** Those of `commits` whose newest mark is not sent. */
export function commitsWithUnsentMark(store: Store, commits: readonly string[]): string[] {
  const newest = newestMarks(store);
  return [...new Set(commits)].filter((commit) => newest.get(commit)?.sentAt === null);
}

/** How long a push's own process tries to send its marks: the pause before the second try, how much longer each later one is, and when it gives up, counted from its start. */
export const PUSHED_MARK_RETRY = { firstPauseMs: 1_000, growth: 2, endMs: 120_000 } as const;

/** Whether GitHub refused for good, so asking again changes nothing. It answers a rate limit with a 403 too, and that one passes. */
function isRefusal(why: string): boolean {
  return /\bHTTP 40[134]\b/.test(why) && !/rate limit/i.test(why);
}

/** A pushed commit whose mark is still to send: the mark last tried, and whether a newer one was recorded since, so an older one may have reached GitHub after it. */
type PushedTip = { readonly commit: string; tried: string | null; overtaken: boolean };

/**
 * Sends the newest mark of `tip`, and again while a newer one was recorded during the send: that one goes
 * even when it is recorded as sent, as the older may have landed after it. Null when nothing was left to send.
 */
function sendNewestMark(store: Store, actor: Actor, dir: string, repo: GithubRepo, tip: PushedTip, send: typeof setCommitStatus): GhResult | null {
  let result: GhResult | null = null;
  for (;;) {
    const mark = newestMarks(store).get(tip.commit);
    if (mark === undefined) return result;
    if (tip.tried !== null && tip.tried !== mark.id) tip.overtaken = true;
    if (mark.sentAt !== null && !tip.overtaken) return result;
    result = send(dir, repo, tip.commit, MARK_CONTEXT, mark.state as MarkState, mark.description);
    tip.tried = mark.id;
    if (!result.ok) return result;
    tip.overtaken = false;
    if (mark.sentAt === null) store.markSent(actor, mark.id, new Date().toISOString());
  }
}

export type PushedMarksOptions = {
  /** Told one line per commit: what became of its mark. */
  log: (line: string) => void;
  /** The clock, the pause between two tries and the send itself, unless a test stands in. */
  now?: () => number;
  pause?: (ms: number) => Promise<unknown>;
  send?: typeof setCommitStatus;
};

/**
 * Sends the waiting marks of `commits`, which a push is bringing to the GitHub repository of the repo at
 * `dir`. The push ends only after its hook, so while GitHub lacks a commit or cannot be reached it tries
 * again, by PUSHED_MARK_RETRY; a refusal ends it. A mark it leaves waits for the other occasions.
 */
export async function sendPushedMarks(projectDir: string, actor: Actor, dir: string, commits: readonly string[], options: PushedMarksOptions): Promise<void> {
  const { log, now = Date.now, pause = Bun.sleep, send = setCommitStatus } = options;
  const say = (commit: string, what: string): void => log(`${commit.slice(0, 12)}: its review mark was ${what}`);
  const end = now() + PUSHED_MARK_RETRY.endMs;
  let left = commits.map((commit): PushedTip => ({ commit, tried: null, overtaken: false }));
  for (let wait: number = PUSHED_MARK_RETRY.firstPauseMs; ; wait *= PUSHED_MARK_RETRY.growth) {
    // Opened for each try: the project may be gone, or a newer build may have changed its record, since the last.
    const opened = openProjectStore(projectDir, { create: false });
    let why: string | null = null;
    let isOver = false;
    if (!opened.ok) {
      why = opened.error.message;
      isOver = true;
    } else {
      try {
        const repo = githubRepoOf(dir);
        const waiting: PushedTip[] = [];
        for (const [index, tip] of left.entries()) {
          const result = repo === null ? ({ ok: false, why: NOT_GITHUB, notFound: false } as const) : sendNewestMark(opened.store, actor, dir, repo, tip, send);
          if (result === null || result.ok) {
            say(tip.commit, result === null ? "already sent" : "sent");
            continue;
          }
          why = result.why;
          isOver = repo === null || isRefusal(why);
          waiting.push(tip);
          if (commitNotOnGithub(why)) continue;
          // GitHub refuses or is out of reach, so the rest would fare the same.
          waiting.push(...left.slice(index + 1));
          break;
        }
        left = waiting;
      } finally {
        opened.store.close();
      }
    }
    if (left.length === 0) return;
    const remaining = end - now();
    if (isOver || remaining <= 0) {
      for (const { commit } of left) say(commit, `not sent (${why})`);
      return;
    }
    await pause(Math.min(wait, remaining));
  }
}

/** The line saying what became of a mark; null when origin is no GitHub repository. */
export function markLine(mark: MarkResult): string | null {
  if ("skipped" in mark) return mark.skipped === NOT_GITHUB ? null : `No mark was set on GitHub: ${mark.skipped}.`;
  if (mark.sent) return `Marked ${MARK_CONTEXT} ${mark.state} on ${mark.commit.slice(0, 12)} on GitHub.`;
  if (commitNotOnGithub(mark.why ?? "")) return `GitHub does not have ${mark.commit.slice(0, 12)} yet; tmb sends its mark ${MARK_CONTEXT} ${mark.state} soon after a push that tmb's pre-push hook judges, once it reads a pull request at that commit, or, with pull requests off, when feature_list runs after the push.`;
  return `The mark on GitHub was not sent (${mark.why ?? "no reason given"}); tmb sends it on the next review or waiver, soon after a push of that commit that tmb's pre-push hook judges, once it reads a pull request at that commit, or, with pull requests off, when feature_list runs after the push.`;
}

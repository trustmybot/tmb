// The detailed reads of the base branch's commits within one poll: each commit once, several a request, in smaller parts when the remote
// refuses that many, and at most BASE_REQUESTS_MAX requests. A commit that cannot be read is asked for by itself, and less and less often.
import type { Store } from "../engine/index.ts";
import { type CommitChecks, isWaitedFor, lackedFieldsOf, readCommitChecks } from "./failed-checks.ts";
import { COMMIT_CHECKS_BATCH, isBranchSuite, type Repo, remoteName } from "./github.ts";
import type { Refusal } from "./reader.ts";
import type { Ask } from "./transport.ts";
import type { BaseCommit } from "./types.ts";

/** The most requests for commits' checks one poll makes for the base branch, further pages of one commit's suites or runs left out. */
export const BASE_REQUESTS_MAX = 10;

/** What is kept between polls of the reads that failed. */
export type FailedReads = {
  /** The commits that could not be read, asked for by themselves: their checks as the history gave them, when a read first failed and when the last one did. */
  unread: Record<string, Retry & { checks: string | null }>;
  /** How many commits a request may hold, and since when, where the remote refused more; kept for a day. */
  part?: { commits: number; since: string };
};

/** Since when a commit is asked for again and again to no end, and when it last was. */
export type Retry = { since: string; last: string };
/** Whether such a commit is due again: each wait is as long as it has been asked for. */
export const isRetryDue = ({ since, last }: Retry, now: Date): boolean => now.getTime() - Date.parse(last) >= Date.parse(last) - Date.parse(since);

const NO_REMOTE: readonly Refusal["cannot"][] = ["no_client", "no_sign_in", "no_network"];

export class CommitReads {
  /** The first failure of the poll, a wait before all. */
  failure: Refusal | null = null;
  private readonly found = new Map<string, CommitChecks>();
  private readonly unread: FailedReads["unread"];
  private readonly refusedNow = new Set<string>();
  private readonly partKept: FailedReads["part"];
  private part: number;
  private asked = 0;
  private isStopped = false;

  constructor(private readonly options: { store: Store; repo: Repo; ask: Ask; now: Date }, kept: FailedReads) {
    this.unread = { ...kept.unread };
    this.partKept = kept.part !== undefined && isWaitedFor(kept.part.since, options.now) ? kept.part : undefined;
    this.part = this.partKept?.commits ?? COMMIT_CHECKS_BATCH;
  }

  /** The checks found on a commit, undefined when it was not read. */
  of(commit: string): CommitChecks | undefined {
    return this.found.get(commit);
  }

  all(): CommitChecks[] {
    return [...this.found.values()];
  }

  /** Whether what ran on a commit is known: it was read, or has no check. */
  isRead({ commit, checks }: BaseCommit): boolean {
    return checks === null || this.found.has(commit);
  }

  /** When the last read of a commit failed; null when none did. */
  failedAt(commit: string): string | null {
    return this.unread[commit]?.last ?? null;
  }

  /** Whether a commit may be asked for: one that failed waits as long again as it has failed for, unless its checks changed. */
  isDue({ commit, checks }: BaseCommit): boolean {
    const failed = this.unread[commit];
    if (failed === undefined) return true;
    if (this.refusedNow.has(commit)) return false;
    return failed.checks !== checks || isRetryDue(failed, this.options.now);
  }

  /** Reads the first of these commits, with as many of the others as its request may hold; false when it could not be read. */
  async reach(wanted: readonly BaseCommit[]): Promise<boolean> {
    const first = wanted[0]!;
    while (!this.isRead(first)) {
      if (this.isStopped || this.asked >= BASE_REQUESTS_MAX || !this.isDue(first)) return false;
      const neverFailed = wanted.filter((commit) => !this.isRead(commit) && this.failedAt(commit.commit) === null);
      await this.read(this.failedAt(first.commit) === null ? neverFailed.slice(0, this.part) : [first]);
    }
    return true;
  }

  private async read(commits: readonly BaseCommit[]): Promise<void> {
    const { store, repo, ask, now } = this.options;
    this.asked += 1;
    const { commits: read, failure } = await readCommitChecks({ repo, ask, now, of: { ids: commits.map(({ id }) => id) }, isOwnSuite: isBranchSuite, ...lackedFieldsOf(store, remoteName(repo)) });
    if (failure === null) {
      for (const { commit } of commits) {
        this.found.set(commit, read.get(commit) ?? { failed: [], passes: [], checks: null, isRunning: false });
        delete this.unread[commit];
      }
      return;
    }
    this.failure = failure.waitUntil !== null ? failure : (this.failure ?? failure);
    if (failure.waitUntil !== null || NO_REMOTE.includes(failure.cannot)) {
      this.isStopped = true;
      return;
    }
    if (commits.length > 1) {
      this.part = Math.floor(commits.length / 2);
      return;
    }
    const { commit, checks } = commits[0]!;
    const before = this.unread[commit];
    this.unread[commit] = { checks, since: before?.checks === checks ? before.since : now.toISOString(), last: now.toISOString() };
    this.refusedNow.add(commit);
    // This commit was at fault, not how many were asked for. A remote that answered nothing yet is not asked more.
    this.part = this.partKept?.commits ?? COMMIT_CHECKS_BATCH;
    this.isStopped = this.found.size === 0;
  }

  /** What to keep for the next poll, of the commits still in the history. */
  kept(commits: readonly BaseCommit[]): FailedReads {
    const unread = Object.fromEntries(commits.flatMap(({ commit }) => (this.unread[commit] === undefined ? [] : [[commit, this.unread[commit]]])));
    if (this.part >= COMMIT_CHECKS_BATCH) return { unread };
    return { unread, part: this.part === this.partKept?.commits ? this.partKept : { commits: this.part, since: this.options.now.toISOString() } };
  }
}

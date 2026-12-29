// The failed remote checks the pages show. The engine's read works out how each ended, the tasks it may
// come from and the tasks that fix it (failed-check-work.ts); this only shapes its answer and links nothing itself.
import { type FailedCheckEnding, type FailedCheckPlace, failedChecksOfTask, type FailedCheckWork, pageFailedCheckWork, type Store } from "../../engine/index.ts";

export type LinkedTask = { id: string; title: string; state: string };

/** A pull request as a failed check names it; `head_commit` is its commit the failure is judged by, null when the record names none. */
export type PullRequestRef = { id: string; url: string; head_commit: string | null };

export type FailedRemoteCheck = {
  id: string;
  name: string;
  /** Its page on the remote; null when the remote gives none. */
  url: string | null;
  ran_on: FailedCheckPlace;
  /** The base branch it ran on, or that its merge queue merges into; null for one on a pull request. */
  branch: string | null;
  /** The pull request it ran on; both null for one on a base branch or a merge queue. */
  pull_request_id: string | null;
  pull_request_url: string | null;
  /** The pull request it ran on, or those tied to it, the last merged first. */
  pull_requests: PullRequestRef[];
  /** The commit it ran on. */
  head_commit: string;
  /** That commit's page on the remote; null for one on a pull request, whose own page shows it. */
  commit_url: string | null;
  /** The remote's word for its result, such as `failure` or `timed_out`. */
  conclusion: string;
  /** When it ended; null when the remote names no time. */
  ended_at: string | null;
  recorded_at: string;
  /** How it ended; null while that is not known. */
  ending: FailedCheckEnding | null;
  /** Our own review had passed the failing commit, or that of a pull request tied to it, before the check failed, as the engine reads it. */
  escaped_review: boolean;
  /** The pull requests whose commit such a review had passed, and when. */
  passed_reviews: Array<{ pull_request_id: string; at: string }>;
  /** Candidates, never the cause. */
  may_come_from: LinkedTask[];
  fixed_by: LinkedTask[];
};

/** An ending as the filters and the counts tell it apart: on a base branch, which never closes, `closed` says that the check no longer runs there, here `gone`. */
export type ShownEnding = FailedCheckEnding | "gone" | null;
export const shownEnding = ({ ending, ran_on }: Pick<FailedRemoteCheck, "ending" | "ran_on">): ShownEnding => (ran_on === "base_branch" && ending === "closed" ? "gone" : ending);

/** Which failed checks a page shows, all when empty: those of one repo, or those of some pull requests and of some places. */
type Shown = { repoId?: string; pullRequestIds?: string[]; ranOn?: FailedCheckPlace[] };

/** How many failed checks the repo has, or the record when none is named. */
export const failedRemoteCheckCount = (store: Store, repoId?: string): number => pageFailedCheckWork(store, { repoId, limit: 0, offset: 0 }).total;

const linked = ({ task }: { task: LinkedTask }): LinkedTask => ({ id: task.id, title: task.title, state: task.state });

function commitUrlOf(store: Store, { id, headCommit }: FailedCheckWork["check"]): string | null {
  const remote = store.failedChecks.remoteOf(id);
  return remote === null ? null : `https://${remote}/commit/${headCommit}`;
}

const shownCheck = (store: Store) => ({ check, pullRequestUrl, pullRequests, ending, passedReviews, mayComeFrom, fixedBy }: FailedCheckWork): FailedRemoteCheck => ({
  id: check.id,
  name: check.name,
  url: check.url,
  ran_on: check.ranOn,
  branch: check.branch,
  pull_request_id: check.pullRequestId,
  pull_request_url: pullRequestUrl,
  pull_requests: pullRequests.map(({ id, url, headCommit }) => ({ id, url, head_commit: headCommit })),
  head_commit: check.headCommit,
  commit_url: commitUrlOf(store, check),
  conclusion: check.conclusion,
  ended_at: check.endedAt,
  recorded_at: check.createdAt,
  ending,
  escaped_review: passedReviews.length > 0,
  passed_reviews: passedReviews.map(({ pullRequestId, at }) => ({ pull_request_id: pullRequestId, at })),
  may_come_from: mayComeFrom.map(linked),
  fixed_by: fixedBy.map(linked),
});

/** The failed checks shown, the newest failure first. */
export const failedRemoteChecks = (store: Store, { limit = Number.MAX_SAFE_INTEGER, ...shown }: Shown & { limit?: number } = {}): FailedRemoteCheck[] =>
  pageFailedCheckWork(store, { ...shown, limit, offset: 0 }).checks.map(shownCheck(store));

/** The failed checks one task may have caused, and those it fixes, the newest failure first. */
export function failedRemoteChecksOfTask(store: Store, taskId: string): { failed_checks: FailedRemoteCheck[]; fixes: FailedRemoteCheck[] } {
  const { startedToFix, mayHaveCaused } = failedChecksOfTask(store, store.getTask(taskId)!);
  return { failed_checks: mayHaveCaused.map(shownCheck(store)), fixes: startedToFix.map(shownCheck(store)) };
}

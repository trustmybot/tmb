// The failed remote checks the pages show. The engine's read works out how each ended, the tasks it may
// come from and the tasks that fix it (failed-check-work.ts); this only shapes its answer and links nothing itself.
import { type FailedCheckEnding, failedChecksOfTask, type FailedCheckWork, pageFailedCheckWork, type Store } from "../../engine/index.ts";

export type LinkedTask = { id: string; title: string; state: string };

export type FailedRemoteCheck = {
  id: string;
  name: string;
  /** Its page on the remote; null when the remote gives none. */
  url: string | null;
  pull_request_id: string;
  pull_request_url: string;
  /** The commit it ran on. */
  head_commit: string;
  /** The remote's word for its result, such as `failure` or `timed_out`. */
  conclusion: string;
  /** When it ended; null when the remote names no time. */
  ended_at: string | null;
  recorded_at: string;
  /** How it ended; null while that is not known. */
  ending: FailedCheckEnding | null;
  /** Our own review had passed the failing commit before the check failed, as the engine reads it. */
  escaped_review: boolean;
  /** When that review passed the commit; null when none had. */
  passed_review_at: string | null;
  /** Candidates, never the cause. */
  may_come_from: LinkedTask[];
  fixed_by: LinkedTask[];
};

/** How many failed checks `pullRequestIds` have, or every pull request when left out. */
export const failedRemoteCheckCount = (store: Store, pullRequestIds?: string[]): number => pageFailedCheckWork(store, { pullRequestIds, limit: 0, offset: 0 }).total;

const linked = ({ task }: { task: LinkedTask }): LinkedTask => ({ id: task.id, title: task.title, state: task.state });

const shownCheck = ({ check, pullRequestUrl, ending, passedReviews, mayComeFrom, fixedBy }: FailedCheckWork): FailedRemoteCheck => ({
  id: check.id,
  name: check.name,
  url: check.url,
  pull_request_id: check.pullRequestId,
  pull_request_url: pullRequestUrl,
  head_commit: check.headCommit,
  conclusion: check.conclusion,
  ended_at: check.endedAt,
  recorded_at: check.createdAt,
  ending,
  escaped_review: passedReviews.length > 0,
  passed_review_at: passedReviews[0]?.at ?? null,
  may_come_from: mayComeFrom.map(linked),
  fixed_by: fixedBy.map(linked),
});

/** The failed checks of `pullRequestIds`, or of every pull request when left out, the newest failure first. */
export const failedRemoteChecks = (store: Store, { pullRequestIds, limit = Number.MAX_SAFE_INTEGER }: { pullRequestIds?: string[]; limit?: number } = {}): FailedRemoteCheck[] =>
  pageFailedCheckWork(store, { pullRequestIds, limit, offset: 0 }).checks.map(shownCheck);

/** The failed checks one task may have caused, and those it fixes, the newest failure first. */
export function failedRemoteChecksOfTask(store: Store, taskId: string): { failed_checks: FailedRemoteCheck[]; fixes: FailedRemoteCheck[] } {
  const { startedToFix, mayHaveCaused } = failedChecksOfTask(store, store.getTask(taskId)!);
  return { failed_checks: mayHaveCaused.map(shownCheck), fixes: startedToFix.map(shownCheck) };
}

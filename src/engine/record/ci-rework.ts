// Rework for a failed check (trustmybot/tmb#864): the tasks a failed check's id is the cause of, and
// whether the local review had passed the failing commit. Worked out from the record on each read.
import type { FailedCheck } from "./failed-checks.ts";
import type { Review } from "./reviews.ts";
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";

/** The verdict of a review that passed. */
const PASS = "pass";

/** When a failed check ended, in milliseconds; when the record took it in, if the remote named no time. */
export const endOf = (check: FailedCheck): number => Date.parse(check.endedAt ?? check.createdAt);

/** The tasks started or reopened to fix each failed check, by the check's id, each task once, the first started first. */
export function fixTasks(store: Store): Map<string, Task[]> {
  const fixes = new Map<string, Task[]>();
  for (const { taskId, causeRef } of store.tasks.movesFor("failed_check")) {
    const tasks = fixes.get(causeRef) ?? [];
    if (!tasks.some((task) => task.id === taskId)) tasks.push(store.getTask(taskId)!);
    fixes.set(causeRef, tasks);
  }
  return fixes;
}

/** A pull request a failed check is of, and its commit the failure is judged by; null when the record names none. */
export type JudgedPullRequest = { id: string; commit: string | null };

/**
 * The pull requests a failed check is of: the one it ran on, at the failing commit, or those tied to a failure on a base branch or a
 * merge queue, the last merged first, each at its head commit when the record took the failure in: a later push, such as the fix, does not count.
 */
export function pullRequestsOf(store: Store, check: FailedCheck): JudgedPullRequest[] {
  if (check.pullRequestId !== null) return [{ id: check.pullRequestId, commit: check.headCommit }];
  const recorded = Date.parse(check.createdAt);
  return store.failedChecks.pullRequestsTiedTo(check.id).map((id) => {
    const heads = store.history(id).filter(({ data }) => typeof data.head_commit === "string");
    const head = heads.findLast(({ at }) => Date.parse(at) <= recorded) ?? heads[0];
    return { id, commit: (head?.data.head_commit as string | undefined) ?? null };
  });
}

/** The reviews that had passed the commits of a failed check's pull requests (passBefore), each with the pull request it is of. */
export const passesBefore = (store: Store, check: FailedCheck): { pullRequestId: string; review: Review }[] =>
  pullRequestsOf(store, check).flatMap(({ id, commit }) => {
    const review = commit === null ? null : passBefore(store, check, id, commit);
    return review === null ? [] : [{ pullRequestId: id, review }];
  });

/**
 * The review that had passed a commit of a failed check's pull request: the latest verdict on that commit, of the branch the
 * pull request is of, before the check ended. Null when that verdict is a fail, or there is none; a pass
 * that a fail followed, a later one, and one of the same commit on another branch do not count.
 */
function passBefore(store: Store, check: FailedCheck, pullRequestId: string, commit: string): Review | null {
  const pullRequest = store.mirror.rowOf("pull_request", pullRequestId)!;
  const ofBranch = (review: Review): boolean =>
    (review.taskId !== null && review.taskId === pullRequest.task_id) || (review.featureId !== null && review.featureId === pullRequest.feature_id);
  const latest = store
    .listCommitReviews(commit)
    .filter((review) => ofBranch(review) && Date.parse(review.createdAt) <= endOf(check))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .at(-1);
  return latest?.verdict === PASS ? latest : null;
}

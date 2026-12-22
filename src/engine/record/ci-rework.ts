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

/**
 * The review that had passed a failed check's commit: the latest verdict on that commit, of the branch its
 * pull request is of, before the check ended. Null when that verdict is a fail, or there is none; a pass
 * that a fail followed, a later one, and one of the same commit on another branch do not count.
 */
export function passBefore(store: Store, check: FailedCheck): Review | null {
  const pullRequest = store.mirror.rowOf("pull_request", check.pullRequestId)!;
  const ofBranch = (review: Review): boolean =>
    (review.taskId !== null && review.taskId === pullRequest.task_id) || (review.featureId !== null && review.featureId === pullRequest.feature_id);
  const latest = store
    .listCommitReviews(check.headCommit)
    .filter((review) => ofBranch(review) && Date.parse(review.createdAt) <= endOf(check))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .at(-1);
  return latest?.verdict === PASS ? latest : null;
}

/** The failed checks a task was started to fix although the review had passed their commit: what the local review let through. */
export function escapedReviewChecks(store: Store): string[] {
  return [...fixTasks(store).keys()].filter((id) => {
    const check = store.getFailedCheck(id);
    return check !== null && passBefore(store, check) !== null;
  });
}

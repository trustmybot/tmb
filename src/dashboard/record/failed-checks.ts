// The failed remote checks the pages show. The engine's read works out how each ended, the tasks it may
// come from and the tasks that fix it (failed-check-work.ts); this only shapes its answer and links nothing itself.
import { type FailedCheckPlace, failedChecksOfTask, type FailedCheckWorkWithoutRepeats, pageFailedCheckWork, type Store } from "../../engine/index.ts";
import type { FailedRemoteCheck, LinkedTask, ShownEnding, TaskDetail } from "../answers/index.ts";

export const shownEnding = ({ ending, ran_on }: Pick<FailedRemoteCheck, "ending" | "ran_on">): ShownEnding => (ran_on === "base_branch" && ending === "closed" ? "gone" : ending);

/** Which failed checks a page shows, all when empty: those of one repo, or those of some pull requests and of some places. */
type Shown = { repoId?: string; pullRequestIds?: string[]; ranOn?: FailedCheckPlace[] };

/** How many failed checks the repo has, or the record when none is named. */
export const failedRemoteCheckCount = (store: Store, repoId?: string): number => pageFailedCheckWork(store, { repoId, limit: 0, offset: 0 }).total;

const linked = ({ task }: { task: LinkedTask }): LinkedTask => ({ id: task.id, title: task.title, state: task.state });

const shownCheck = (remote: string | null, { check, pullRequestUrl, pullRequests, ending, passedReviews, mayComeFrom, fixedBy }: FailedCheckWorkWithoutRepeats): FailedRemoteCheck => ({
  id: check.id,
  name: check.name,
  url: check.url,
  ran_on: check.ranOn,
  branch: check.branch,
  pull_request_id: check.pullRequestId,
  pull_request_url: pullRequestUrl,
  pull_requests: pullRequests.map(({ id, url, headCommit }) => ({ id, url, head_commit: headCommit })),
  head_commit: check.headCommit,
  commit_url: remote === null ? null : `https://${remote}/commit/${check.headCommit}`,
  conclusion: check.conclusion,
  ended_at: check.endedAt,
  recorded_at: check.createdAt,
  ending,
  escaped_review: passedReviews.length > 0,
  passed_reviews: passedReviews.map(({ pullRequestId, at }) => ({ pull_request_id: pullRequestId, at })),
  may_come_from: mayComeFrom.map(linked),
  fixed_by: fixedBy.map(linked),
});

function shownChecks(store: Store, works: readonly FailedCheckWorkWithoutRepeats[]): FailedRemoteCheck[] {
  const remotes = store.failedChecks.remotesOf(works.map(({ check }) => check.id));
  return works.map((work) => shownCheck(remotes.get(work.check.id) ?? null, work));
}

/** The failed checks shown, the newest failure first. */
export const failedRemoteChecks = (store: Store, { limit = Number.MAX_SAFE_INTEGER, ...shown }: Shown & { limit?: number } = {}): FailedRemoteCheck[] =>
  shownChecks(store, pageFailedCheckWork(store, { ...shown, limit, offset: 0, repeats: false }).checks);

/** The failed checks one task may have caused, and those it fixes, the newest failure first. */
export function failedRemoteChecksOfTask(store: Store, taskId: string): Pick<TaskDetail, "failed_checks" | "fixes"> {
  const { startedToFix, mayHaveCaused } = failedChecksOfTask(store, store.getTask(taskId)!, { repeats: false });
  return { failed_checks: shownChecks(store, mayHaveCaused), fixes: shownChecks(store, startedToFix) };
}

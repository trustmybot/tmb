// Serves old records only. Before every task went on a feature branch, a task could keep a branch
// of its own (review_mode `truest`), with its own reviews, waivers and pull request. Here is what
// finishes one that is left and keeps the commits its reviews covered.
import type { Actor, Review, Store, Task, WaiverEntry } from "../../record/index.ts";
import { gitFailure, runGit } from "../../platform/index.ts";
import { repoOfRow } from "../../workspace/index.ts";
import { IN_PROGRESS, IN_REVIEW, TRUEST } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { noBaseBranch } from "./feature-branches.ts";
import { coverageAt } from "./review-coverage.ts";
import { shortTaskId } from "./task-brief.ts";

const BRANCH_PREFIX = "task/";

/** Whether the task still has a branch and a review of its own. */
export function ownsBranch(task: Pick<Task, "reviewMode" | "featureId">): boolean {
  return task.reviewMode === TRUEST && task.featureId === null;
}

/**
 * Puts such a task on a new feature branch that holds it alone, cut at its base commit, so its
 * close folds it like any other's; returns the task as it then is.
 */
export function moveOntoFeatureBranch(store: Store, actor: Actor, projectDir: string, task: Task): Task {
  const repo = repoOfRow(store, projectDir, task);
  if (repo.baseBranch === null) throw new HandlerError("refused", noBaseBranch(repo.name));
  const name = `${BRANCH_PREFIX}${shortTaskId(task.id)}`;
  const ref = `refs/heads/${name}`;
  const taken = `rename or delete the branch ${name}, then close task ${task.id} again: tmb puts it on a new feature branch of that name`;
  if (store.findFeature(name) !== null) throw new HandlerError("refused", taken);
  // The empty old value makes git refuse when the branch exists.
  const created = runGit(repo.dir, ["update-ref", "-m", `tmb: feature branch of task ${task.id}`, ref, task.baseCommit!, ""]);
  if (!created.ok) throw new HandlerError("refused", `${taken} (${gitFailure(created)})`);
  try {
    store.transaction(() => {
      const featureId = store.createFeature(actor, { name, baseBranch: repo.baseBranch!, baseCommit: task.baseCommit!, repo: repo.name, area: null });
      store.updateTask(actor, task.id, { featureId });
    });
  } catch (error) {
    runGit(repo.dir, ["update-ref", "-d", ref, task.baseCommit!]);
    throw error;
  }
  return store.getTask(task.id)!;
}

/** coverageAt for one task's records: a fail on a commit undoes a pass or a waiver a rebase carried to it. */
function taskCoverageAt(reviews: readonly Review[], waivers: readonly WaiverEntry[], commit: string): "review" | "waiver" | null {
  const at = (rows: { carriedFrom: string | null; commitSha: string | null }) => rows.commitSha === commit && rows.carriedFrom === null;
  const own = reviews.some(at) || waivers.some(at);
  const here = <Row extends { carriedFrom: string | null }>(row: Row) => (row.carriedFrom === null) === own;
  return coverageAt(reviews.filter(here), waivers.filter(here).map((waiver) => ({ commit: waiver.commitSha })), commit);
}

/** The id of the pass or the waiver that covers the task's commit, the newest when several do; null when none does or the task is reopened. */
export function taskCoveringRecord(store: Store, task: Task): string | null {
  const commit = task.commitSha;
  if (commit === null || task.state === IN_PROGRESS) return null;
  const waivers = store.listWaivers().filter((waiver) => waiver.taskId === task.id && waiver.commitSha === commit);
  const reviews = store.listTaskReviews(task.id);
  const covered = taskCoverageAt(reviews, waivers, commit);
  if (covered === null) return null;
  return covered === "waiver" ? waivers.at(-1)!.id : reviews.filter((review) => review.commitSha === commit).at(-1)!.id;
}

/** Every commit of such a task that a waiver or a pass covers: the push gate still lets these onto the base branch. */
export function oldTaskCoveredCommits(store: Store): string[] {
  const commits = new Set<string>();
  const waivers = store.listWaivers();
  for (const task of store.listTasks()) {
    if (task.reviewMode !== TRUEST) continue;
    const reviews = store.listTaskReviews(task.id);
    const own = waivers.filter((waiver) => waiver.taskId === task.id);
    for (const { commitSha } of [...reviews, ...own]) if (commitSha !== null && taskCoverageAt(reviews, own, commitSha) !== null) commits.add(commitSha);
  }
  return [...commits];
}

/** One line for each such task in review with no pull request, which nothing but a reopen moves on. */
export function oldTasksInReview(store: Store): string[] {
  return store
    .listTasks(IN_REVIEW)
    .filter((task) => ownsBranch(task) && task.prUrl === null)
    .map(
      (task) =>
        `task ${task.id} ${JSON.stringify(task.title)} (issue ${task.issueId}): in review from before every task went on a feature branch; reopen it with task_start \`reopen\`, and its task_close puts it on a feature branch of its own.`,
    );
}

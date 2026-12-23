// Serves old records only. Before every task went on a feature branch, a task could keep a branch
// of its own (review_mode `truest`), with its own reviews, waivers and pull request. Here is what
// finishes one that is left; review-coverage.ts keeps the commits its reviews covered.
import type { Actor, Store, Task } from "../../record/index.ts";
import { gitFailure, runGit } from "../../platform/index.ts";
import { repoOfRow } from "../../workspace/index.ts";
import { IN_REVIEW, TRUEST } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { noBaseBranch } from "./feature-branches.ts";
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

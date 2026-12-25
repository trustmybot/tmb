// The tasks and reviews the dashboard's tests of runs and tokens write.
import type { Actor, Store } from "../../../src/engine/record/index.ts";

/** A code task in progress on the issue, on the feature branch when one is given. */
export function appendProgressTask(store: Store, planner: Actor, issueId: string, featureId?: string): string {
  return store.appendTask(planner, { issueId, title: "A task", state: "in_progress", kind: "code", ...(featureId === undefined ? {} : { featureId }) });
}

/** Folds the task into its feature branch at `commitSha`, which becomes the branch's tip. */
export function foldTask(store: Store, planner: Actor, taskId: string, commitSha: string): string {
  store.updateTask(planner, taskId, { state: "done", move: { cause: "folded", causeRef: null }, commitSha });
  return taskId;
}

/** A passing review of the task or feature branch at `commitSha`, from `runId`. */
export function appendPassReview(store: Store, reviewer: Actor, commitSha: string, target: { taskId?: string; featureId?: string }, runId: string | null): string {
  return store.appendReview(reviewer, { ...target, commitSha, verdict: "pass", findings: [], runId });
}

// How many tasks each build of a local model passed the first time, on each server. Worked out from the record on each read and never
// stored; TRAJECTORY.md states the rule.
import { isId } from "../platform/index.ts";
import { tasksOfBranchReviews } from "./failed-check-work.ts";
import type { FirstWorkerRun } from "./local-runs.ts";
import type { Review } from "./reviews.ts";
import type { Store } from "./store.ts";
import { ABANDONED, DONE, IN_PROGRESS, type TASK_STATES } from "./values.ts";

/** The tasks one build did on one server; null is unknown, and a null `buildId` stands for every run of the model whose build is not known. */
export type LocalResult = Omit<FirstWorkerRun, "taskId" | "taskState"> & {
  tasks: number;
  /** Of `tasks`, those closed at the first attempt with no failed review. */
  passedFirst: number;
};

const STATES_WITH_RESULT: readonly (typeof TASK_STATES)[number][] = [DONE, "failed", ABANDONED];
const CHECK_PASSED = "passed";
const VERDICT_PASS = "pass";
const VERDICT_FAIL = "fail";

function wasReopened(store: Store, taskId: string): boolean {
  const states = store.history(taskId).flatMap(({ data }) => (typeof data.state === "string" ? [data.state] : []));
  const started = states.indexOf(IN_PROGRESS);
  const left = states.findIndex((state, index) => index > started && state !== IN_PROGRESS);
  return left !== -1 && states.includes(IN_PROGRESS, left);
}

function tasksNamedInBlockingFindings(store: Store, review: Review): Set<string> {
  const texts = (review.findings as ({ text?: unknown; blocking?: unknown } | null)[]).flatMap((finding) => (finding?.blocking === true && typeof finding.text === "string" ? [finding.text] : []));
  const words = texts.flatMap((text) => text.toUpperCase().split(/[^0-9A-Z]+/));
  return new Set(words.filter((word) => isId(word) && store.getTask(word) !== null));
}

/** The tasks a failed review of their feature branch counts against. A review a rebase carried is not a review of its own. */
function tasksFailedInBranchReviews(store: Store): Set<string> {
  const failed = new Set<string>();
  const passed = new Set<string>();
  for (const { review, tasks } of tasksOfBranchReviews(store)) {
    const ids = tasks.map(({ id }) => id);
    if (review.verdict === VERDICT_PASS) for (const id of ids) passed.add(id);
    if (review.verdict !== VERDICT_FAIL || review.carriedFrom !== null) continue;
    const named = tasksNamedInBlockingFindings(store, review);
    for (const id of ids) if (named.size === 0 ? !passed.has(id) : named.has(id)) failed.add(id);
  }
  return failed;
}

/** One row per build and server whose local runs were the first worker run of a task that has its result, ordered by model ID. */
export function localResults(store: Store): LocalResult[] {
  const firstRuns = store.localRuns.firstWorkerRuns(STATES_WITH_RESULT);
  if (firstRuns.length === 0) return [];
  const failedInBranchReview = tasksFailedInBranchReviews(store);
  const passedFirst = ({ taskId, taskState }: FirstWorkerRun): boolean =>
    taskState === DONE &&
    store.listCheckRuns(taskId)[0]?.result === CHECK_PASSED &&
    !wasReopened(store, taskId) &&
    !failedInBranchReview.has(taskId) &&
    !store.listTaskReviews(taskId).some(({ verdict }) => verdict === VERDICT_FAIL);
  const groups = Map.groupBy(firstRuns, ({ modelId, buildId, server }) => JSON.stringify([modelId, buildId, server]));
  return [...groups.values()].map((runs) => {
    const { taskId: _task, taskState: _state, ...build } = runs[0]!;
    return { ...build, tasks: runs.length, passedFirst: runs.filter(passedFirst).length };
  });
}

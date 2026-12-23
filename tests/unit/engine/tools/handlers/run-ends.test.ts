// Runs end with their task, and a verdict attaches to the run that reviewed it (trustmybot/tmb#459): a task's
// close ends its open runs finished and its drop ends them stopped, and feature_review and task_review pick the
// open reviewer run naming the reviewed feature branch or task before one naming nothing.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { decide, writeSetting } from "../../../../../src/engine/index.ts";
import { featureStart, reviewRecord, taskClose, taskDrop, taskReview } from "../../../../../src/engine/tools/handlers/index.ts";
import { openRunsOf } from "../../../../../src/engine/team/index.ts";
import type { Actor, ModelUsage } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { asyncRefusal, commitFile, context, HUMAN, project, refusal, REVIEWER, startTask, store, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

const HOST = "host-a";

/** A feature branch with one closed task on it; returns its id and tip. */
async function featureWithWork(name: string): Promise<{ featureId: string; tip: string }> {
  featureStart(store, HUMAN, { name }, context());
  const started = startTask([`${name.replace(/\W/g, "-")}.txt`], { feature: name });
  commitFile(started.worktree, `${name.replace(/\W/g, "-")}.txt`);
  await taskClose(store, WORKER, { id: started.id }, context());
  return { featureId: store.findFeature(name)!.id, tip: git(project, "rev-parse", name) };
}

const COST: ModelUsage[] = [{ model: "model-a", inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40 }];

function workerStop(cost?: ModelUsage[], task?: string) {
  return decide({ type: "after-agent-stop", projectDir: project, host: HOST, role: "worker", action: "worker", ...(cost ? { cost } : {}), ...(task ? { task } : {}) });
}

/** Starts a worker on the task through the gate, as the host's start does; returns its run's id. */
function startedWorkerRun(taskId: string): string {
  const answer = decide({ type: "before-agent-start", projectDir: project, host: HOST, role: "worker", action: `task_id=${taskId}` });
  expect(answer.decision).toBe("allow");
  return store.openRuns("worker", taskId).at(-1)!.id;
}

describe("a task's runs end with the task", () => {
  test("closing a task ends each of its open runs as finished", async () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    const started = startTask(["a.txt"], { feature: "feat/goal" });
    const worker = store.appendRun(WORKER, { taskId: started.id, role: "worker" });
    const reviewer = store.appendRun(REVIEWER, { taskId: started.id, role: "reviewer" });
    const other = startTask(["b.txt"], { feature: "feat/goal" });
    const otherRun = store.appendRun(WORKER, { taskId: other.id, role: "worker" });
    commitFile(started.worktree, "a.txt");

    await taskClose(store, WORKER, { id: started.id }, context());

    for (const id of [worker, reviewer]) expect(store.getRun(id)).toMatchObject({ outcome: "finished", endedAt: expect.any(String) });
    expect(store.getRun(otherRun)).toMatchObject({ outcome: null, endedAt: null });
  });

  test("a refused close leaves the task's runs open", async () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    writeSetting(store, HUMAN, "checks", ["false"]);
    const started = startTask(["a.txt"], { feature: "feat/goal" });
    const worker = store.appendRun(WORKER, { taskId: started.id, role: "worker" });
    commitFile(started.worktree, "a.txt");
    await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()));
    expect(store.getRun(worker)).toMatchObject({ outcome: null, endedAt: null });
  });

  test("dropping a task ends each of its open runs as stopped", () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    const started = startTask(["a.txt"], { feature: "feat/goal" });
    const worker = store.appendRun(WORKER, { taskId: started.id, role: "worker" });
    taskDrop(store, HUMAN, { id: started.id, reason: "not needed" }, context());
    expect(store.getRun(worker)).toMatchObject({ outcome: "stopped", endedAt: expect.any(String) });
  });

  test("a truest close into review ends the task's worker run as finished", async () => {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const started = startTask(["a.txt"]);
    const worker = store.appendRun(WORKER, { taskId: started.id, role: "worker" });
    commitFile(started.worktree, "a.txt");
    await taskClose(store, WORKER, { id: started.id }, context());
    expect(store.getRun(worker)).toMatchObject({ outcome: "finished" });
  });

  test("the worker's stop after its task closed writes its cost onto the run the close ended", async () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    const started = startTask(["a.txt"], { feature: "feat/goal" });
    const worker = startedWorkerRun(started.id);
    commitFile(started.worktree, "a.txt");
    await taskClose(store, WORKER, { id: started.id }, context());

    const answer = workerStop(COST);
    expect(answer).toEqual({ decision: "allow", reason: `worker run ${worker} had ended with its task, so the stop's cost was written to it` });
    expect(store.getRun(worker)).toMatchObject({ outcome: "finished", endedAt: expect.any(String), cost: COST });
  });

  test("a stop with no cost after its task closed changes nothing", async () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    const started = startTask(["a.txt"], { feature: "feat/goal" });
    const worker = startedWorkerRun(started.id);
    commitFile(started.worktree, "a.txt");
    await taskClose(store, WORKER, { id: started.id }, context());
    const before = store.getRun(worker);

    expect(workerStop()).toEqual({ decision: "allow", reason: "no open worker run to end" });
    expect(store.getRun(worker)).toEqual(before);
  });

  test("a stop's cost goes onto no run when two workers' runs ended with their tasks and the stop cannot tell them apart", async () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    const first = startTask(["a.txt"], { feature: "feat/goal" });
    const second = startTask(["b.txt"], { feature: "feat/goal" });
    const firstRun = startedWorkerRun(first.id);
    const secondRun = startedWorkerRun(second.id);
    commitFile(first.worktree, "a.txt");
    await taskClose(store, WORKER, { id: first.id }, context());
    commitFile(second.worktree, "b.txt");
    await taskClose(store, WORKER, { id: second.id }, context());

    const answer = workerStop(COST);
    expect(answer.decision).toBe("allow");
    expect(answer.reason).toContain("so the stop's cost was written to none of them");
    for (const id of [firstRun, secondRun]) expect(store.getRun(id)).toMatchObject({ outcome: "finished", cost: null });
  });

  test("a stop naming its task writes its cost onto that task's run, not the other's", async () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    const first = startTask(["a.txt"], { feature: "feat/goal" });
    const second = startTask(["b.txt"], { feature: "feat/goal" });
    const firstRun = startedWorkerRun(first.id);
    const secondRun = startedWorkerRun(second.id);
    commitFile(first.worktree, "a.txt");
    await taskClose(store, WORKER, { id: first.id }, context());
    commitFile(second.worktree, "b.txt");
    await taskClose(store, WORKER, { id: second.id }, context());

    workerStop(COST, first.id);
    expect(store.getRun(firstRun)).toMatchObject({ cost: COST });
    expect(store.getRun(secondRun)).toMatchObject({ cost: null });
  });

  test("an older run whose stop never came does not take a later worker's cost", async () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    const first = startTask(["a.txt"], { feature: "feat/goal" });
    const older = startedWorkerRun(first.id);
    commitFile(first.worktree, "a.txt");
    await taskClose(store, WORKER, { id: first.id }, context());
    const second = startTask(["b.txt"], { feature: "feat/goal" });
    const newer = startedWorkerRun(second.id);
    commitFile(second.worktree, "b.txt");
    await taskClose(store, WORKER, { id: second.id }, context());

    workerStop(COST);
    expect(store.getRun(newer)).toMatchObject({ cost: COST });
    expect(store.getRun(older)).toMatchObject({ cost: null });
  });

  test("a stop's cost does not land on a run of another host", async () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    const started = startTask(["a.txt"], { feature: "feat/goal" });
    const worker = startedWorkerRun(started.id);
    commitFile(started.worktree, "a.txt");
    await taskClose(store, WORKER, { id: started.id }, context());

    const answer = decide({ type: "after-agent-stop", projectDir: project, host: "host-b", role: "worker", action: "worker", cost: COST });
    expect(answer.reason).toBe("no open worker run to end");
    expect(store.getRun(worker)).toMatchObject({ cost: null });
  });

  test("a stop naming no task does not end a parallel worker's run once the other's task closed", async () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    const first = startTask(["a.txt"], { feature: "feat/goal" });
    const second = startTask(["b.txt"], { feature: "feat/goal" });
    store.appendRun(WORKER, { taskId: first.id, role: "worker" });
    const parallel = store.appendRun(WORKER, { taskId: second.id, role: "worker" });
    commitFile(first.worktree, "a.txt");
    await taskClose(store, WORKER, { id: first.id }, context());

    const answer = workerStop();
    expect(answer.decision).toBe("allow");
    expect(answer.reason).toContain("so none was ended");
    expect(store.getRun(parallel)).toMatchObject({ outcome: null, endedAt: null });
  });

  test("a stop still ends the one open run when no run of the host ended with its task while it was open", () => {
    featureStart(store, HUMAN, { name: "feat/goal" }, context());
    const started = startTask(["a.txt"], { feature: "feat/goal" });
    const worker = store.appendRun(WORKER, { taskId: started.id, role: "worker" });
    expect(workerStop().reason).toBe(`worker run ${worker} ended, stopped`);
  });
});

describe("a verdict attaches to the run that reviewed it", () => {
  test("two open reviewer runs on different feature branches each take their own verdict", async () => {
    const one = await featureWithWork("feat/one");
    const two = await featureWithWork("feat/two");
    // The run on feat/two is the older, so the oldest-run rule would hand it feat/one's verdict.
    const runTwo = store.appendRun(REVIEWER, { role: "reviewer", featureId: two.featureId });
    const runOne = store.appendRun(REVIEWER, { role: "reviewer", featureId: one.featureId });

    await reviewRecord(store, REVIEWER, { feature: "feat/one", commit: one.tip, verdict: "pass" }, context());
    await reviewRecord(store, REVIEWER, { feature: "feat/two", commit: two.tip, verdict: "fail", blocking: ["x.txt:1 wrong"] }, context());

    expect(store.listRunReviews(runOne).map((review) => review.featureId)).toEqual([one.featureId]);
    expect(store.listRunReviews(runTwo).map((review) => review.featureId)).toEqual([two.featureId]);
  });

  test("a stale run naming nothing does not take a verdict while a run naming the feature branch is open", async () => {
    const goal = await featureWithWork("feat/goal");
    const stale = store.appendRun(REVIEWER, { role: "reviewer" });
    const named = store.appendRun(REVIEWER, { role: "reviewer", featureId: goal.featureId });

    await reviewRecord(store, REVIEWER, { feature: "feat/goal", commit: goal.tip, verdict: "pass" }, context());

    expect(store.listRunReviews(named)).toHaveLength(1);
    expect(store.listRunReviews(stale)).toEqual([]);
    expect(store.getRun(stale)).toMatchObject({ featureId: null, endedAt: null });
  });

  test("with no run naming the branch, the oldest run naming nothing takes the verdict and then names the branch", async () => {
    const goal = await featureWithWork("feat/goal");
    const other = await featureWithWork("feat/other");
    const otherRun = store.appendRun(REVIEWER, { role: "reviewer", featureId: other.featureId });
    const unnamed = store.appendRun(REVIEWER, { role: "reviewer" });

    await reviewRecord(store, REVIEWER, { feature: "feat/goal", commit: goal.tip, verdict: "pass" }, context());

    expect(store.listRunReviews(unnamed)).toHaveLength(1);
    expect(store.getRun(unnamed)!.featureId).toBe(goal.featureId);
    expect(store.listRunReviews(otherRun)).toEqual([]);
  });

  test("a verdict is refused when the host's only open run names another feature branch", async () => {
    const goal = await featureWithWork("feat/goal");
    const other = await featureWithWork("feat/other");
    store.appendRun(REVIEWER, { role: "reviewer", featureId: other.featureId });
    const error = await asyncRefusal(() => reviewRecord(store, REVIEWER, { feature: "feat/goal", commit: goal.tip, verdict: "pass" }, context()));
    expect(error.message).toContain("feature=feat/goal");
    expect(store.listFeatureReviews(goal.featureId)).toEqual([]);
  });

  test("a reviewer host's verdict ends the run it was written by, not the host's older run", async () => {
    const reviewerHost = "host-r";
    writeSetting(store, HUMAN, "host_roles", { [HOST]: "planner", [reviewerHost]: "reviewer" });
    const goal = await featureWithWork("feat/goal");
    const other = await featureWithWork("feat/other");
    const asHost: Actor = { kind: "agent", role: "reviewer", host: reviewerHost };
    const older = store.appendRun(asHost, { role: "reviewer", featureId: other.featureId });
    const named = store.appendRun(asHost, { role: "reviewer", featureId: goal.featureId });

    await reviewRecord(store, asHost, { feature: "feat/goal", commit: goal.tip, verdict: "pass" }, context());

    expect(store.getRun(named)).toMatchObject({ outcome: "finished", endedAt: expect.any(String) });
    expect(openRunsOf(store, reviewerHost).map((run) => run.id)).toEqual([older]);
  });

  test("a reviewer started with the truest close's review_task= line opens the run that takes the task's verdict", async () => {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const started = startTask(["a.txt"]);
    const sha = commitFile(started.worktree, "a.txt");
    const closed = await taskClose(store, WORKER, { id: started.id }, context());
    const line = /review_task=\S+/.exec(closed.next ?? "")![0];

    expect(decide({ type: "before-agent-start", projectDir: project, host: HOST, role: "reviewer", action: `Review it.\n${line}` }).decision).toBe("allow");
    const [run] = store.openRuns("reviewer");
    expect(run).toMatchObject({ taskId: started.id });
    await taskReview(store, REVIEWER, { id: started.id, commit: sha, verdict: "pass" }, context());
    expect(store.listRunReviews(run!.id)).toHaveLength(1);
  });

  test("a truest task review with only another task's reviewer run open is refused, naming the review_task= line", async () => {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const started = startTask(["a.txt"]);
    const sha = commitFile(started.worktree, "a.txt");
    await taskClose(store, WORKER, { id: started.id }, context());
    const other = startTask(["b.txt"]);
    store.appendRun(REVIEWER, { role: "reviewer", taskId: other.id });

    const error = await asyncRefusal(() => taskReview(store, REVIEWER, { id: started.id, commit: sha, verdict: "pass" }, context()));
    expect(error.message).toContain(`review_task=${started.id}`);
    expect(error.message).not.toContain("task_id=");
  });

  test("a truest task review takes the run naming the task over an older run naming nothing", async () => {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    const started = startTask(["a.txt"]);
    const sha = commitFile(started.worktree, "a.txt");
    await taskClose(store, WORKER, { id: started.id }, context());
    const stale = store.appendRun(REVIEWER, { role: "reviewer" });
    const named = store.appendRun(REVIEWER, { role: "reviewer", taskId: started.id });

    await taskReview(store, REVIEWER, { id: started.id, commit: sha, verdict: "pass" }, context());

    expect(store.listRunReviews(named)).toHaveLength(1);
    expect(store.listRunReviews(stale)).toEqual([]);
  });
});

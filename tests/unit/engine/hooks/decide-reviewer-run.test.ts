// A reviewer's start: the run it opens names the feature branch or the task its start prompt names (trustmybot/tmb#459).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Decision, decide } from "../../../../src/engine/index.ts";
import type { Run, Store } from "../../../../src/engine/record/index.ts";
import { project, useDecideProject, event, createRecord } from "./decide-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;

function withStore<T>(use: (store: Store) => T): T {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

function reviewerStart(prompt: string): Decision {
  return decide(event({ type: "before-agent-start", role: "reviewer", action: prompt }));
}

function openReviewerRuns(): Run[] {
  return withStore((store) => store.openRuns("reviewer"));
}

/** A feature branch and an open task in the record; the reviewer's start reads only the record. */
function seed(): { featureId: string; taskId: string } {
  createRecord();
  return withStore((store) => {
    const featureId = store.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) });
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    const taskId = store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_review" });
    return { featureId, taskId };
  });
}

describe("the reviewer's run names its target from the start prompt", () => {
  test("a feature= line names the run's feature branch, by its id", () => {
    const { featureId } = seed();
    const answer = reviewerStart("Review the branch.\nfeature=feat/goal");
    expect(answer.decision).toBe("allow");
    const [run] = openReviewerRuns();
    expect(run).toMatchObject({ role: "reviewer", featureId, taskId: null, endedAt: null });
    expect(answer.reason).toContain(`reviewer run ${run!.id} started on feature branch ${featureId}`);
  });

  test("a feature= line ending a sentence still names the branch", () => {
    const { featureId } = seed();
    reviewerStart("Review feature=feat/goal.");
    expect(openReviewerRuns()[0]).toMatchObject({ featureId, taskId: null });
  });

  test("a task_id= line names the run's task", () => {
    const { taskId } = seed();
    const answer = reviewerStart(`Review the task.\ntask_id=${taskId.toLowerCase()}`);
    expect(answer.decision).toBe("allow");
    expect(openReviewerRuns()[0]).toMatchObject({ role: "reviewer", taskId, featureId: null });
    expect(answer.reason).toContain(`on task ${taskId}`);
  });

  test("a truest close's review_task= line names the run's task", () => {
    const { taskId } = seed();
    const answer = reviewerStart(`Review the task.\nreview_task=${taskId}`);
    expect(answer.decision).toBe("allow");
    expect(openReviewerRuns()[0]).toMatchObject({ role: "reviewer", taskId, featureId: null });
    expect(answer.reason).toContain(`on task ${taskId}`);
  });

  test("a review_task= line ending a sentence still names the task", () => {
    const { taskId } = seed();
    reviewerStart(`Review review_task=${taskId.toLowerCase()}.`);
    expect(openReviewerRuns()[0]).toMatchObject({ taskId });
  });

  test("two distinct review_task= lines are a group review: the run names the first task, as one line does (trustmybot/tmb#442)", () => {
    const { taskId } = seed();
    const other = withStore((store) => store.appendTask(PLANNER, { issueId: store.getTask(taskId)!.issueId, title: "other", spec: "{}", state: "in_review" }));
    const answer = reviewerStart(`Review the group.\nreview_task=${taskId}\nreview_task=${other.toLowerCase()}`);
    expect(answer.decision).toBe("allow");
    expect(openReviewerRuns()[0]).toMatchObject({ role: "reviewer", taskId, featureId: null });
    expect(answer.reason).toContain(`on task ${taskId}`);
  });

  test("a group's first task is the first line's, whichever task is older", () => {
    const { taskId } = seed();
    const other = withStore((store) => store.appendTask(PLANNER, { issueId: store.getTask(taskId)!.issueId, title: "other", spec: "{}", state: "in_review" }));
    reviewerStart(`review_task=${other}\nreview_task=${taskId}`);
    expect(openReviewerRuns()[0]).toMatchObject({ taskId: other });
  });

  test("the same review_task= line twice names its one task, as one line does", () => {
    const { taskId } = seed();
    reviewerStart(`review_task=${taskId}\nreview_task=${taskId.toLowerCase()}`);
    expect(openReviewerRuns()[0]).toMatchObject({ taskId, featureId: null });
  });

  test("a prompt naming neither opens a run naming nothing, as before", () => {
    seed();
    const answer = reviewerStart("Review whatever changed.");
    expect(answer.decision).toBe("allow");
    expect(openReviewerRuns()[0]).toMatchObject({ role: "reviewer", featureId: null, taskId: null });
    expect(answer.reason).toMatch(/^reviewer run \S+ started$/);
  });

  test("an unknown feature name or task id opens a run naming nothing, and is not refused", () => {
    seed();
    expect(reviewerStart("feature=feat/nowhere").decision).toBe("allow");
    expect(reviewerStart(`task_id=${newId()}`).decision).toBe("allow");
    expect(reviewerStart(`review_task=${newId()}`).decision).toBe("allow");
    const runs = openReviewerRuns();
    expect(runs).toHaveLength(3);
    for (const run of runs) expect(run).toMatchObject({ featureId: null, taskId: null });
  });

  test("a failed start ends the run that named the same target, not another reviewer run of the host", () => {
    seed();
    reviewerStart("Review whatever changed.");
    reviewerStart("feature=feat/goal");
    const [unnamed, named] = openReviewerRuns();
    decide(event({ type: "agent-start-failed", role: "reviewer", action: "Review whatever changed." }));
    expect(openReviewerRuns().map((run) => run.id)).toEqual([named!.id]);
    withStore((store) => expect(store.getRun(unnamed!.id)).toMatchObject({ outcome: "stopped" }));
  });
});

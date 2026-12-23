// The planner's review pick (standard or deep): task_start keeps it in the task's spec, task_brief and
// feature_brief show it, and feature_brief lists the recorded check runs without their output.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OPERATIONS, taskBrief, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { FEATURE, HUMAN, PLANNER, context, issueId, refusal, spec, store, useTaskProject } from "./tasks-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

const featureBrief = async (): Promise<FeatureBrief> => (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as FeatureBrief;
const start = (fields: Record<string, unknown> = {}) => taskStart(store, PLANNER, spec(fields), context());
const pick = (review: string, review_reason = `why ${review}`) => ({ review, review_reason });

/** A closed task of the branch at `commit`, recorded directly. */
function closedTask(commit: string): string {
  return store.appendTask(HUMAN, { issueId, title: "closed", state: "done", featureId: store.findFeature(FEATURE)!.id, commitSha: commit });
}

function checkRun(taskId: string, commitSha: string, result: string | null): void {
  const commands = [{ command: "bun test", status: result, exitCode: 0, outputTail: "secret output" }];
  store.appendCheckRun(HUMAN, { taskId, commitSha, ...(result === null ? {} : { endedAt: "2026-01-01T00:00:00.000Z", result, commands }) });
}

describe("the review pick", () => {
  test("shows in task_brief with its reason, and is absent when none was picked", () => {
    const picked = start(pick("deep"));
    expect(picked.brief.spec.review).toEqual({ value: "deep", reason: "why deep" });
    const plain = start({ files: ["src/b"] });
    expect("review" in taskBrief(store, PLANNER, { id: plain.id }, context()).spec).toBe(false);
  });

  test("is refused without its other half, naming it, and with an unknown value or a blank reason", () => {
    expect(refusal(() => start({ review: "deep" })).message).toContain("needs review_reason");
    expect(refusal(() => start({ review_reason: "risky" })).message).toContain("review_reason needs review:");
    expect(refusal(() => start(pick("panel"))).code).toBe("invalid_input");
    expect(refusal(() => start(pick("deep", "  "))).code).toBe("invalid_input");
    const { id } = start();
    expect(refusal(() => taskStart(store, PLANNER, { reopen: id, note: "again", review: "deep" }, context())).message).toContain("needs review_reason");
  });

  test("is kept by a reopen that names none and replaced by one that names one", () => {
    const { id } = start(pick("deep"));
    const reopen = (fields: Record<string, unknown>) => taskStart(store, PLANNER, { reopen: id, note: "again", ...fields }, context()).brief.spec.review;
    expect(reopen({ intent: "Changed" })).toEqual({ value: "deep", reason: "why deep" });
    expect(reopen(pick("standard"))).toEqual({ value: "standard", reason: "why standard" });
  });

  test("gives feature_brief the strictest pick of the tasks not abandoned, one entry per pick", async () => {
    const standard = start(pick("standard"));
    start({ files: ["src/b"] });
    const abandoned = start({ files: ["src/c"], ...pick("deep") });
    store.updateTask(HUMAN, abandoned.id, { state: "abandoned", move: { cause: "abandoned", causeRef: abandoned.id, note: "dropped" } });
    expect((await featureBrief()).review).toEqual({ value: "standard", tasks: [{ task: standard.id, value: "standard", reason: "why standard" }] });
    const deep = start({ files: ["src/d"], ...pick("deep") });
    const { review } = await featureBrief();
    expect(review.value).toBe("deep");
    expect(review.tasks.map((task) => task.task)).toEqual([standard.id, deep.id]);
  });

  test("reads as standard with no entries on a branch of tasks from before", async () => {
    store.appendTask(HUMAN, { issueId, title: "old", spec: "plain text", state: "in_progress", featureId: store.findFeature(FEATURE)!.id });
    expect((await featureBrief()).review).toEqual({ value: "standard", tasks: [] });
  });
});

describe("feature_brief's check runs", () => {
  test("lists each closed task's newest ended run, without output, and marks the one at the tip", async () => {
    const tip = (await featureBrief()).tip;
    const task = closedTask(tip);
    checkRun(task, "a".repeat(40), "failed");
    checkRun(task, tip, "passed");
    checkRun(task, "b".repeat(40), null);
    const brief = await featureBrief();
    expect(brief.checkRuns).toEqual([{ task, commit: tip, result: "passed", endedAt: "2026-01-01T00:00:00.000Z", commands: [{ command: "bun test", result: "passed" }], atTip: true }]);
    expect(brief.uncheckedTip).toBeUndefined();
    expect(JSON.stringify(brief)).not.toContain("secret output");
  });

  test("says the tip is not a checked commit when no run is at it, and skips open tasks", async () => {
    const task = closedTask("c".repeat(40));
    checkRun(task, "c".repeat(40), "passed");
    checkRun(start().id, (await featureBrief()).tip, "failed");
    const brief = await featureBrief();
    expect(brief.checkRuns.map((run) => [run.task, run.atTip])).toEqual([[task, false]]);
    expect(brief.uncheckedTip).toContain(`${brief.tip}, is not a checked one`);
  });
});

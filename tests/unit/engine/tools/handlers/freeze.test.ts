// The freeze at the tools (trustmybot/tmb#64): everything but starting and closing a task still
// works, though a pass or a waiver approves nothing. task_start and task_close are in tasks-start and
// tasks-close, the truest approval in truest.
// Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OPERATIONS, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { git } from "../../../../lib/git.ts";
import { HUMAN, PLANNER, REVIEWER, WORKER, FEATURE, project, store, issueId, useTaskProject, context, spec, refusal, commitWork } from "../../../../lib/tasks-fixtures.ts";
import { allDone, reviewTicks } from "../../../../lib/checklist.ts";

setDefaultTimeout(30_000);

useTaskProject();

/** The feature branch with one closed task's work folded in, so it has a tip to review. */
async function featureWithWork(): Promise<string> {
  const started = taskStart(store, PLANNER, spec(), context());
  commitWork(started.worktree);
  await taskClose(store, WORKER, allDone(store, started.id), context());
  return git(project, "rev-parse", FEATURE);
}

function freeze(): string {
  return store.recordFreeze(HUMAN, { reason: "the release is out" });
}

describe("the freeze at the tools", () => {
  test("while frozen, issue tools, notes, review verdicts, waivers, drops, and feature_start still work", async () => {
    const tip = await featureWithWork();
    const toDrop = taskStart(store, PLANNER, spec({ files: ["src/b"] }), context());
    freeze();

    const created = (await OPERATIONS.issue_create.run(store, PLANNER, { title: "Another goal" })) as { id: string };
    expect(store.getIssue(created.id)).toBeTruthy();
    await OPERATIONS.issue_update.run(store, PLANNER, { id: created.id, title: "Another goal, renamed" }, context());
    expect(store.getIssue(created.id)!.title).toBe("Another goal, renamed");
    await OPERATIONS.issue_note.run(store, PLANNER, { issue_id: issueId, kind: "note", body: "frozen for the release" });
    expect(store.listComments(issueId).map((entry) => entry.body)).toContain("frozen for the release");

    // The review waits for no task on the branch to be open, so the drop comes first.
    await OPERATIONS.task_abandon.run(store, PLANNER, { id: toDrop.id, reason: "not needed" }, context());
    expect(store.getTask(toDrop.id)!.state).toBe("abandoned");

    const run = store.appendRun(REVIEWER, { role: "reviewer" });
    await OPERATIONS.feature_review.run(store, REVIEWER, { feature: FEATURE, commit: tip, verdict: "pass", checklist: reviewTicks(store, project, FEATURE, tip) }, context());
    store.endRun(REVIEWER, run);
    await OPERATIONS.feature_waive.run(store, HUMAN, { feature: FEATURE, reason: "small" }, context());
    // With no remote a pass or a waiver approves the branch, but not while frozen.
    expect(store.findFeature(FEATURE)!.state).toBe("open");

    await OPERATIONS.feature_start.run(store, PLANNER, { name: "feat/other" }, context());
    expect(store.findFeature("feat/other")).toBeTruthy();
  });
});

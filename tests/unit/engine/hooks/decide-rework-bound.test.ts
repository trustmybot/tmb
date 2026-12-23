// The rework bound (trustmybot/tmb#400): in truest mode, two fail reviews since a task's newest pass stop
// its worker starts until the planner records a decision on the task's issue newer than the latest fail.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { type Decision, decide } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { project, useDecideProject, event, createRecord, gateDecisions } from "./decide-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const REVIEWER = { kind: "agent", role: "reviewer", host: "host-a" } as const;

function withStore<T>(use: (store: Store) => T): T {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

/** An open task in the given review mode, with its worktree folder; returns its id and its issue's. */
function openTask(reviewMode: string): { taskId: string; issueId: string } {
  const worktree = mkdtempSync(path.join(project, "wt-"));
  return withStore((store) => {
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    const taskId = store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_progress", worktree });
    store.updateTask(PLANNER, taskId, { reviewMode });
    return { taskId, issueId };
  });
}

function review(taskId: string, verdict: "pass" | "fail"): void {
  withStore((store) => store.appendReview(REVIEWER, { taskId, verdict, commitSha: "abc123" }));
}

function decision(issueId: string, kind: "decision" | "note" = "decision"): void {
  withStore((store) => store.appendComment(PLANNER, { issueId, kind, body: "root cause: the spec named the wrong file" }));
}

function workerStart(taskId: string): Decision {
  return decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${taskId}` }));
}

describe("the rework bound", () => {
  test("denies a truest worker start after two fails since the newest pass, naming the count and the issue, and records the denial", () => {
    createRecord();
    const { taskId, issueId } = openTask("truest");
    review(taskId, "pass");
    review(taskId, "fail");
    review(taskId, "fail");
    const answer = workerStart(taskId);
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("2 times since its last pass");
    expect(answer.reason).toContain(`issue_note kind=decision on issue ${issueId}`);
    expect(answer.reason).toContain("start the worker again");
    expect(gateDecisions().at(-1)).toMatchObject({ decision: "deny", reason: answer.reason });
    withStore((store) => expect(store.openRuns("worker")).toEqual([]));
  });

  test("counts fails with no pass yet, and a note on the issue does not lift the bound", () => {
    createRecord();
    const { taskId, issueId } = openTask("truest");
    review(taskId, "fail");
    review(taskId, "fail");
    decision(issueId, "note");
    const answer = workerStart(taskId);
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("2 times with no pass yet");
  });

  test("a decision newer than the latest fail lets the worker start; a third fail denies again until a newer decision", () => {
    createRecord();
    const { taskId, issueId } = openTask("truest");
    review(taskId, "fail");
    decision(issueId);
    review(taskId, "fail");
    expect(workerStart(taskId).decision).toBe("deny");

    decision(issueId);
    expect(workerStart(taskId).decision).toBe("allow");

    review(taskId, "fail");
    const again = workerStart(taskId);
    expect(again.decision).toBe("deny");
    expect(again.reason).toContain("3 times");

    decision(issueId);
    expect(workerStart(taskId).decision).toBe("allow");
  });

  test("a pass resets the count", () => {
    createRecord();
    const { taskId } = openTask("truest");
    review(taskId, "fail");
    review(taskId, "fail");
    expect(workerStart(taskId).decision).toBe("deny");
    review(taskId, "pass");
    review(taskId, "fail");
    expect(workerStart(taskId).decision).toBe("allow");
  });

  test("a truest task with fewer than two fails since its last pass starts as before", () => {
    createRecord();
    const { taskId } = openTask("truest");
    review(taskId, "fail");
    expect(workerStart(taskId).decision).toBe("allow");
  });

  test("agile mode is never bounded, however many fails", () => {
    createRecord();
    const { taskId } = openTask("agile");
    review(taskId, "fail");
    review(taskId, "fail");
    review(taskId, "fail");
    const answer = workerStart(taskId);
    expect(answer.decision).toBe("allow");
    expect(answer.reason).toContain(`started on open task ${taskId}`);
  });
});

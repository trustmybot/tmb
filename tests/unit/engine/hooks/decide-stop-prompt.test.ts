// A stop matched to its run by what its agent's start prompt named: the worker's task, the reviewer's feature branch.
// Without it, parallel agents of one role left every stop unmatched and every run open, with no cost.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { decide } from "../../../../src/engine/index.ts";
import { endTaskRuns, FINISHED } from "../../../../src/engine/team/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { project, useDecideProject, event, createRecord, gateDecisions } from "./decide-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const COST = [{ model: "claude-opus-5-5", inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheWriteTokens: 8 }];

function withStore<T>(use: (store: Store) => T): T {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

function openTask(): string {
  const worktree = mkdtempSync(path.join(project, "wt-"));
  return withStore((store) => {
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    return store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_progress", worktree });
  });
}

function stop(role: string, prompt?: string) {
  return decide(event({ type: "after-agent-stop", role, action: role, cost: COST, ...(prompt === undefined ? {} : { prompt }) }));
}

describe("a stop names its run by its agent's start prompt", () => {
  test("with two worker runs open on two tasks, the stop whose prompt names one ends that run with its cost and leaves the other open", () => {
    createRecord();
    const first = openTask();
    const second = openTask();
    decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${first}` }));
    decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${second}` }));
    const [firstRun, secondRun] = withStore((store) => store.openRuns("worker"));

    const answer = stop("worker", `Carry out the task.\ntask_id=${second.toLowerCase()}`);
    expect(answer.reason).toBe(`worker run ${secondRun!.id} ended, stopped`);
    withStore((store) => {
      expect(store.getRun(secondRun!.id)).toMatchObject({ outcome: "stopped", cost: COST });
      expect(store.openRuns("worker").map((run) => run.id)).toEqual([firstRun!.id]);
    });
  });

  test("with two reviewer runs open on two feature branches, the stop whose prompt names one ends that branch's run with its cost", () => {
    createRecord();
    const [one, two] = withStore((store) => [
      store.createFeature(PLANNER, { name: "feat/one", baseBranch: "main", baseCommit: "0".repeat(40) }),
      store.createFeature(PLANNER, { name: "feat/two", baseBranch: "main", baseCommit: "0".repeat(40) }),
    ]);
    decide(event({ type: "before-agent-start", role: "reviewer", action: "feature=feat/one" }));
    decide(event({ type: "before-agent-start", role: "reviewer", action: "feature=feat/two" }));
    const runs = withStore((store) => store.openRuns("reviewer"));
    const runOf = (featureId: string) => runs.find((run) => run.featureId === featureId)!;

    const answer = stop("reviewer", "Review the branch.\nfeature=feat/one");
    expect(answer.reason).toBe(`reviewer run ${runOf(one!).id} ended, stopped`);
    withStore((store) => {
      expect(store.getRun(runOf(one!).id)).toMatchObject({ outcome: "stopped", cost: COST });
      expect(store.openRuns("reviewer").map((run) => run.id)).toEqual([runOf(two!).id]);
    });
  });

  test("a stop naming a task whose run its close already ended writes its cost there, though another ended run has no cost", () => {
    createRecord();
    const first = openTask();
    const second = openTask();
    decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${first}` }));
    decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${second}` }));
    const [firstRun, secondRun] = withStore((store) => store.openRuns("worker"));
    withStore((store) => {
      for (const taskId of [first, second]) {
        store.updateTask(PLANNER, taskId, { state: "done", move: { cause: "checks_passed", causeRef: null } });
        endTaskRuns(store, PLANNER, taskId, FINISHED);
      }
    });

    const answer = stop("worker", `task_id=${first}`);
    expect(answer.reason).toBe(`worker run ${firstRun!.id} had ended with its task, so the stop's cost was written to it`);
    withStore((store) => {
      expect(store.getRun(firstRun!.id)).toMatchObject({ outcome: "finished", cost: COST });
      expect(store.getRun(secondRun!.id)).toMatchObject({ cost: null });
    });
  });

  test("a stop with no prompt, or a prompt naming nothing, ends no run while two of its role are open, and the one when only one is", () => {
    createRecord();
    const first = openTask();
    const second = openTask();
    decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${first}` }));
    decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${second}` }));
    stop("worker");
    expect(gateDecisions().at(-1)!.reason).toContain("2 worker runs are open");
    stop("worker", "no task line here");
    expect(gateDecisions().at(-1)!.reason).toContain("2 worker runs are open");
    withStore((store) => expect(store.openRuns("worker")).toHaveLength(2));

    stop("worker", `task_id=${second}`);
    const [left] = withStore((store) => store.openRuns("worker"));
    expect(stop("worker", "no task line here").reason).toBe(`worker run ${left!.id} ended, stopped`);
    withStore((store) => expect(store.openRuns("worker")).toEqual([]));
  });
});

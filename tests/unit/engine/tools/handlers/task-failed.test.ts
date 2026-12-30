// The failed state (trustmybot/tmb#438): a worker that stops on a broken environment or a
// contradictory spec marks its task failed through task_close; no check runs, the worktree stays,
// and the planner drops it. Each move names its cause. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { OPERATIONS, taskBrief, taskDrop, taskHistory, taskList, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { asyncRefusal, commitWork, context, HUMAN, PLANNER, refusal, spec, store, useTaskProject, WORKER } from "../../../../lib/tasks-fixtures.ts";
import { allDone } from "../../../../lib/checklist.ts";

setDefaultTimeout(30_000);

useTaskProject();

const close = (actor: Actor, input: Record<string, unknown>) => OPERATIONS.task_close.run(store, actor, input, context()) as Promise<unknown>;

/** The data of the task's newest event: where a move keeps its cause, cause_ref and note. */
function newestMove(id: string): Record<string, unknown> {
  return store.history(id).at(-1)!.data;
}

describe("task_close with failed", () => {
  test("a worker marks its own open task failed: the cause, its run and the detail are on the move, no check runs and the worktree stays", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const run = store.appendRun(WORKER, { taskId: started.id, role: "worker" });

    await close(WORKER, { id: started.id, failed: "environment_broken", detail: "bun install fails: the registry is unreachable" });

    expect(store.getTask(started.id)!.state).toBe("failed");
    expect(newestMove(started.id)).toMatchObject({ state: "failed", cause: "environment_broken", cause_ref: run, note: "bun install fails: the registry is unreachable" });
    expect(store.listCheckRuns(started.id)).toEqual([]);
    expect(existsSync(started.worktree)).toBe(true);
    // The worker hands back: its run ends escalated.
    expect(store.getRun(run)).toMatchObject({ outcome: "stopped", stopCause: "escalated" });
  });

  test("the planner marks any open task failed, its move resting on no run when it has none", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    await close(PLANNER, { id: started.id, failed: "spec_contradictory", detail: "SC1 and SC2 ask for opposite defaults" });
    expect(newestMove(started.id)).toMatchObject({ state: "failed", cause: "spec_contradictory", cause_ref: null, note: "SC1 and SC2 ask for opposite defaults" });
  });

  test("a worker may not fail a task its open run does not name", async () => {
    const mine = taskStart(store, PLANNER, spec(), context());
    const theirs = taskStart(store, PLANNER, spec({ files: ["src/b"] }), context());
    store.appendRun(WORKER, { taskId: mine.id, role: "worker" });
    const error = await asyncRefusal(() => close(WORKER, { id: theirs.id, failed: "environment_broken", detail: "broken" }));
    expect(error.message).toContain("marks only its own task failed");
    expect(store.getTask(theirs.id)!.state).toBe("in_progress");
  });

  test("a task that is not open is refused, and so is failed without detail or detail without failed", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    await close(PLANNER, { id: started.id, failed: "environment_broken", detail: "broken" });
    const again = await asyncRefusal(() => close(PLANNER, { id: started.id, failed: "environment_broken", detail: "still broken" }));
    expect(again.message).toContain("only a task in progress is marked failed");

    const other = taskStart(store, PLANNER, spec({ files: ["src/b"] }), context());
    expect((await asyncRefusal(() => close(PLANNER, { id: other.id, failed: "environment_broken" }))).message).toContain("detail");
    expect((await asyncRefusal(() => close(PLANNER, { id: other.id, detail: "why" }))).message).toContain("failed");
    expect((await asyncRefusal(() => close(PLANNER, { id: other.id, failed: "bored", detail: "why" }))).code).toBe("invalid_input");
    expect(store.getTask(other.id)!.state).toBe("in_progress");
  });

  test("a failed task shows in task_list and task_brief, and is dropped with its reason as the move's note", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    await close(PLANNER, { id: started.id, failed: "environment_broken", detail: "broken" });

    expect(taskList(store, HUMAN, { state: "failed" }).map((task) => task.id)).toEqual([started.id]);
    expect(taskList(store, HUMAN, {}).map((task) => task.id)).toEqual([]);
    expect(taskBrief(store, PLANNER, { id: started.id }, context()).state).toBe("failed");

    taskDrop(store, PLANNER, { id: started.id, reason: "the registry stays down" }, context());
    expect(store.getTask(started.id)!.state).toBe("abandoned");
    const drop = store.history(started.id).find((event) => event.data.state === "abandoned")!.data;
    expect(drop).toMatchObject({ cause: "abandoned", cause_ref: null, note: "the registry stays down" });
  });
});

describe("each task move names its cause", () => {
  test("the start rests on the issue, the fold on its check run, and task_history shows both", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    await close(WORKER, allDone(store, started.id));
    const [check] = store.listCheckRuns(started.id);
    const events = store.history(started.id);
    expect(events[0]!.data).toMatchObject({ state: "in_progress", cause: "started", cause_ref: started.brief.issueId });
    expect(events.find((event) => event.data.state === "done")!.data).toMatchObject({ cause: "folded", cause_ref: check!.id });

    const trail = taskHistory(store, HUMAN, { id: started.id }).trail;
    expect(trail.find((entry) => entry.what === "close")).toMatchObject({ detail: { cause: "folded", cause_ref: check!.id } });
  });

  test("the record refuses a state change with no cause, or with one off the list, or a hand move with no note", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    expect(() => store.updateTask(HUMAN, started.id, { state: "done" } as never)).toThrow(/must name its cause/);
    expect(() => store.updateTask(HUMAN, started.id, { state: "done", move: { cause: "finished" as never, causeRef: null } })).toThrow(/cause must be one of/);
    expect(() => store.updateTask(HUMAN, started.id, { state: "abandoned", move: { cause: "abandoned", causeRef: null } })).toThrow(/must carry a note/);
    expect(() => store.updateTask(HUMAN, started.id, { move: { cause: "folded", causeRef: null } } as never)).toThrow(/goes with the new state/);
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    // A change that keeps the state needs no cause.
    store.updateTask(HUMAN, started.id, { pushResult: "skipped", pushDetail: "no origin" });
  });

  test("a closed task is not dropped, and the refusal names a failed one among those that are", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    store.updateTask(HUMAN, started.id, { state: "done", move: { cause: "folded", causeRef: null } });
    expect(refusal(() => taskDrop(store, PLANNER, { id: started.id, reason: "late" }, context())).message).toContain("approved or failed is abandoned");
  });
});

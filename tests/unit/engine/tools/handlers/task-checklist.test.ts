// task_close's checklist: a close marks each of the task's criteria once, keeps the marks in the
// spec, and stops before any check when one is missing or not finished. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { OPERATIONS, taskBrief, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { asyncRefusal, commitWork, context, FEATURE, PLANNER, project, spec, store, useTaskProject, WORKER } from "../../../../lib/tasks-fixtures.ts";
import { git } from "../../../../lib/git.ts";

setDefaultTimeout(30_000);

useTaskProject();

const CRITERIA = ["SC1: rows are filtered", "SC2: a comma stays in its cell"];
const FIRST = { item: 1, done: true, note: "filter.test.ts passes" };
const SECOND = { item: 2, done: true, note: "csv.test.ts passes" };
const UNFINISHED = { item: 2, done: false, note: "the library cannot write that format" };

function committedTask(fields: Record<string, unknown> = {}) {
  const started = taskStart(store, PLANNER, spec({ criteria: CRITERIA, ...fields }), context());
  const head = commitWork(started.worktree, fields.kind === "docs" ? "docs/a.md" : undefined);
  return { ...started, head };
}
const briefSpec = (id: string) => taskBrief(store, PLANNER, { id }, context()).spec;
const featureTip = () => git(project, "rev-parse", FEATURE);

/** The refused close ran no check, moved nothing and left the task in progress. */
function expectStillOpen(id: string, tip: string): void {
  expect(store.getTask(id)!.state).toBe("in_progress");
  expect(store.listCheckRuns(id)).toEqual([]);
  expect(featureTip()).toBe(tip);
}

describe("a close with every criterion done", () => {
  test("folds the task, and the brief gives each criterion's mark and note in the criteria's order", async () => {
    const scope = { base: featureTip(), source: "code_graph_scope", anchors: ["src/a"] };
    const task = committedTask({ review: "deep", review_reason: "a new format", scope_evidence: scope });
    const head = commitWork(task.worktree, "extra.ts");
    const closed = await taskClose(store, WORKER, { id: task.id, checklist: [{ ...SECOND, note: " csv.test.ts\n  passes " }, FIRST] }, context());

    expect(featureTip()).toBe(head);
    expect(closed.brief.spec.checklist).toEqual([FIRST, SECOND]);
    const kept = briefSpec(task.id);
    expect(kept).toEqual({ ...task.brief.spec, checklist: [FIRST, SECOND], scopeEvidence: scope });
    expect(JSON.parse(store.getTask(task.id)!.spec)).toMatchObject({
      impactEvidence: { from: scope.base, to: head },
    });
    const status = await OPERATIONS.task_brief.run(store, PLANNER, { id: task.id, status: true }, context());
    expect(status).toMatchObject({
      state: "done",
      checks: { result: "passed", id: closed.checkRunId, commitSha: head },
      outstandingCriteria: [],
      impact: { status: expect.stringMatching(/^(available|incomplete|unavailable)$/) },
      closeWarnings: expect.arrayContaining([expect.stringContaining("extra.ts")]),
    });
  });

  test("a failed check keeps no marks, and the next close gives them again", async () => {
    const task = committedTask({ checks: ["false"] });
    await asyncRefusal(() => taskClose(store, WORKER, { id: task.id, checklist: [FIRST, SECOND] }, context()));
    expect(briefSpec(task.id).checklist).toBeUndefined();
    expect(store.listCheckRuns(task.id)).toHaveLength(1);
  });
});

describe("a close whose checklist does not fit the criteria", () => {
  const cases: [string, unknown[] | undefined, string[], string[]][] = [
    ["no checklist", undefined, ["not marked:", `1. ${CRITERIA[0]}`, `2. ${CRITERIA[1]}`], ["more than once"]],
    ["an item missing", [FIRST], ["not marked:", `2. ${CRITERIA[1]}`], [`1. ${CRITERIA[0]}`]],
    ["an item marked twice", [FIRST, FIRST, SECOND], ["marked more than once:", `1. ${CRITERIA[0]}`], ["not marked:"]],
    ["a number past the list", [FIRST, SECOND, { ...SECOND, item: 3 }], ["not in the task's criteria, which end at 2: 3"], ["not marked:"]],
    ["an item missing beside one not finished", [UNFINISHED], ["not marked:", `1. ${CRITERIA[0]}`], []],
  ];
  for (const [name, checklist, says, leavesOut] of cases) {
    test(`${name}: refused before any check runs or anything is written, naming the items and what to pass`, async () => {
      const task = committedTask();
      const tip = featureTip();
      const events = store.history(task.id).length;
      const error = await asyncRefusal(() => taskClose(store, WORKER, { id: task.id, ...(checklist === undefined ? {} : { checklist }) }, context()));
      expect(error.code).toBe("refused");
      for (const text of [...says, "Pass checklist with one entry per criterion"]) expect(error.message).toContain(text);
      for (const text of leavesOut) expect(error.message).not.toContain(text);
      expectStillOpen(task.id, tip);
      expect(store.history(task.id)).toHaveLength(events);
    });
  }

  test("an entry of another shape is refused, saying what an entry holds", async () => {
    const task = committedTask();
    for (const entry of [{ ...FIRST, item: 0 }, { ...FIRST, item: 1.5 }, { ...FIRST, done: "yes" }, { ...FIRST, note: " " }, { item: 1, done: true }, { ...FIRST, proof: "x" }]) {
      const error = await asyncRefusal(() => taskClose(store, WORKER, { id: task.id, checklist: [entry, SECOND] }, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain("item (an integer from 1) and done (true or false) and note (text that is not blank)");
    }
  });
});

describe("a close with an item not finished", () => {
  test("runs no check, folds nothing, keeps the marks and names the item, its reason and the planner's way on", async () => {
    const task = committedTask();
    const tip = featureTip();
    const error = await asyncRefusal(() => taskClose(store, WORKER, { id: task.id, checklist: [FIRST, UNFINISHED] }, context()));
    for (const text of [`2. ${CRITERIA[1]}`, UNFINISHED.note, "the planner reopens the task with new criteria", "task_start with reopen, note and criteria", "a worker reports them to the planner"]) expect(error.message).toContain(text);
    expect(error.message).not.toContain(CRITERIA[0]!);
    expectStillOpen(task.id, tip);
    expect(existsSync(task.worktree)).toBe(true);
    expect(briefSpec(task.id)).toEqual({ ...task.brief.spec, checklist: [FIRST, UNFINISHED] });
  });

  test("the planner reopens the task with new criteria, which drops the marks, and it then closes on them", async () => {
    const task = committedTask();
    await asyncRefusal(() => taskClose(store, WORKER, { id: task.id, checklist: [FIRST, UNFINISHED] }, context()));

    const reopened = taskStart(store, PLANNER, { reopen: task.id, note: "that format is out", criteria: [CRITERIA[0]] }, context());
    expect(reopened.brief.spec).toEqual({ ...task.brief.spec, criteria: [CRITERIA[0]!] });

    await taskClose(store, WORKER, { id: task.id, checklist: [FIRST] }, context());
    expect(store.getTask(task.id)!.state).toBe("done");
    expect(briefSpec(task.id).checklist).toEqual([FIRST]);
  });

  test("a reopen that changes no spec field drops the marks too", async () => {
    const task = committedTask();
    await asyncRefusal(() => taskClose(store, WORKER, { id: task.id, checklist: [FIRST, UNFINISHED] }, context()));
    const reopened = taskStart(store, PLANNER, { reopen: task.id, note: "use the other library" }, context());
    expect(reopened.brief.spec).toEqual(task.brief.spec);
  });
});

test("a task reopened with other criteria while its checks ran does not close on the old marks", async () => {
  const task = committedTask({ checks: ["sleep 0.3"] });
  const tip = featureTip();
  const closing = asyncRefusal(() => taskClose(store, WORKER, { id: task.id, checklist: [FIRST, SECOND] }, context()));
  taskStart(store, PLANNER, { reopen: task.id, note: "one more", criteria: [...CRITERIA, "SC3: it streams"] }, context());
  expect((await closing).message).toContain("spec changed while its checks ran");
  expect(store.getTask(task.id)!.state).toBe("in_progress");
  expect(featureTip()).toBe(tip);
  expect(briefSpec(task.id)).toMatchObject({ criteria: [...CRITERIA, "SC3: it streams"] });
});

describe("who needs a checklist", () => {
  test("the planner, for its docs task and for a worker's task it closes with a reason", async () => {
    for (const [kind, extra] of [["docs", {}], ["code", { reason: "its worker ended" }]] as const) {
      const task = committedTask({ kind });
      const refused = await asyncRefusal(() => taskClose(store, PLANNER, { id: task.id, ...extra }, context()));
      expect(refused.message).toContain("not marked:");
      await taskClose(store, PLANNER, { id: task.id, checklist: [FIRST, SECOND], ...extra }, context());
      expect(store.getTask(task.id)!.state).toBe("done");
    }
  });

  test("failed needs none", async () => {
    const task = committedTask();
    await OPERATIONS.task_close.run(store, PLANNER, { id: task.id, failed: "environment_broken", detail: "no network" }, context());
    expect(store.getTask(task.id)!.state).toBe("failed");
  });

  test("failed with a checklist is refused, naming both, and nothing is written", async () => {
    const task = committedTask();
    const events = store.history(task.id).length;
    for (const checklist of [[FIRST, UNFINISHED], []]) {
      const error = await asyncRefusal(async () => OPERATIONS.task_close.run(store, PLANNER, { id: task.id, failed: "environment_broken", detail: "no network", checklist }, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain("failed and checklist do not go together");
    }
    expect(store.getTask(task.id)!.state).toBe("in_progress");
    expect(store.history(task.id)).toHaveLength(events);
    expect(briefSpec(task.id).checklist).toBeUndefined();
  });

  test("a task whose old spec has no criteria needs none, and a mark there is refused", async () => {
    const task = committedTask();
    const legacySpec = "  Add the feature, as plain text.\r\nKeep its original wording.\n";
    store.updateTask(PLANNER, task.id, { spec: legacySpec });
    const error = await asyncRefusal(() => taskClose(store, WORKER, { id: task.id, checklist: [FIRST] }, context()));
    expect(error.message).toContain("Leave checklist out");
    const closed = await OPERATIONS.task_close.run(store, WORKER, { id: task.id, compact: true }, context());
    expect(store.getTask(task.id)).toMatchObject({ state: "done", spec: legacySpec });
    expect(closed).toMatchObject({
      brief: { state: "done", commitSha: task.head },
      notes: expect.arrayContaining([expect.stringContaining("changed files outside the task's declared files")]),
    });
    const brief = await OPERATIONS.task_brief.run(store, PLANNER, { id: task.id, compact: true }, context());
    expect(brief).toMatchObject({ spec: { intent: legacySpec, criteria: [] } });
  });
});

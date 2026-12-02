// task_brief and task_list: what a started task's brief and the task list show. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { taskBrief, taskClose, taskList, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import {
  HUMAN,
  PLANNER,
  WORKER,
  REVIEWER,
  store,
  issueId,
  useTaskProject,
  FEATURE,
  context,
  spec,
  refusal,
  commitWork,
} from "./tasks-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

describe("task_brief and task_list", () => {
  test("the brief gives the spec, worktree, branch and checks; the list gives tasks in progress only", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    expect(taskBrief(store, REVIEWER, { id: started.id.toLowerCase() }, context())).toEqual(started.brief);
    expect(taskList(store, WORKER, {})).toEqual([
      {
        id: started.id,
        issueId,
        state: "in_progress",
        title: "Add the feature",
        feature: FEATURE,
        kind: "code",
        branch: started.branch,
        worktree: started.worktree,
        commitSha: null,
        files: ["src/a"],
        prUrl: null,
        abandonReason: null,
        replaces: null,
        repo: null,
      },
    ]);
    expect(refusal(() => taskBrief(store, HUMAN, { id: "01KA0000000000000000000000" }, context())).code).toBe("not_found");
  });

  test("the list takes a state: in_progress by default, done, or all oldest first; any other, an old name among them, is refused", async () => {
    const done = taskStart(store, PLANNER, spec(), context());
    const head = commitWork(done.worktree);
    await taskClose(store, WORKER, { id: done.id }, context());
    const open = taskStart(store, PLANNER, spec({ files: ["src/b"] }), context());

    const ids = (state?: string) => taskList(store, HUMAN, state === undefined ? {} : { state }).map((task) => task.id);
    expect(ids()).toEqual([open.id]);
    expect(ids("in_progress")).toEqual([open.id]);
    expect(ids("done")).toEqual([done.id]);
    expect(ids("all")).toEqual([done.id, open.id]);
    expect(taskList(store, HUMAN, { state: "done" })[0]).toMatchObject({ state: "done", commitSha: head });
    for (const old of ["open", "closed", "ready", "dropped", "finished"]) expect(refusal(() => taskList(store, HUMAN, { state: old })).code).toBe("invalid_input");
  });

  test("a task recorded without a task_start spec reads as its text, holding no files", () => {
    const id = store.appendTask(HUMAN, { issueId, title: "by hand", spec: "## Goal", state: "in_progress" });
    expect(taskBrief(store, HUMAN, { id }, context()).spec).toEqual({ intent: "## Goal", files: [], checks: [], criteria: [] });
    expect(taskStart(store, PLANNER, spec(), context()).id).not.toBe(id);
  });
});

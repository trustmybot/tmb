// task_close: a task closes only after the checks pass on its committed work, and how checks run.
// Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { taskClose, taskList, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { runCheck, runChecks } from "../../../../../src/engine/gates/checks.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { git } from "../../../../lib/git.ts";
import {
  HUMAN,
  PLANNER,
  WORKER,
  REVIEWER,
  project,
  store,
  useTaskProject,
  context,
  spec,
  asyncRefusal,
  commitWork,
} from "./tasks-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

describe("task_close", () => {
  test("refuses a dirty tree, then a tree with no new commit, and keeps the task open", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    writeFileSync(path.join(started.worktree, "stray.txt"), "not committed");
    const dirty = await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()));
    expect(dirty.message).toContain("not committed");
    expect(dirty.message).toContain("stray.txt");

    rmSync(path.join(started.worktree, "stray.txt"));
    const noCommit = await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()));
    expect(noCommit.message).toContain("no commit past the base commit");
    expect(store.getTask(started.id)!.state).toBe("open");
    expect(store.listCheckRuns(started.id)).toEqual([]);
  });

  test("refuses when no checks are set at all, never closing unchecked", async () => {
    writeSetting(store, HUMAN, "checks", []);
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    const error = await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()));
    expect(error.message).toContain("no checks are set");
    expect(store.getTask(started.id)!.state).toBe("open");
    expect(store.listCheckRuns(started.id)).toEqual([]);
  });

  test("runs the project's checks then the task's in the worktree, and closes with the commit when all pass", async () => {
    writeSetting(store, HUMAN, "checks", ["pwd"]);
    const started = taskStart(store, PLANNER, spec({ checks: ["test -f src/a/work.ts"] }), context());
    const head = commitWork(started.worktree);

    const closed = await taskClose(store, WORKER, { id: started.id }, context());
    expect(closed.checks.map((check) => [check.command, check.status, check.exitCode])).toEqual([
      ["pwd", "passed", 0],
      ["test -f src/a/work.ts", "passed", 0],
    ]);
    // The project folder is a real path, so pwd in the worktree prints the worktree's path as recorded.
    expect(closed.checks[0]!.outputTail.trim()).toBe(started.worktree);
    expect(store.getTask(started.id)).toMatchObject({ state: "closed", commitSha: head });
    expect(closed.brief).toMatchObject({ state: "closed", commitSha: head });
    expect(taskList(store, HUMAN, {})).toEqual([]);

    const [checkRun] = store.listCheckRuns(started.id);
    expect(checkRun).toMatchObject({ commitSha: head, result: "passed", createdBy: WORKER });
    expect(checkRun!.startedAt).toBeString();
    expect(checkRun!.endedAt).toBeString();
    expect(checkRun!.commands).toEqual(closed.checks);
    for (const check of closed.checks) {
      expect(check.startedAt).toBeString();
      expect(check.endedAt).toBeString();
    }

    const again = await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()));
    expect(again.message).toContain("is closed");
  });

  test("a failing check refuses with the command and its output tail, keeps the task open and records the run", async () => {
    writeSetting(store, HUMAN, "checks", ["echo first; echo boom-output >&2; exit 3", "echo never"]);
    const started = taskStart(store, PLANNER, spec(), context());
    const head = commitWork(started.worktree);

    const error = await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("`echo first; echo boom-output >&2; exit 3` exited 3");
    expect(error.message).toContain("boom-output");
    expect(error.message).toContain("stays open");
    expect(store.getTask(started.id)).toMatchObject({ state: "open", commitSha: null });

    const [checkRun] = store.listCheckRuns(started.id);
    expect(checkRun).toMatchObject({ commitSha: head, result: "failed" });
    expect(checkRun!.endedAt).toBeString();
    expect(checkRun!.commands).toMatchObject([
      { command: "echo first; echo boom-output >&2; exit 3", status: "failed", exitCode: 3 },
      { command: "echo never", status: "not_run", exitCode: null, reason: expect.stringContaining("did not pass") },
    ]);

    writeSetting(store, HUMAN, "checks", ["true"]);
    await taskClose(store, PLANNER, { id: started.id, reason: "the worker ended without closing" }, context());
    expect(store.getTask(started.id)!.state).toBe("closed");
    expect(store.listCheckRuns(started.id).map((run) => run.result)).toEqual(["failed", "passed"]);
  });

  test("the planner closes a worker's task only with a reason, kept as its note; the record signs every close", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    for (const reason of [undefined, "  "]) {
      const error = await asyncRefusal(() => taskClose(store, PLANNER, { id: started.id, ...(reason === undefined ? {} : { reason }) }, context()));
      expect(error.message).toContain(`the planner closes a worker's task only with a reason: pass reason, saying why you close task ${started.id}`);
    }
    expect(store.getTask(started.id)!.state).toBe("open");

    await taskClose(store, PLANNER, { id: started.id, reason: "its worker ended without closing it" }, context());
    expect(store.history(started.id).find((event) => event.data.state === "closed")).toMatchObject({ actor: PLANNER });
    expect(store.listDiscussions(started.brief.issueId).at(-1)).toMatchObject({
      kind: "note",
      body: `The planner closed task ${started.id}: its worker ended without closing it`,
      createdBy: PLANNER,
    });

    // The worker closes its own task with nothing more, and the record names the worker.
    const other = taskStart(store, PLANNER, spec(), context());
    commitWork(other.worktree, "src/a/more.ts");
    await taskClose(store, WORKER, { id: other.id }, context());
    expect(store.history(other.id).find((event) => event.data.state === "closed")).toMatchObject({ actor: WORKER });
  });

  test("a check past its time limit fails the close", async () => {
    writeSetting(store, HUMAN, "checks", ["sleep 5"]);
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    const error = await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, { projectDir: project, checkTimeoutMs: 200 }));
    expect(error.message).toContain("time limit");
    expect(store.listCheckRuns(started.id)[0]).toMatchObject({ result: "failed" });
  });

  test("refuses the reviewer and a task whose worktree is gone", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    expect((await asyncRefusal(() => OPERATIONS.task_close.run(store, REVIEWER, { id: started.id }, context()))).message).toContain("the reviewer may not close a task (task.close)");
    rmSync(started.worktree, { recursive: true, force: true });
    expect((await asyncRefusal(() => taskClose(store, WORKER, { id: started.id }, context()))).message).toContain("is missing");
  });

  test("while the project is frozen, refuses naming who froze it, when, why and unfreeze, and runs nothing; after unfreeze it closes (trustmybot/tmb#64)", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const head = commitWork(started.worktree);
    const freezeId = store.recordFreeze(HUMAN, { reason: "the release is out" });
    const at = store.activeFreeze()!.createdAt;
    const tip = git(project, "rev-parse", "feat/goal");

    const error = await asyncRefusal(() => OPERATIONS.task_close.run(store, WORKER, { id: started.id }, context()) as Promise<unknown>);
    expect(error.code).toBe("refused");
    expect(error.message).toContain("task_close is refused and nothing was done");
    expect(error.message).toContain(`the Human froze it at ${at} (${freezeId}), because: the release is out`);
    expect(error.message).toContain("`tmb unfreeze`");
    expect(store.getTask(started.id)!.state).toBe("open");
    expect(store.listCheckRuns(started.id)).toEqual([]);
    expect(git(project, "rev-parse", "feat/goal")).toBe(tip);

    store.liftFreeze(HUMAN, freezeId, new Date().toISOString());
    await taskClose(store, WORKER, { id: started.id }, context());
    expect(store.getTask(started.id)).toMatchObject({ state: "closed", commitSha: head });
  });
});

describe("running checks", () => {
  test("a check that cannot start is recorded as not run, with the reason", async () => {
    const gone = path.join(project, "no-such-folder");
    const result = await runCheck("true", gone, 5_000);
    expect(result).toMatchObject({ command: "true", status: "not_run", exitCode: null, startedAt: null });
    expect(result.reason).toContain("could not start");
    expect(result.endedAt).toBeString();
  });

  test("keeps only the end of a long output", async () => {
    const [result] = await runChecks(["yes line | head -n 5000; echo the-end"], project, 5_000);
    expect(result!.status).toBe("passed");
    expect(result!.outputTail.length).toBeLessThanOrEqual(2000);
    expect(result!.outputTail.trimEnd()).toEndWith("the-end");
  });
});

// task_close: a task closes only after the checks pass on its committed work, and how checks run.
// Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { taskClose, taskList, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { runCheck, runChecks } from "../../../../../src/engine/gates/checks.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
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
  FEATURE,
} from "./tasks-fixtures.ts";
import { git } from "../../../../lib/git.ts";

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

/** Commits `files` on main and moves the feature branch to it, so a task started next is cut from them. */
function seedBase(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-f", ".");
  git(project, "commit", "-q", "-m", "seed");
  git(project, "branch", "-f", FEATURE, "main");
}

/** Applies `change` in the worktree, a path to text or to null for a delete, and commits it. */
function commitChange(worktree: string, change: Record<string, string | null>): void {
  for (const [file, text] of Object.entries(change)) {
    const at = path.join(worktree, file);
    if (text === null) {
      rmSync(at);
      continue;
    }
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, text);
  }
  git(worktree, "add", "-A");
  git(worktree, "commit", "-q", "-m", "change");
}

async function closeWith(change: Record<string, string | null>, fields: Record<string, unknown> = {}) {
  const started = taskStart(store, PLANNER, spec(fields), context());
  commitChange(started.worktree, change);
  const closed = await taskClose(store, WORKER, { id: started.id }, context());
  expect(store.getTask(started.id)!.state).toBe("closed");
  return closed;
}

describe("task_close reports a changelog left untouched", () => {
  test("a code commit that changes code but not the root CHANGELOG.md closes and is reported", async () => {
    seedBase({ "CHANGELOG.md": "# Changes\n" });
    const closed = await closeWith({ "src/a/work.ts": "export const work = 1;\n" });
    expect(closed.changelogUntouched).toBe(true);
    expect(closed.notes).toContain("The commit changed code but not CHANGELOG.md at the repo's root, so the changelog was not updated.");
  });

  test("no line when the commit touches CHANGELOG.md, or changes only docs and tests", async () => {
    seedBase({ "CHANGELOG.md": "# Changes\n" });
    const touched = await closeWith({ "src/a/work.ts": "export const work = 1;\n", "CHANGELOG.md": "# Changes\n- work\n" });
    expect(touched.changelogUntouched).toBe(false);
    const docsAndTests = await closeWith({ "docs/guide.md": "a guide\n", "tests/unit/a.test.ts": "test\n" });
    expect(docsAndTests.changelogUntouched).toBe(false);
    for (const closed of [touched, docsAndTests]) expect(closed.notes.join("\n")).not.toContain("changelog");
  });

  test("no line for a repo with no CHANGELOG.md at its root, nor for a docs task", async () => {
    const none = await closeWith({ "src/a/work.ts": "export const work = 1;\n", "docs/CHANGELOG.md": "elsewhere\n" });
    expect(none.changelogUntouched).toBe(false);
    seedBase({ "CHANGELOG.md": "# Changes\n" });
    const docsTask = await closeWith({ "docs/guide.md": "a guide\n" }, { kind: "docs", files: ["docs"] });
    expect(docsTask.changelogUntouched).toBe(false);
    for (const closed of [none, docsTask]) expect(closed.notes.join("\n")).not.toContain("changelog");
  });
});

describe("task_close reports docs that name a path the commit removed", () => {
  test("names each unchanged Markdown file holding a deleted or renamed path, and never an unchanged path", async () => {
    seedBase({
      "src/a/old.ts": "export const old = 1;\n",
      "src/a/gone.ts": "export const gone = 1;\n",
      "src/a/keep.ts": "export const keep = 1;\n",
      "docs/guide.md": "See src/a/old.ts and src/a/keep.ts.\n",
      "docs/notes.markdown": "Read src/a/gone.ts.\n",
      "docs/edited.md": "Read src/a/gone.ts.\n",
      "docs/plain.txt": "src/a/gone.ts\n",
      "node_modules/pkg/README.md": "src/a/gone.ts\n",
    });
    const closed = await closeWith({
      "src/a/old.ts": null,
      "src/a/new.ts": "export const old = 1;\n",
      "src/a/gone.ts": null,
      "docs/edited.md": "Read src/a/gone.ts, still.\n",
    });
    // In git's order of the removed paths; plain text, a changed doc and node_modules are never named.
    expect(closed.staleDocs).toEqual([
      { doc: "docs/notes.markdown", path: "src/a/gone.ts" },
      { doc: "docs/guide.md", path: "src/a/old.ts" },
    ]);
    expect(closed.notes).toContainEqual(expect.stringContaining("docs/guide.md names src/a/old.ts"));
    expect(closed.notes.join("\n")).not.toContain("keep.ts");
  });

  test("lists at most 20 pairs and counts the rest; a commit that removes nothing reports none", async () => {
    const docs = Object.fromEntries(Array.from({ length: 23 }, (_, n) => [`docs/d${String(n).padStart(2, "0")}.md`, "src/a/gone.ts\n"]));
    seedBase({ "src/a/gone.ts": "export const gone = 1;\n", ...docs });
    const closed = await closeWith({ "src/a/gone.ts": null });
    expect(closed.staleDocs).toHaveLength(20);
    expect(closed.notes).toContainEqual(expect.stringContaining(", and 3 more."));

    const nothing = await closeWith({ "src/a/work.ts": "export const work = 1;\n" });
    expect(nothing.staleDocs).toEqual([]);
    expect(nothing.notes.join("\n")).not.toContain("still name a path");
  });
});

// task_close: a task closes only after the checks pass on its committed work, and how checks run.
// Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { taskClose, taskList, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { runCheck, runChecks } from "../../../../../src/engine/gates/checks.ts";
import { indexProject, writeSetting } from "../../../../../src/engine/index.ts";
import { graphDbPath } from "../../../../../src/engine/graph/index.ts";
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
} from "../../../../lib/tasks-fixtures.ts";
import { git } from "../../../../lib/git.ts";
import { allDone } from "../../../../lib/checklist.ts";

setDefaultTimeout(30_000);

useTaskProject();

describe("task_close", () => {
  test("refuses a dirty tree, then a tree with no new commit, and keeps the task open", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    writeFileSync(path.join(started.worktree, "stray.txt"), "not committed");
    const dirty = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, started.id), context()));
    expect(dirty.message).toContain("not committed");
    expect(dirty.message).toContain("stray.txt");

    rmSync(path.join(started.worktree, "stray.txt"));
    const noCommit = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, started.id), context()));
    expect(noCommit.message).toContain("no commit past the base commit");
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect(store.listCheckRuns(started.id)).toEqual([]);
  });

  test("refuses when no checks are set at all, never closing unchecked", async () => {
    writeSetting(store, HUMAN, "checks", []);
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    const error = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, started.id), context()));
    expect(error.message).toContain("no checks are set");
    expect(error.message).toContain("the planner sets the project's with settings_set, or the user sets checks in .tmb/config.toml");
    expect(error.message).not.toContain("onboard");
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect(store.listCheckRuns(started.id)).toEqual([]);
  });

  test("runs the project's checks then the task's in the worktree, and closes with the commit when all pass", async () => {
    writeSetting(store, HUMAN, "checks", ["pwd"]);
    const started = taskStart(store, PLANNER, spec({ checks: ["test -f src/a/work.ts"] }), context());
    const head = commitWork(started.worktree);

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(closed.checks.map((check) => [check.command, check.status, check.exitCode])).toEqual([
      ["pwd", "passed", 0],
      ["test -f src/a/work.ts", "passed", 0],
    ]);
    // The project folder is a real path, so pwd in the worktree prints the worktree's path as recorded.
    expect(closed.checks[0]!.outputTail.trim()).toBe(started.worktree);
    expect(store.getTask(started.id)).toMatchObject({ state: "done", commitSha: head });
    expect(closed.brief).toMatchObject({ state: "done", commitSha: head });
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

    const again = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, started.id), context()));
    expect(again.message).toContain("is done");
  });

  test("a failing check refuses with the command and its output tail, keeps the task open and records the run", async () => {
    writeSetting(store, HUMAN, "checks", ["echo first; echo boom-output >&2; exit 3", "echo never"]);
    const started = taskStart(store, PLANNER, spec(), context());
    const head = commitWork(started.worktree);

    const error = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, started.id), context()));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("`echo first; echo boom-output >&2; exit 3` exited 3");
    expect(error.message).toContain("boom-output");
    expect(error.message).toContain("stays in progress");
    expect(store.getTask(started.id)).toMatchObject({ state: "in_progress", commitSha: null });

    const [checkRun] = store.listCheckRuns(started.id);
    expect(checkRun).toMatchObject({ commitSha: head, result: "failed" });
    expect(checkRun!.endedAt).toBeString();
    expect(checkRun!.commands).toMatchObject([
      { command: "echo first; echo boom-output >&2; exit 3", status: "failed", exitCode: 3 },
      { command: "echo never", status: "not_run", exitCode: null, reason: expect.stringContaining("did not pass") },
    ]);

    writeSetting(store, HUMAN, "checks", ["true"]);
    await taskClose(store, PLANNER, { ...allDone(store, started.id), reason: "the worker ended without closing" }, context());
    expect(store.getTask(started.id)!.state).toBe("done");
    expect(store.listCheckRuns(started.id).map((run) => run.result)).toEqual(["failed", "passed"]);
  });

  test("the planner closes a worker's task only with a reason, kept as its note; the record signs every close", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    for (const reason of [undefined, "  "]) {
      const error = await asyncRefusal(() => taskClose(store, PLANNER, { ...allDone(store, started.id), ...(reason === undefined ? {} : { reason }) }, context()));
      expect(error.message).toContain(`the planner closes a worker's task only with a reason: pass reason, saying why you close task ${started.id}`);
    }
    expect(store.getTask(started.id)!.state).toBe("in_progress");

    await taskClose(store, PLANNER, { ...allDone(store, started.id), reason: "its worker ended without closing it" }, context());
    expect(store.history(started.id).find((event) => event.data.state === "done")).toMatchObject({ actor: PLANNER });
    expect(store.listComments(started.brief.issueId).at(-1)).toMatchObject({
      kind: "note",
      body: `The planner closed task ${started.id}: its worker ended without closing it`,
      createdBy: PLANNER,
    });

    // The worker closes its own task with nothing more, and the record names the worker.
    const other = taskStart(store, PLANNER, spec(), context());
    commitWork(other.worktree, "src/a/more.ts");
    await taskClose(store, WORKER, allDone(store, other.id), context());
    expect(store.history(other.id).find((event) => event.data.state === "done")).toMatchObject({ actor: WORKER });
  });

  test("a check past its time limit fails the close", async () => {
    writeSetting(store, HUMAN, "checks", ["sleep 5"]);
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    const error = await asyncRefusal(() => taskClose(store, WORKER, allDone(store, started.id), { projectDir: project, checkTimeoutMs: 200 }));
    expect(error.message).toContain("time limit");
    expect(store.listCheckRuns(started.id)[0]).toMatchObject({ result: "failed" });
  });

  test("refuses the reviewer and a task whose worktree is gone", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    expect((await asyncRefusal(() => OPERATIONS.task_close.run(store, REVIEWER, { id: started.id }, context()))).message).toContain("the reviewer may not close a task (task.close)");
    rmSync(started.worktree, { recursive: true, force: true });
    expect((await asyncRefusal(() => taskClose(store, WORKER, allDone(store, started.id), context()))).message).toContain("is missing");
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
    expect(error.message).toContain(`the user froze it at ${at}, because: the release is out`);
    expect(error.message).not.toContain(freezeId);
    expect(error.message).toContain("`tmb unfreeze`");
    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect(store.listCheckRuns(started.id)).toEqual([]);
    expect(git(project, "rev-parse", "feat/goal")).toBe(tip);

    store.liftFreeze(HUMAN, freezeId, new Date().toISOString());
    await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(store.getTask(started.id)).toMatchObject({ state: "done", commitSha: head });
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
  const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
  expect(store.getTask(started.id)!.state).toBe("done");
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

/** A library of two functions, a caller of both in another file, and a test of the caller. */
const LIBRARY = {
  "src/lib/price.ts": "export function price(n: number): number {\n  return n * 2;\n}\n\nexport function gone(): number {\n  return 1;\n}\n",
  "src/app/use.ts": 'import { gone, price } from "../lib/price.ts";\n\nexport function total(): number {\n  return price(3) + gone();\n}\n',
  "tests/unit/app/use.test.ts": 'import { total } from "../../../src/app/use.ts";\n\ntotal();\n',
};

/** Seeds `files` and indexes the code graph at them, as init does. */
async function seedIndexed(files: Record<string, string>): Promise<void> {
  seedBase(files);
  await indexProject(project, store, { rebuild: false });
}

describe("task_close reports the outside callers of the symbols the commit changed", () => {
  test("a changed and a removed symbol called from a file the commit did not change are listed with their caller files and covering tests", async () => {
    await seedIndexed(LIBRARY);
    const closed = await closeWith({ "src/lib/price.ts": "export function price(n: number): number {\n  return n * 3;\n}\n" }, { files: ["src/lib"] });
    expect(closed.callers).toEqual([
      { symbol: "price", kind: expect.any(String), path: "src/lib/price.ts", removed: false, callers: [{ path: "src/app/use.ts", tests: ["tests/unit/app/use.test.ts"] }], moreCallers: 0 },
      { symbol: "gone", kind: expect.any(String), path: "src/lib/price.ts", removed: true, callers: [{ path: "src/app/use.ts", tests: ["tests/unit/app/use.test.ts"] }], moreCallers: 0 },
    ]);
    const note = closed.notes.find((line) => line.includes("src/lib/price.ts#price"))!;
    expect(note).toContain("src/lib/price.ts#gone (removed), called from src/app/use.ts (tested by tests/unit/app/use.test.ts)");
    // The judgment is the reviewer's; the note never claims a break.
    expect(note).toContain("the reviewer judges");
    expect(note).toContain("cannot prove");
  });

  test("a caller the commit changed too is not listed, and a commit whose changes nothing outside calls reports an empty list", async () => {
    await seedIndexed(LIBRARY);
    const both = await closeWith(
      {
        "src/lib/price.ts": "export function price(n: number): number {\n  return n * 3;\n}\n",
        "src/app/use.ts": 'import { price } from "../lib/price.ts";\n\nexport function total(): number {\n  return price(3);\n}\n',
      },
      { files: ["src"] },
    );
    // The test file calls total, which the commit changed, so it is the one caller left outside it.
    expect(both.callers).toEqual([{ symbol: "total", kind: expect.any(String), path: "src/app/use.ts", removed: false, callers: [{ path: "tests/unit/app/use.test.ts", tests: [] }], moreCallers: 0 }]);

    const alone = await closeWith({ "src/lib/extra.ts": "export function extra(): number {\n  return 1;\n}\n" }, { files: ["src/lib"] });
    expect(alone.callers).toEqual([]);
    expect(alone.notes.join("\n")).not.toContain("call symbols");
    expect(alone.notes.join("\n")).not.toContain("could not tell");
  });

  test("lists at most 20 symbols and 5 caller files each, and counts the rest", async () => {
    const names = Array.from({ length: 23 }, (_, n) => `f${String(n).padStart(2, "0")}`);
    const library = (body: string) => names.map((name) => `export function ${name}(): number {\n  return ${body};\n}\n`).join("\n");
    const callerFiles = Object.fromEntries(
      Array.from({ length: 7 }, (_, n) => [`src/app/c${n}.ts`, `import { ${names.join(", ")} } from "../lib/many.ts";\n\nexport function use${n}(): number {\n  return ${names.map((name) => `${name}()`).join(" + ")};\n}\n`]),
    );
    await seedIndexed({ "src/lib/many.ts": library("1"), ...callerFiles });
    const closed = await closeWith({ "src/lib/many.ts": library("2") }, { files: ["src/lib"] });
    expect(closed.callers).toHaveLength(20);
    for (const entry of closed.callers!) {
      expect(entry.callers.map((caller) => caller.path)).toEqual(["src/app/c0.ts", "src/app/c1.ts", "src/app/c2.ts", "src/app/c3.ts", "src/app/c4.ts"]);
      expect(entry.moreCallers).toBe(2);
    }
    const note = closed.notes.find((line) => line.includes("call symbols"))!;
    expect(note).toContain(", and 2 more files");
    expect(note).toEndWith("; and 3 more symbols.");
  });

  test("a repo with no graph index reports that it could not tell and why, and the close still closes", async () => {
    seedBase(LIBRARY);
    const closed = await closeWith({ "src/lib/price.ts": "export function price(n: number): number {\n  return n * 3;\n}\n" }, { files: ["src/lib"] });
    expect(closed.callers).toBeNull();
    expect(closed.notes).toContainEqual(expect.stringMatching(/^The close could not tell which files outside the commit call the symbols it changed or removed: This project has no code graph, and nothing is building it\./));
  });

  test("a change in a language the graph does not read reports that it could not tell, naming the file and its language", async () => {
    await seedIndexed({ "lib/thing.rb": "def thing; end\n" });
    const closed = await closeWith({ "lib/thing.rb": "def thing; 1; end\n" }, { files: ["lib"] });
    expect(closed.callers).toBeNull();
    expect(closed.notes).toContainEqual(expect.stringContaining("could not tell which files outside the commit call the symbols it changed or removed: the code graph does not read the language of lib/thing.rb (Ruby)"));
  });

  test("a graph that cannot be read never refuses the close: it reports why", async () => {
    await seedIndexed(LIBRARY);
    const file = graphDbPath(project);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
    writeFileSync(file, "this is not a database, but long enough to have a header that sqlite reads and refuses\n".repeat(20));
    const closed = await closeWith({ "src/lib/price.ts": "export function price(n: number): number {\n  return n * 3;\n}\n" }, { files: ["src/lib"] });
    expect(closed.callers).toBeNull();
    expect(closed.notes).toContainEqual(expect.stringContaining("could not tell which files outside the commit call the symbols it changed or removed: the code graph could not be read: "));
  });
});

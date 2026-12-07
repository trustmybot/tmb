// The close's two reports that split test files from other files, the untouched changelog and the
// existing tests changed, read the code graph's "tests" area: its include and exclude patterns hold
// at close as in the graph's lookups. With no graph, or one that cannot be read, the built-in rule.
// Runs against a real git repository and an indexed code graph.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { testFilesAtClose } from "../../../../../src/engine/tools/handlers/close-reports.ts";
import { indexProject } from "../../../../../src/engine/index.ts";
import { graphDbPath, openGraphDb, TESTS_AREA, upsertArea } from "../../../../../src/engine/graph/index.ts";
import { FEATURE, PLANNER, WORKER, context, project, spec, store, useTaskProject } from "./tasks-fixtures.ts";
import { git } from "../../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

/** A production file, a test folder the built-in rule misses, and files the built-in rule calls tests. */
const BASE = {
  "CHANGELOG.md": "# Changes\n",
  "src/app/use.ts": "export function total(): number {\n  return 3;\n}\n",
  "checks/cases.ts": "export const first = 1;\nexport const second = 2;\n",
  "tests/unit/keep.test.ts": "export const kept = 1;\nexport const also = 2;\n",
  "tests/unit/other.test.ts": "export const other = 1;\n",
};

/** Commits BASE on main and moves the feature branch to it. */
function seedBase(): void {
  for (const [file, text] of Object.entries(BASE)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-f", ".");
  git(project, "commit", "-q", "-m", "seed");
  git(project, "branch", "-f", FEATURE, "main");
}

/** Seeds BASE, indexes the graph, and writes the "tests" area's patterns. */
async function seedWithTestsArea(include: string[], exclude: string[]): Promise<void> {
  seedBase();
  await indexProject(project, store, { rebuild: false });
  const db = openGraphDb(project);
  try {
    const result = upsertArea(db, PLANNER, { name: TESTS_AREA, purpose: "the tests", include, exclude }, git(project, "rev-parse", "HEAD").trim());
    if ("reason" in result) throw new Error(result.reason);
  } finally {
    db.close();
  }
}

/** Starts a task, writes `change` in its worktree, commits and closes it. */
async function closeWith(change: Record<string, string>) {
  const started = taskStart(store, PLANNER, spec(), context());
  for (const [file, text] of Object.entries(change)) writeFileSync(path.join(started.worktree, file), text);
  git(started.worktree, "add", "-A");
  git(started.worktree, "commit", "-q", "-m", "change");
  const closed = await taskClose(store, WORKER, { id: started.id }, context());
  expect(store.getTask(started.id)!.state).toBe("done");
  return closed;
}

const PRODUCTION_CHANGE = { "src/app/use.ts": "export function total(): number {\n  return 4;\n}\n" };
const CASES_LINE_DELETED = { "checks/cases.ts": "export const first = 1;\n" };
const CASES_LINE_ADDED = { "checks/cases.ts": `${BASE["checks/cases.ts"]}export const third = 3;\n` };
const KEEP_LINE_DELETED = { "tests/unit/keep.test.ts": "export const kept = 1;\n" };

describe("an include pattern on the tests area makes a folder the built-in rule misses count as tests at close", () => {
  test("a change only in that folder is not reported for an untouched changelog", async () => {
    await seedWithTestsArea(["checks/**"], []);
    const closed = await closeWith(CASES_LINE_ADDED);
    expect(closed.changelogUntouched).toBe(false);
    expect(closed.notes.join("\n")).not.toContain("changelog");
  });

  test("deleted lines in an existing file there are reported as changed tests along with a production change", async () => {
    await seedWithTestsArea(["checks/**"], []);
    const closed = await closeWith({ ...CASES_LINE_DELETED, ...PRODUCTION_CHANGE });
    expect(closed.testsChanged).toEqual(["checks/cases.ts"]);
    expect(closed.notes).toContain("The commit changed code and also changed lines its existing tests already had, for the reviewer to judge against the spec: checks/cases.ts.");
  });
});

describe("an exclude pattern on the tests area makes a file the built-in rule matches count as a non-test at close", () => {
  test("a change only to that file is reported for an untouched changelog", async () => {
    await seedWithTestsArea([], ["tests/unit/keep.test.ts"]);
    const closed = await closeWith(KEEP_LINE_DELETED);
    expect(closed.changelogUntouched).toBe(true);
  });

  test("its deleted lines are not changed tests, and changing it is the code change beside a test's", async () => {
    await seedWithTestsArea(["checks/**"], ["tests/unit/keep.test.ts"]);
    const closed = await closeWith({ ...KEEP_LINE_DELETED, ...CASES_LINE_DELETED });
    expect(closed.testsChanged).toEqual(["checks/cases.ts"]);
  });
});

describe("with no graph, or one that cannot be read, the built-in rule as before", () => {
  test("no graph database: the folder is not tests and the built-in test file is", async () => {
    seedBase();
    expect(await closeWith(CASES_LINE_ADDED)).toMatchObject({ changelogUntouched: true });
    const keep = await closeWith({ ...KEEP_LINE_DELETED, ...PRODUCTION_CHANGE });
    expect(keep.testsChanged).toEqual(["tests/unit/keep.test.ts"]);
    // The second close folded into the feature branch, so the next task starts from its keep.test.ts.
    const onlyTests = await closeWith({ "tests/unit/keep.test.ts": "" });
    expect(onlyTests.changelogUntouched).toBe(false);
    expect(onlyTests.testsChanged).toEqual([]);
  });

  test("a graph that cannot be read does not fail the close and answers by the built-in rule", async () => {
    await seedWithTestsArea(["checks/**"], ["tests/unit/keep.test.ts"]);
    const file = graphDbPath(project);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
    writeFileSync(file, "this is not a database, but long enough to have a header that sqlite reads and refuses\n".repeat(20));
    const closed = await closeWith({ ...KEEP_LINE_DELETED, ...CASES_LINE_DELETED });
    expect(closed.testsChanged).toEqual(["tests/unit/keep.test.ts"]);
    expect(closed.changelogUntouched).toBe(true);
  });

  test("testFilesAtClose falls back to the built-in rule without a graph and never makes one", () => {
    const tests = testFilesAtClose({ projectDir: project, repo: null }, ["src/app/use.ts", "tests/unit/keep.test.ts", "checks/cases.ts"]);
    expect([...tests]).toEqual(["tests/unit/keep.test.ts"]);
    expect(existsSync(graphDbPath(project))).toBe(false);
  });
});

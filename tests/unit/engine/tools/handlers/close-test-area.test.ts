// The close's two reports that split test files from other files, the untouched changelog and the
// existing tests changed, read the code graph's "tests" area: its include and exclude patterns hold
// at close as in the graph's lookups. With no graph, or one that cannot be read, the built-in rule.
// Runs against a real git repository and an indexed code graph.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featureStart, issueCreate, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { projectInWorktree } from "../../../../../src/engine/tools/handlers/task-brief.ts";
import { testFilesAtClose } from "../../../../../src/engine/tools/handlers/close-reports.ts";
import { graphActor } from "../../../../../src/engine/tools/handlers/graph-view.ts";
import { indexProject, writeSetting } from "../../../../../src/engine/index.ts";
import { graphDbPath, openGraphDb, READ_ONLY_BUSY_TIMEOUT_MS, TESTS_AREA, upsertArea } from "../../../../../src/engine/graph/index.ts";
import { repoOfRow } from "../../../../../src/engine/workspace/index.ts";
import type { Store } from "../../../../../src/engine/record/index.ts";
import { FEATURE, HUMAN, PLANNER, WORKER, context, project, spec, store, useTaskProject } from "./tasks-fixtures.ts";
import { git } from "../../../../lib/git.ts";
import { holdLocked } from "../../../../lib/locked-writer.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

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
    const result = upsertArea(db, graphActor(PLANNER), { name: TESTS_AREA, purpose: "the tests", include, exclude }, git(project, "rev-parse", "HEAD").trim());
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

/**
 * The graph's schema version and each layer's extractor, read outside the graph's openers. Opened
 * read-write without creating and kept query-only: a read-only open fails on a WAL file without its -wal and -shm.
 */
function graphState(file: string): { version: number; extractors: number[] } {
  const db = new Database(file, { readwrite: true, create: false });
  try {
    db.run("PRAGMA query_only = ON");
    const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
    const extractors = (db.query("SELECT extractor FROM layers ORDER BY layer").all() as { extractor: number }[]).map((row) => row.extractor);
    return { version, extractors };
  } finally {
    db.close();
  }
}

/**
 * Removes the graph file's -wal and -shm files once every connection to it is closed, as SQLite does
 * itself at the last close unless persistent WAL is on (macOS's system SQLite keeps them, others do not).
 */
function dropWalFiles(file: string): void {
  // A closed connection whose statements are not yet finalized stays open until collected.
  Bun.gc(true);
  for (const suffix of ["-wal", "-shm"]) rmSync(file + suffix, { force: true });
  expect(existsSync(`${file}-wal`) || existsSync(`${file}-shm`)).toBe(false);
}

const AREA_PATHS = ["src/app/use.ts", "tests/unit/keep.test.ts", "checks/cases.ts"];

describe("a current WAL-mode graph whose -wal and -shm files are absent", () => {
  test("testFilesAtClose follows the tests area's include and exclude patterns", async () => {
    await seedWithTestsArea(["checks/**"], ["tests/unit/keep.test.ts"]);
    const file = graphDbPath(project);
    dropWalFiles(file);
    expect([...testFilesAtClose({ projectDir: project, repo: null }, AREA_PATHS)]).toEqual(["checks/cases.ts"]);
    dropWalFiles(file);
  });
});

describe("a graph the close cannot read without waiting or writing answers by the built-in rule", () => {
  test("a graph of an older schema is left unchanged, not upgraded, and the built-in rule answers", async () => {
    await seedWithTestsArea(["checks/**"], ["tests/unit/keep.test.ts"]);
    const file = graphDbPath(project);
    const writer = new Database(file);
    writer.run(`PRAGMA user_version = ${graphState(file).version - 1}`);
    writer.close();
    const before = graphState(file);
    dropWalFiles(file);
    expect([...testFilesAtClose({ projectDir: project, repo: null }, AREA_PATHS)]).toEqual(["tests/unit/keep.test.ts"]);
    expect(graphState(file)).toEqual(before);
  });

  test("a graph another writer holds locked answers by the built-in rule within the short wait, not the 30-second busy timeout", async () => {
    // Made without indexing: an exclusive lock needs no other connection to the file still open.
    const db = openGraphDb(project);
    db.run("UPDATE areas SET include = ?, exclude = ? WHERE builtin = 1", [JSON.stringify(["checks/**"]), JSON.stringify(["tests/unit/keep.test.ts"])]);
    db.close();
    expect([...testFilesAtClose({ projectDir: project, repo: null }, AREA_PATHS)].sort()).toEqual(["checks/cases.ts"]);
    // As on a system whose SQLite deletes them at the last close: absent before the lock is taken.
    dropWalFiles(graphDbPath(project));
    const writer = await holdLocked(graphDbPath(project), ["PRAGMA locking_mode = EXCLUSIVE", "BEGIN EXCLUSIVE", "UPDATE areas SET purpose = 'held' WHERE builtin = 1"]);
    try {
      const started = Date.now();
      const tests = testFilesAtClose({ projectDir: project, repo: null }, AREA_PATHS);
      const elapsed = Date.now() - started;
      expect([...tests]).toEqual(["tests/unit/keep.test.ts"]);
      expect(elapsed).toBeLessThan(READ_ONLY_BUSY_TIMEOUT_MS + 5_000);
    } finally {
      await writer.release();
    }
  });
});

/** Writes BASE's files, the changelog left out when `changelog` is false, under `dir`. */
function seedFiles(dir: string, changelog = true): void {
  for (const [file, text] of Object.entries(BASE)) {
    if (!changelog && file === "CHANGELOG.md") continue;
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
}

/** A fresh git repo at `dir` on main, with an identity for the close's own commits. */
function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
}

/** Sets the "tests" area of an indexed graph to the patterns given. */
function setTestsArea(projectDir: string, repo: string | null, repoDir: string, include: string[], exclude: string[]): void {
  const db = openGraphDb(projectDir, repo);
  try {
    const result = upsertArea(db, graphActor(PLANNER), { name: TESTS_AREA, purpose: "the tests", include, exclude }, git(repoDir, "rev-parse", "HEAD").trim());
    if ("reason" in result) throw new Error(result.reason);
  } finally {
    db.close();
  }
}

/** Starts a task in `own`, writes `change` in its project folder, commits and closes it. */
async function closeIn(own: Store, projectDir: string, fields: Record<string, unknown>, change: Record<string, string>) {
  const issue = issueCreate(own, HUMAN, { title: "The goal" }).id;
  const started = taskStart(own, PLANNER, spec({ issue_id: issue, ...fields }), { projectDir });
  const task = own.getTask(started.id)!;
  const repo = repoOfRow(own, projectDir, task);
  const folder = projectInWorktree(task, repo.dir);
  for (const [file, text] of Object.entries(change)) writeFileSync(path.join(folder, file), text);
  git(started.worktree, "add", "-A");
  git(started.worktree, "commit", "-q", "-m", "change");
  const closed = await taskClose(own, WORKER, { id: started.id }, { projectDir });
  expect(own.getTask(started.id)!.state).toBe("done");
  return closed;
}

describe("both close reports follow the tests area beyond a single repo at the project's root", () => {
  let scratch: string;
  beforeEach(() => {
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-close-area-")));
  });
  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  test("in a workspace with several repos, the named repo's graph decides, not another repo's", async () => {
    for (const name of ["api", "web"]) {
      const repoDir = path.join(scratch, name);
      initRepo(repoDir);
      seedFiles(repoDir);
      git(repoDir, "add", "-f", ".");
      git(repoDir, "commit", "-q", "-m", "seed");
    }
    const opened = openCopiedProjectStore(scratch);
    if (!opened.ok) throw opened.error;
    const own = opened.store;
    try {
      writeSetting(own, HUMAN, "repos", { api: { base_branch: "main", checks: ["echo api check"] }, web: { base_branch: "main", checks: ["echo web check"] } });
      writeSetting(own, HUMAN, "branching_strategy", "feature-branch");
      for (const name of ["api", "web"]) {
        await indexProject(scratch, own, { rebuild: false, repo: repoOfRow(own, scratch, { repo: name }) });
      }
      // api's graph counts checks/ as tests and keep.test.ts as not; web's says the opposite.
      setTestsArea(scratch, "api", path.join(scratch, "api"), ["checks/**"], ["tests/unit/keep.test.ts"]);
      setTestsArea(scratch, "web", path.join(scratch, "web"), [], ["checks/**"]);
      featureStart(own, HUMAN, { name: FEATURE, repo: "api" }, { projectDir: scratch });

      const changelog = await closeIn(own, scratch, { repo: "api" }, CASES_LINE_ADDED);
      expect(changelog.changelogUntouched).toBe(false);
      const changed = await closeIn(own, scratch, { repo: "api" }, { ...KEEP_LINE_DELETED, ...CASES_LINE_DELETED });
      expect(changed.testsChanged).toEqual(["checks/cases.ts"]);
      expect(changed.changelogUntouched).toBe(true);
    } finally {
      own.close();
    }
  });

  test("in a project in a subfolder of its repo, paths are made relative to the project before they are matched", async () => {
    initRepo(scratch);
    const projectDir = path.join(scratch, "app");
    // The changelog report looks at the repo's root, the project's files sit below it.
    seedFiles(projectDir, false);
    writeFileSync(path.join(scratch, "CHANGELOG.md"), BASE["CHANGELOG.md"]);
    writeFileSync(path.join(projectDir, ".gitignore"), ".tmb/\n");
    git(scratch, "add", "-f", ".");
    git(scratch, "commit", "-q", "-m", "seed");
    const opened = openCopiedProjectStore(projectDir);
    if (!opened.ok) throw opened.error;
    const own = opened.store;
    try {
      writeSetting(own, HUMAN, "base_branch", "main");
      writeSetting(own, HUMAN, "branching_strategy", "feature-branch");
      writeSetting(own, HUMAN, "checks", ["echo project check"]);
      await indexProject(projectDir, own, { rebuild: false });
      setTestsArea(projectDir, null, scratch, ["checks/**"], ["tests/unit/keep.test.ts"]);
      featureStart(own, HUMAN, { name: FEATURE }, { projectDir });

      const changelog = await closeIn(own, projectDir, {}, CASES_LINE_ADDED);
      expect(changelog.changelogUntouched).toBe(false);
      const changed = await closeIn(own, projectDir, {}, { ...KEEP_LINE_DELETED, ...CASES_LINE_DELETED });
      expect(changed.testsChanged).toEqual(["checks/cases.ts"]);
      expect(changed.changelogUntouched).toBe(true);
    } finally {
      own.close();
    }
  });
});

// The read-only opener of a code graph file: it never makes the file, never changes its journal mode,
// never upgrades its schema, and waits at most a short, named time on another's lock.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { graphDbPath, openGraphDb, openGraphDbReadOnly, READ_ONLY_BUSY_TIMEOUT_MS } from "../../../../src/engine/graph/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-graph-ro-")));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Makes a current graph file, the project's or a repo's, and returns its schema version. */
function currentGraph(repo: string | null = null): number {
  const db = openGraphDb(dir, repo);
  try {
    return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  } finally {
    db.close();
  }
}

/** Runs `use` on a plain read-write connection to the graph file, outside the graph's openers. */
function raw<T>(repo: string | null, use: (db: Database) => T): T {
  const db = new Database(graphDbPath(dir, repo));
  try {
    return use(db);
  } finally {
    db.close();
  }
}

const versionOf = (repo: string | null = null) => raw(repo, (db) => (db.query("PRAGMA user_version").get() as { user_version: number }).user_version);

describe("openGraphDbReadOnly", () => {
  test("reads a current graph, the project's or a named repo's, and refuses to write", () => {
    currentGraph();
    currentGraph("api");
    for (const repo of [null, "api"]) {
      const db = openGraphDbReadOnly(dir, repo);
      try {
        expect(db.query("SELECT name FROM areas WHERE builtin = 1").get()).toEqual({ name: "tests" });
        expect(() => db.run("DELETE FROM areas")).toThrow(/readonly/);
      } finally {
        db.close();
      }
    }
  });

  test("refuses a missing file and never makes it, nor its folder", () => {
    expect(() => openGraphDbReadOnly(dir)).toThrow(`no code graph at ${graphDbPath(dir)}`);
    expect(() => openGraphDbReadOnly(dir, "api")).toThrow(`no code graph at ${graphDbPath(dir, "api")}`);
    expect(existsSync(path.dirname(graphDbPath(dir)))).toBe(false);
  });

  test("refuses a graph of an older schema and leaves it as it was, not upgraded", () => {
    const current = currentGraph();
    raw(null, (db) => db.run(`PRAGMA user_version = ${current - 1}`));
    expect(() => openGraphDbReadOnly(dir)).toThrow(`has schema ${current - 1}, not ${current}`);
    expect(versionOf()).toBe(current - 1);
  });

  test("refuses a graph of a newer schema", () => {
    const current = currentGraph();
    raw(null, (db) => db.run(`PRAGMA user_version = ${current + 1}`));
    expect(() => openGraphDbReadOnly(dir)).toThrow(`has schema ${current + 1}, not ${current}`);
    expect(versionOf()).toBe(current + 1);
  });

  test("leaves the file's journal mode as it found it", () => {
    currentGraph();
    raw(null, (db) => db.run("PRAGMA journal_mode = DELETE"));
    const db = openGraphDbReadOnly(dir);
    db.close();
    expect(raw(null, (check) => check.query("PRAGMA journal_mode").get())).toEqual({ journal_mode: "delete" });
  });

  test("refuses a file that is not a database", () => {
    const file = graphDbPath(dir);
    currentGraph();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
    writeFileSync(file, "not a database, long enough for sqlite to read a header and refuse it\n".repeat(20));
    expect(() => openGraphDbReadOnly(dir)).toThrow();
  });

  test("gives up on a graph another writer holds locked within the short wait, well under the busy timeout", () => {
    currentGraph();
    const writer = new Database(graphDbPath(dir));
    try {
      // In WAL mode only an exclusive locking mode keeps readers out, as a writer mid-upgrade can.
      writer.run("PRAGMA locking_mode = EXCLUSIVE");
      writer.run("BEGIN EXCLUSIVE");
      writer.run("UPDATE areas SET purpose = 'held' WHERE builtin = 1");
      const started = Date.now();
      expect(() => openGraphDbReadOnly(dir)).toThrow(/locked/);
      const elapsed = Date.now() - started;
      expect(READ_ONLY_BUSY_TIMEOUT_MS).toBeLessThan(5_000);
      expect(elapsed).toBeLessThan(READ_ONLY_BUSY_TIMEOUT_MS + 5_000);
    } finally {
      writer.run("ROLLBACK");
      writer.close();
    }
  });
});

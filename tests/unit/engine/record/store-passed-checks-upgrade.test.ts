// Schema version 57: a record keeps the passed checks of pull requests, and a failed check's workflow. A version-56 record opens upgraded equal to a fresh one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradePassedChecksToV56, expectRebuildEqual, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;

test("a v56 record upgraded equals a fresh one, in its rows, its events and its schema, a held failure with no workflow included", () => {
  const current = openTestStore();
  const pullRequest = current.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/o/r/pull/1", repo_id: current.mirror.repoId(SYNCER, "."), state: "open", remote: "github.com/o/r", remote_id: "P1" });
  current.recordFailedChecks(SYNCER, pullRequest, [{ remoteId: "CR1", name: "test", headCommit: "aaa1111", conclusion: "failure", endedAt: "2026-12-21T10:00:00Z", url: null }]);
  current.close();
  const schema = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name IN ('passed_checks', 'failed_checks') ORDER BY name").all();
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all(), schema: schema(db) });
  const fresh = peek(read);
  const db = new Database(dbPath);
  try {
    downgradePassedChecksToV56(db);
    expect(schema(db)).not.toEqual(fresh.schema);
    db.run("PRAGMA user_version = 56");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  expect(fresh.rows.passed_checks).toEqual([]);
  expect(fresh.rows.failed_checks).toMatchObject([{ remote_id: "CR1", workflow: null }]);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
});

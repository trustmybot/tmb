// Schema version 55: a record keeps each repo's labels. A version-54 record opens upgraded equal to a fresh one, with no label
// read, its items' name lists as they were and no list of the remote due to be read again.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { emptySyncRow, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeLabelsToV54, EVENTS_SQL, expectRebuildEqual, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = "github.com/o/r";

test("a v54 record opens equal to a fresh one, then takes labels a rebuild gives back", () => {
  const current = openTestStore();
  const repoId = current.mirror.repoId(SYNCER, ".");
  current.mirror.createMirrored(SYNCER, "issue", { title: "One", body: "", labels: ["bug"], remote: REMOTE, remote_id: "I1" });
  current.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/2`, repo_id: repoId, state: "open", labels: ["bug"], remote: REMOTE, remote_id: "P2" });
  current.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "issues"), tag: "t", since: "2026-12-23T00:00:00Z", fullPassAt: "2026-12-23T00:00:00Z" });
  const synced = current.mirror.syncRows();
  current.close();
  const shape = (db: Database) => db.query("SELECT name, sql FROM sqlite_master ORDER BY name").all();
  const fresh = peek((db) => ({ rows: snapshot(db), events: db.query(EVENTS_SQL).all(), shape: shape(db) }));
  expect(fresh.rows.labels).toEqual([]);

  const db = new Database(dbPath);
  try {
    downgradeLabelsToV54(db);
    db.run("PRAGMA user_version = 54");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  const upgraded = (store = result.store);
  peek((now) => {
    expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect({ rows: snapshot(now), events: now.query(EVENTS_SQL).all(), shape: shape(now) }).toEqual(fresh);
  });
  expect(upgraded.mirror.syncRows()).toEqual(synced);

  upgraded.labels.recordLabels(SYNCER, repoId, upgraded.mirror.remoteOf(SYNCER, REMOTE), [{ remoteId: "LA_1", name: "bug", color: "d73a4a", description: "Broken" }]);
  expect(peek((now) => now.query("SELECT name, color, description FROM labels").all())).toEqual([{ name: "bug", color: "d73a4a", description: "Broken" }]);
  expectRebuildEqual(upgraded);
});

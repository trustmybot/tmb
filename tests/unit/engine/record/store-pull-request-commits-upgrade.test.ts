// Schema version 54: a record keeps the commits of pull requests. A version-53 record opens upgraded equal to a fresh one, with no
// commit read, and a pull request it holds is put on the list of what the `github-fields` backfill owes when that list was made before.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { emptySyncRow, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeCommitsToV53, EVENTS_SQL, expectRebuildEqual, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = "github.com/o/r";
const LIST = "backfill_github_fields";
const owes = (kind: string, remoteId: string) => ({ kind, remoteId, close: false });

/** A version-53 record of three pull requests, the last gone from its remote, whose backfill row is as given; opened again, upgraded. */
function upgraded(row: { fullPassAt: string | null; resume: string | null } | null): { resume: string | null; fullPassAt: string | null } | undefined {
  const current = openTestStore();
  for (const n of [1, 2, 3]) {
    current.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${n}`, repo_id: current.mirror.repoId(SYNCER, "."), state: "open", commit_count: 2, remote: REMOTE, remote_id: `P${n}`, ...(n === 3 ? { remote_gone_at: "2026-12-23T00:00:00Z" } : {}) });
  }
  if (row !== null) current.mirror.putSyncRow({ ...emptySyncRow(REMOTE, LIST), ...row });
  current.close();
  const fresh = peek(snapshot);
  const events = peek((db) => db.query(EVENTS_SQL).all());
  const db = new Database(dbPath);
  try {
    downgradeCommitsToV53(db);
    db.run("PRAGMA user_version = 53");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  peek((now) => {
    expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(snapshot(now)).toEqual(fresh);
    expect(now.query(EVENTS_SQL).all()).toEqual(events);
    expect(now.query("SELECT DISTINCT commits_cut FROM pull_requests").all()).toEqual([{ commits_cut: null }]);
  });
  expectRebuildEqual(store);
  return store.mirror.syncRows(REMOTE).find((each) => each.list === LIST);
}

test("a v53 record that never listed what it owes equals a fresh one, and is left for the first poll to list", () => {
  expect(upgraded(null)).toBeUndefined();
});

test("one that listed them owes each pull request it still holds, once, after those it already owed", () => {
  const at = "2026-12-23T00:00:00.000Z";
  const row = upgraded({ fullPassAt: at, resume: JSON.stringify([owes("issue", "I1"), owes("pull_request", "P1")]) })!;
  expect(row.fullPassAt).toBe(at);
  expect(JSON.parse(row.resume!)).toEqual([owes("issue", "I1"), owes("pull_request", "P1"), owes("pull_request", "P2")]);
});

test("one that had read all it owed owes the pull requests again, the newest first", () => {
  expect(JSON.parse(upgraded({ fullPassAt: "2026-12-23T00:00:00.000Z", resume: null })!.resume!)).toEqual([owes("pull_request", "P2"), owes("pull_request", "P1")]);
});

// Schema version 51: issues, comments and pull requests keep whose decision their remote post says it
// is, in the nullable `decided_by` and `agent_family`. A record of the version before opens upgraded,
// with every row and event kept and each column NULL.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { atV52, NO_COMMITS, NO_LABELS, HUMAN, UNREAD_ATTRIBUTION, dbPath, downgradeAttributionToV50, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = "github.com/o/r";
const TABLES = [["issue", "issues"], ["comment", "comments"], ["pull_request", "pull_requests"]] as const;

test("a record of the version before opens upgraded with its rows and events intact, each new column NULL, and a rebuild gives the same rows", () => {
  const current = openTestStore();
  const issueId = current.createIssue(HUMAN, { title: "t" });
  current.appendComment(HUMAN, { issueId, kind: "note", body: "a note" });
  current.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/o/r/pull/2", repo_id: current.mirror.repoId(SYNCER, "."), state: "open", remote: REMOTE, remote_id: "P2" });
  current.close();
  const db = new Database(dbPath);
  try {
    downgradeAttributionToV50(db);
    db.run("PRAGMA user_version = 50");
  } finally {
    db.close();
  }
  const read = (each: Database) => ({ rows: snapshot(each), events: each.query("SELECT * FROM events ORDER BY id").all() });
  const before = peek(read);

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  const s = (store = result.store);
  const unread = Object.fromEntries(TABLES.map(([kind, table]) => [table, atV52(kind, before.rows[table]!).map((row) => ({ ...row, ...UNREAD_ATTRIBUTION }))]));
  peek((now) => expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION }));
  expect(peek(read)).toEqual({ rows: { ...before.rows, pull_request_reviews: [], ...NO_COMMITS, ...NO_LABELS, ...unread }, events: before.events });
  const upgraded = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(upgraded);
});

// Schema version 64: an issue, a pull request and a comment keep which of the account's teams their text mentioned. A version-63 record opens upgraded equal to a fresh one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeMentionedTeamsToV63, expectRebuildEqual, HUMAN, openTestStore, peek, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = { remote: "github.com/octo/r", remote_updated_at: "2026-12-21T10:00:00Z", remote_gone_at: null };
const TABLES = ["issues", "pull_requests", "comments"] as const;

/** A record with a local issue and note, and a mirrored issue, pull request, comment and review comment, two of them marked, as a record of version 63 holds them. */
function seed(current: Store): void {
  const repoId = current.mirror.repoId(SYNCER, ".");
  const local = current.createIssue(HUMAN, { title: "Local", body: "" });
  current.appendComment(HUMAN, { issueId: local, kind: "note", body: "a note" });
  const issue = current.mirror.createMirrored(SYNCER, "issue", { title: "Remote", body: "hey @bob and @octo/core", mentioned: true, state: "open", repo_id: repoId, remote_url: "https://github.com/octo/r/issues/1", remote_id: "I1", ...REMOTE });
  const pullRequest = current.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/octo/r/pull/2", repo_id: repoId, state: "open", requested_teams: ["core"], remote_id: "P2", ...REMOTE });
  current.mirror.createMirrored(SYNCER, "comment", { issue_id: issue, kind: "comment", body: "cc @bob", mentioned: true, remote_author: "ann", remote_id: "C1", ...REMOTE });
  current.mirror.createMirrored(SYNCER, "comment", { pull_request_id: pullRequest, kind: "comment", body: "@octo/core on a line", remote_author: "ann", review_comment: true, remote_id: "RC1", ...REMOTE });
}

test("a v63 record upgraded equals a fresh one, in its rows, its events and its schema, with mentioned_teams NULL on every old row and each mark kept", () => {
  const current = openTestStore();
  seed(current);
  current.close();
  const schema = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name IN ('issues', 'pull_requests', 'comments') ORDER BY name").all();
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all(), schema: schema(db) });
  const fresh = peek(read);
  const db = new Database(dbPath);
  try {
    downgradeMentionedTeamsToV63(db);
    expect(schema(db)).not.toEqual(fresh.schema);
    db.run("PRAGMA user_version = 63");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  // The step scans no text: a row whose text names a team stays NULL until the syncer next folds its item.
  for (const table of TABLES) {
    const rows = fresh.rows[table] as { mentioned_teams: string | null }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.mentioned_teams === null)).toBe(true);
  }
  expect(peek((now) => now.query("SELECT remote_id FROM comments WHERE mentioned = 1").all())).toEqual([{ remote_id: "C1" }]);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
});

test("the teams the syncer's event set are back after a rebuild from the events, on each of the three kinds", () => {
  store = openTestStore();
  seed(store);
  for (const [kind, remoteId] of [["issue", "I1"], ["pull_request", "P2"], ["comment", "RC1"]] as const) {
    store.mirror.updateMirrored(SYNCER, kind, store.mirror.findMirrored(kind, remoteId)!.id, { mentioned_teams: ["core", "plugin"] });
  }
  const teams = () => peek((db) => TABLES.map((table) => db.query(`SELECT remote_id, mentioned_teams FROM ${table} WHERE remote_id IS NOT NULL ORDER BY remote_id`).all()));
  const both = '["core","plugin"]';
  expect(teams()).toEqual([[{ remote_id: "I1", mentioned_teams: both }], [{ remote_id: "P2", mentioned_teams: both }], [{ remote_id: "C1", mentioned_teams: null }, { remote_id: "RC1", mentioned_teams: both }]]);
  expectRebuildEqual(store);
});

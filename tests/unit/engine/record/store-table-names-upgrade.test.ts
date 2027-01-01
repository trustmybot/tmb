// Schema version 32: `discussions` becomes `comments` and `guard_decisions` becomes `gate_decisions`.
// A version-31 record holding rows in both old tables opens upgraded with the same rows under the new
// names, keeps its events as written, and a rebuild from them gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Actor, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { currentRecordKind, storedRecordKinds } from "../../../../src/engine/record/projections.ts";
import { atV52, HUMAN, PLANNER, WORKER, dbPath, downgradeTableNamesToV31, openTestStore, peek, snapshot, useStoreFixture, publishedByOlderTmb, EVENTS_SQL, UNREAD_ATTRIBUTION } from "../../../lib/store-fixtures.ts";
import { gateDecisionsOf, writeOlderGateDecision } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/acme/web";
const COMMENT_URL = "https://github.com/acme/web/issues/3#issuecomment-11";

type Written = { issueId: string; note: string; decision: string; mirrored: string; pullRequestId: string; onPullRequest: string };

/** Writes a record at the current version holding every comment kind, a pull request's comment, and gate decisions asked, allowed and denied. */
function writeRecord(s: Store): Written {
  const issueId = s.createIssue(HUMAN, { title: "rename the tables", body: "the widget words" });
  publishedByOlderTmb(s, "issue", issueId, { remote: REMOTE, remoteId: "I_3", remoteUrl: "https://github.com/acme/web/issues/3" });
  const note = s.appendComment(PLANNER, { issueId, kind: "note", body: "a widget note" });
  publishedByOlderTmb(s, "comment", note, { remote: REMOTE, remoteId: "IC_11", remoteUrl: COMMENT_URL });
  const decision = s.appendComment(HUMAN, { issueId, kind: "decision", body: "adopt all" });
  const mirrored = s.mirror.createMirrored(SYNCER, "comment", { issue_id: issueId, kind: "comment", body: "first words", remote_author: "octocat", remote: REMOTE, remote_id: "IC_12" });
  s.mirror.updateMirrored(SYNCER, "comment", mirrored, { body: "edited widget words", updated_at: "2026-12-01T00:00:00.000Z" });
  const repoId = s.registerRepo(HUMAN, null);
  const pullRequestId = s.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/7`, repo_id: repoId, state: "open", remote: REMOTE, remote_id: "PR7" });
  const onPullRequest = s.appendComment(PLANNER, { pullRequestId, kind: "note", body: "on the pull request" });
  writeOlderGateDecision(s, WORKER, { event: '{"type":"before-agent-start"}' });
  writeOlderGateDecision(s, WORKER, { event: '{"type":"before-tool"}', decision: "deny", reason: "no task named" });
  writeOlderGateDecision(s, PLANNER, { event: "{}", decision: "allow", reason: "at once" });
  return { issueId, note, decision, mirrored, pullRequestId, onPullRequest };
}

/** Turns a current record back into what version 31 stored. */
function downgradeToV31(): void {
  const db = new Database(dbPath);
  try {
    downgradeTableNamesToV31(db);
    db.run("PRAGMA user_version = 31");
  } finally {
    db.close();
  }
}

const tableNames = (db: Database): string[] =>
  (db.query("SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND (name LIKE '%discussion%' OR name LIKE '%guard_decision%' OR name LIKE '%comment%' OR name LIKE '%gate%') ORDER BY name").all() as { name: string }[]).map((row) => row.name);

describe("an upgrade from v31 to the adopted table names", () => {
  test("a v31 record holding rows in discussions and guard_decisions opens at v32 with the same rows in comments and gate_decisions; its events stay as written and a rebuild gives the same rows", () => {
    const current = openTestStore();
    const written = writeRecord(current);
    const expected = peek(snapshot);
    // The step to version 58 makes a row of the login the comment from the remote names.
    const withAccount = { ...expected, accounts: [expect.objectContaining({ login: "octocat", role: null, own: 0 })] };
    current.close();
    downgradeToV31();

    const v31 = peek((db) => ({
      tables: tableNames(db),
      discussions: db.query("SELECT * FROM discussions ORDER BY id").all(),
      guards: db.query("SELECT * FROM guard_decisions ORDER BY id").all(),
      events: db.query(EVENTS_SQL).all(),
      kinds: (db.query("SELECT DISTINCT record_kind FROM events ORDER BY record_kind").all() as { record_kind: string }[]).map((row) => row.record_kind),
    }));
    expect(v31.tables).toEqual([
      "guard_decisions",
      "idx_discussions_issue",
      "idx_discussions_pull_request",
      "idx_discussions_remote",
      "idx_guard_decisions_run",
      "idx_guard_decisions_session",
      "sqlite_autoindex_discussions_1",
      "sqlite_autoindex_guard_decisions_1",
      "discussions",
    ].sort());
    expect(v31.discussions).toHaveLength(4);
    expect(v31.guards).toHaveLength(3);
    expect(v31.kinds).toEqual(expect.arrayContaining(["discussion", "guard_decision"]));
    expect(v31.kinds).not.toContain("comment");
    expect(v31.kinds).not.toContain("gate_decision");

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(tableNames(db)).toEqual([
        "allowed_gate_calls",
        "botob_comment_routes",
        "comments",
        "gate_decisions",
        "idx_allowed_gate_calls_kind",
        "idx_allowed_gate_calls_run",
        "idx_allowed_gate_calls_session",
        "idx_botob_comment_routes_claimed",
        "idx_botob_comment_routes_session",
        "idx_comments_issue",
        "idx_comments_pull_request",
        "idx_comments_remote",
        "idx_gate_decisions_run",
        "idx_gate_decisions_session",
        "idx_pending_posts_comment",
        "idx_remote_edits_comment",
        "pending_gate_calls",
        "sqlite_autoindex_botob_comment_routes_1",
        "sqlite_autoindex_botob_comment_routes_2",
        "sqlite_autoindex_comments_1",
        "sqlite_autoindex_gate_decisions_1",
        "sqlite_autoindex_pending_gate_calls_1",
      ]);
      expect(db.query("SELECT * FROM comments ORDER BY id").all()).toEqual(atV52("comment", (v31.discussions as Record<string, unknown>[]).map((row) => ({ ...row, author_association: null, ...UNREAD_ATTRIBUTION }))));
      // The step to version 33 then names a decision still waiting `pending`.
      expect(db.query("SELECT * FROM gate_decisions ORDER BY id").all()).toEqual(
        (v31.guards as { decision: string }[]).map((guard) => (guard.decision === "asked" ? { ...guard, decision: "pending" } : guard)),
      );
      expect(snapshot(db)).toEqual(withAccount);
      expect(db.query(EVENTS_SQL).all()).toEqual(v31.events);
    });

    // The readers find the rows, and the events an older tmb wrote, by the new names.
    expect(s.listComments(written.issueId).map((comment) => [comment.id, comment.kind])).toEqual([
      [written.note, "note"],
      [written.decision, "decision"],
      [written.mirrored, "comment"],
    ]);
    expect(s.listPullRequestComments(written.pullRequestId).map((comment) => comment.id)).toEqual([written.onPullRequest]);
    expect(s.newestDecision(written.issueId)?.id).toBe(written.decision);
    expect(s.history(written.note).at(-1)!.data.remote_url).toBe(COMMENT_URL);
    expect(s.mirror.findMirrored("comment", "IC_12")?.id).toBe(written.mirrored);
    expect(gateDecisionsOf(s).map((gate) => gate.decision)).toEqual(["pending", "deny", "allow"]);
    expect(s.history(written.note).map((event) => event.recordKind)).toEqual(["comment", "comment"]);
    // The issue and its two comments match, so they answer as one hit.
    expect(s.search("widget").map((hit) => [hit.issueId, hit.more])).toEqual([[written.issueId, 2]]);

    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(withAccount);
  });
});

describe("an event an older tmb wrote is read by the new record kinds", () => {
  test("discussion reads as comment and guard_decision as gate_decision; every other kind stays", () => {
    expect(currentRecordKind("discussion")).toBe("comment");
    expect(currentRecordKind("guard_decision")).toBe("gate_decision");
    expect(currentRecordKind("comment")).toBe("comment");
    expect(currentRecordKind("task")).toBe("task");
    expect(currentRecordKind("audit")).toBe("audit");
  });

  test("a query for today's kinds also matches the older names stored events carry", () => {
    expect(storedRecordKinds(["issue", "comment"]).sort()).toEqual(["comment", "discussion", "issue"]);
    expect(storedRecordKinds(["gate_decision"]).sort()).toEqual(["gate_decision", "guard_decision"]);
    expect(storedRecordKinds(["task"])).toEqual(["task"]);
    expect(storedRecordKinds([])).toEqual([]);
  });
});

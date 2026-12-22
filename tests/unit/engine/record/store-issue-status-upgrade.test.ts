// Schema version 43: an issue keeps its status in GitHub's words in the nullable `issues.status`. A version-42
// record opens upgraded: each local issue gets the status its state and tasks give, by one event that sets
// only `status` at the row's own last change; a mirrored issue stays without one, and the next poll reads
// every issue again. A rebuild from the events gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { emptySyncRow } from "../../../../src/engine/record/mirror.ts";
import { HUMAN, dbPath, downgradeIssueStatusToV42, openTestStore, peek, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = "github.com/o/r";
const statusRows = (db: Database) => db.query("SELECT title, status, updated_at FROM issues ORDER BY title").all();

describe("an upgrade from v42 to issues.status", () => {
  test("a v42 record opens at the current version: a local issue gets its status from its state and tasks, a mirrored one stays NULL, the next poll reads every issue again, and a rebuild gives the same rows", () => {
    expect(SCHEMA_VERSION).toBe(48);
    const current = openTestStore();
    const issue = (title: string, tasks: string[] = [], closed = false) => {
      const id = current.createIssue(HUMAN, { title });
      for (const state of tasks) current.appendTask(HUMAN, { issueId: id, title: `${title} ${state}`, state: state as "in_progress" });
      if (closed) current.updateIssue(HUMAN, id, { state: "closed" });
      return id;
    };
    issue("a no task");
    issue("b under way", ["in_progress"]);
    issue("c in review", ["in_review"]);
    issue("d approved", ["approved"]);
    issue("e failed", ["failed"]);
    issue("f done task", ["done"]);
    issue("g only abandoned", ["abandoned"]);
    issue("h closed with a task", ["done"], true);
    issue("i closed", [], true);
    current.mirror.createMirrored(SYNCER, "issue", { title: "j mirrored", body: "", remote: REMOTE, remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    current.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "issues"), tag: "t1", fullPassAt: "2026-12-01T00:00:00Z" });
    current.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "comments"), tag: "t2", fullPassAt: "2026-12-01T00:00:00Z" });
    const expected = peek(statusRows);
    current.close();

    const db = new Database(dbPath);
    try {
      downgradeIssueStatusToV42(db);
      db.run("PRAGMA user_version = 42");
    } finally {
      db.close();
    }
    const v42 = peek((old) => ({
      columns: (old.query("PRAGMA table_info(issues)").all() as { name: string }[]).map((column) => column.name),
      events: old.query("SELECT * FROM events ORDER BY id").all(),
      issues: old.query("SELECT id, title, updated_at FROM issues ORDER BY title").all(),
    }));
    expect(v42.columns).not.toContain("status");

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((upgraded) => {
      expect(upgraded.query("PRAGMA user_version").get()).toEqual({ user_version: 48 });
      expect(upgraded.query("SELECT title, status FROM issues ORDER BY title").all()).toEqual([
        { title: "a no task", status: "backlog" },
        { title: "b under way", status: "in_progress" },
        { title: "c in review", status: "in_progress" },
        { title: "d approved", status: "in_progress" },
        { title: "e failed", status: "in_progress" },
        { title: "f done task", status: "in_progress" },
        { title: "g only abandoned", status: "backlog" },
        { title: "h closed with a task", status: "done" },
        { title: "i closed", status: "done" },
        { title: "j mirrored", status: null },
      ]);
      // The status events are the only ones written, one per local issue, at the row's own last change; no updated_at moved.
      const written = (upgraded.query("SELECT * FROM events ORDER BY id").all() as { record_kind: string; record_id: string; type: string; data: string; actor_kind: string; actor_source: string; at: string }[]).slice(v42.events.length);
      expect(v42.events).toEqual((upgraded.query("SELECT * FROM events ORDER BY id").all() as unknown[]).slice(0, v42.events.length));
      expect(written).toHaveLength(9);
      const at = new Map((v42.issues as { id: string; updated_at: string }[]).map((row) => [row.id, row.updated_at]));
      for (const event of written) {
        expect([event.record_kind, event.type, event.actor_kind, event.actor_source, Object.keys(JSON.parse(event.data))]).toEqual(["issue", "updated", "tmb", "upgrade", ["status"]]);
        expect(event.at).toBe(at.get(event.record_id)!);
      }
      expect(upgraded.query("SELECT title, updated_at FROM issues ORDER BY title").all()).toEqual(
        (v42.issues as { title: string; updated_at: string }[]).map(({ title, updated_at }) => ({ title, updated_at })),
      );
      // Only the issues list forgets its full read, so the next poll reads every published issue again.
      expect(upgraded.query("SELECT list, full_pass_at FROM sync_state ORDER BY list").all()).toEqual([
        { list: "comments", full_pass_at: "2026-12-01T00:00:00Z" },
        { list: "issues", full_pass_at: null },
      ]);
    });

    const upgradedRows = peek(statusRows);
    expect(upgradedRows.map((row) => (row as { updated_at: string }).updated_at)).toEqual(expected.map((row) => (row as { updated_at: string }).updated_at));
    s.rebuildProjections();
    expect(peek(statusRows)).toEqual(upgradedRows);
  });
});

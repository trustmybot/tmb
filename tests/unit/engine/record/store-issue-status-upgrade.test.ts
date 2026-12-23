// Schema version 43: an issue keeps its status in GitHub's words in the nullable `issues.status`. A version-42
// record opens upgraded: each local issue gets the status its state and tasks give, by one event that sets
// only `status` at the row's own last change; a mirrored issue stays without one, and the next poll reads
// every issue again. A rebuild from the events gives the same rows. Schema version 49 does the same for the
// category of that status, `issues.status_category`.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { emptySyncRow } from "../../../../src/engine/record/mirror.ts";
import { HUMAN, dbPath, downgradeIssueStatusCategoryToV48, downgradeIssueStatusToV42, openTestStore, peek, useStoreFixture } from "./store-fixtures.ts";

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
    expect(SCHEMA_VERSION).toBe(50);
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
      expect(upgraded.query("PRAGMA user_version").get()).toEqual({ user_version: 50 });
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
      // The status events are the only ones that step writes, one per local issue, at the row's own last change; no updated_at moved.
      const written = (upgraded.query("SELECT * FROM events ORDER BY id").all() as { record_kind: string; record_id: string; type: string; data: string; actor_kind: string; actor_source: string; at: string }[]).slice(v42.events.length).filter((event) => !("status_category" in JSON.parse(event.data)));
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

describe("an upgrade from v48 to issues.status_category", () => {
  const rowsOf = (db: Database) => db.query("SELECT title, status, status_category, updated_at FROM issues ORDER BY title").all() as { title: string; status: string | null; status_category: string | null; updated_at: string }[];
  type EventRow = { record_kind: string; record_id: string; type: string; data: string; actor_kind: string; actor_source: string; at: string };
  const eventsOf = (db: Database) => db.query("SELECT * FROM events ORDER BY id").all() as EventRow[];
  const expected = { draft: "backlog", backlog: "backlog", todo: "planned", in_progress: "started", in_review: "started", done: "completed", not_planned: "not_planned", duplicate: "duplicate" } as const;

  test("a v48 record opens at v49: a local issue gets its status's category at its own last change, a mirrored one stays NULL, the next poll reads every issue again, and a rebuild gives the same rows", () => {
    const current = openTestStore();
    for (const status of Object.keys(expected) as (keyof typeof expected)[]) current.updateIssue(HUMAN, current.createIssue(HUMAN, { title: status }), { status });
    current.mirror.createMirrored(SYNCER, "issue", { title: "mirrored", body: "", status: "in_progress", status_category: "started", remote: REMOTE, remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    current.mirror.createMirrored(SYNCER, "issue", { title: "mirrored, no status", body: "", remote: REMOTE, remote_id: "I2", remote_url: "https://github.com/o/r/issues/2" });
    current.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "issues"), tag: "t1", fullPassAt: "2026-12-01T00:00:00Z" });
    current.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "comments"), tag: "t2", fullPassAt: "2026-12-01T00:00:00Z" });
    current.close();

    const db = new Database(dbPath);
    try {
      downgradeIssueStatusCategoryToV48(db);
      db.run("PRAGMA user_version = 48");
    } finally {
      db.close();
    }
    const v48 = peek((old) => ({
      columns: (old.query("PRAGMA table_info(issues)").all() as { name: string }[]).map((column) => column.name),
      events: eventsOf(old),
      issues: old.query("SELECT id, title, status, updated_at FROM issues ORDER BY title").all() as { id: string; title: string; status: string | null; updated_at: string }[],
    }));
    expect(v48.columns).not.toContain("status_category");

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    const upgraded = peek(rowsOf);
    expect(upgraded).toEqual(v48.issues.map(({ title, status, updated_at }) => ({ title, status, status_category: (expected as Record<string, string>)[title] ?? null, updated_at })));
    peek((now) => {
      expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: 50 });
      const events = eventsOf(now);
      expect(events.slice(0, v48.events.length)).toEqual(v48.events);
      const written = events.slice(v48.events.length);
      expect(written).toHaveLength(Object.keys(expected).length);
      const held = new Map(v48.issues.map((row) => [row.id, row]));
      for (const event of written) {
        const row = held.get(event.record_id)!;
        expect([event.record_kind, event.type, event.actor_kind, event.actor_source, event.at]).toEqual(["issue", "updated", "tmb", "upgrade", row.updated_at]);
        expect(JSON.parse(event.data)).toEqual({ status_category: expected[row.status as keyof typeof expected] });
      }
      expect(now.query("SELECT list, full_pass_at FROM sync_state ORDER BY list").all()).toEqual([
        { list: "comments", full_pass_at: "2026-12-01T00:00:00Z" },
        { list: "issues", full_pass_at: null },
      ]);
    });
    s.rebuildProjections();
    expect(peek(rowsOf)).toEqual(upgraded);
  });
});

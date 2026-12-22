// Schema version 45: the record keeps an issue's fields, a pull request's labels, assignees and milestone, and a
// session's areas, each nullable. A version-44 record opens upgraded: the rows are unchanged, no event is
// written, and the next poll reads every issue and pull request again. A rebuild gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { emptySyncRow } from "../../../../src/engine/record/mirror.ts";
import { HUMAN, dbPath, downgradePricesToV43, downgradeRequiredReadsToV44, openTestStore, peek, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = "github.com/o/r";
const rows = (db: Database) => ({
  issues: db.query("SELECT * FROM issues ORDER BY id").all(),
  pullRequests: db.query("SELECT * FROM pull_requests ORDER BY id").all(),
  sessions: db.query("SELECT * FROM sessions ORDER BY id").all(),
});

describe("an upgrade to what an item carries", () => {
  // From v43 the record takes the prices step, v44, and then this one.
  test.each([
    [44, downgradeRequiredReadsToV44],
    [43, downgradePricesToV43],
  ])("from v%i adds the columns unread, writes no event, reads both lists again next poll, and a rebuild gives the same rows", (version, downgrade) => {
    expect(SCHEMA_VERSION).toBe(45);
    const current = openTestStore();
    current.createIssue(HUMAN, { title: "local" });
    current.openSession({ host: "claude-code", hostSessionId: "s1", role: "planner" });
    const repo = current.mirror.repoId(SYNCER, ".");
    current.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/o/r/pull/1", repo_id: repo, state: "open", remote: REMOTE, remote_id: "P1" });
    for (const list of ["issues", "pull_requests", "comments"]) current.mirror.putSyncRow({ ...emptySyncRow(REMOTE, list), fullPassAt: "2026-12-01T00:00:00Z" });
    current.close();

    const db = new Database(dbPath);
    try {
      downgrade(db);
      db.run(`PRAGMA user_version = ${version}`);
    } finally {
      db.close();
    }
    const events = peek((old) => old.query("SELECT * FROM events ORDER BY id").all());

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;
    peek((upgraded) => {
      expect(upgraded.query("PRAGMA user_version").get()).toEqual({ user_version: 45 });
      expect(upgraded.query("SELECT fields FROM issues").all()).toEqual([{ fields: null }]);
      expect(upgraded.query("SELECT labels, assignees, milestone_id, closes_read, remote_created_at FROM pull_requests").all()).toEqual([{ labels: null, assignees: null, milestone_id: null, closes_read: null, remote_created_at: null }]);
      expect(upgraded.query("SELECT areas FROM sessions").all()).toEqual([{ areas: null }]);
      expect(upgraded.query("SELECT amount FROM sessions").all()).toEqual([{ amount: null }]);
      expect(upgraded.query("SELECT * FROM events ORDER BY id").all()).toEqual(events);
      expect(upgraded.query("SELECT list, full_pass_at FROM sync_state ORDER BY list").all()).toEqual([
        { list: "comments", full_pass_at: "2026-12-01T00:00:00Z" },
        { list: "issues", full_pass_at: null },
        { list: "pull_requests", full_pass_at: null },
      ]);
    });
    const upgradedRows = peek(rows);
    store.rebuildProjections();
    expect(peek(rows)).toEqual(upgradedRows);
  });
});

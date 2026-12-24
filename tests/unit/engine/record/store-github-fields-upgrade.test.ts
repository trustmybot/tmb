// Schema version 52: the mirrored rows keep the rest of what the remote's lists say. A version-51 record opens
// upgraded: what its rows held and its events are unchanged, and the next poll reads every list again.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { emptySyncRow } from "../../../../src/engine/record/mirror.ts";
import { dbPath, downgradeGithubFieldsToV51, openTestStore, peek, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = "github.com/o/r";
const TABLES = ["issues", "pull_requests", "comments", "milestones"] as const;
const LISTS = ["comments", "issues", "milestones", "pull_requests", "review_comments"];
type Row = Record<string, unknown>;
const tables = (db: Database): Row[][] => TABLES.map((table) => db.query(`SELECT * FROM ${table} ORDER BY id`).all() as Row[]);
const events = (db: Database) => db.query("SELECT * FROM events ORDER BY id").all();

test("a v51 record keeps its rows and events, a pull request's title and branches come from its events, and every list is read again", () => {
  const current = openTestStore();
  const repoId = current.mirror.repoId(SYNCER, ".");
  const at = (id: string) => ({ remote: REMOTE, remote_id: id });
  current.mirror.createMirrored(SYNCER, "milestone", { title: "v1", state: "open", repo_id: repoId, ...at("M1") });
  const issue = current.mirror.createMirrored(SYNCER, "issue", { title: "one", body: "", decided_by: "planner", agent_family: "Claude", repo_id: repoId, ...at("I1") });
  current.mirror.createMirrored(SYNCER, "comment", { issue_id: issue, kind: "comment", body: "words", ...at("C1") });
  const pull = { repo_id: repoId, state: "open" };
  current.mirror.createMirrored(SYNCER, "pull_request", { ...pull, url: `https://${REMOTE}/pull/2`, number: 2, title: "Two", base_branch: "dev", head_branch: "feat/two", ...at("P2") });
  // One an older tmb made when it opened the pull request, whose event names none of the three.
  current.mirror.createMirrored(SYNCER, "pull_request", { ...pull, url: `https://${REMOTE}/pull/3` });
  for (const list of [...LISTS, "details"]) current.mirror.putSyncRow({ ...emptySyncRow(REMOTE, list), tag: "t", since: "2026-12-01T00:00:00Z", resume: "r", fullPassAt: "2026-12-02T00:00:00Z" });
  current.close();
  const db = new Database(dbPath);
  try {
    downgradeGithubFieldsToV51(db);
    db.run("PRAGMA user_version = 51");
  } finally {
    db.close();
  }
  const old = peek((v51) => ({ tables: tables(v51), events: events(v51) }));
  expect(old.tables[1]![0]).not.toHaveProperty("title");
  // What version 51 added is in the old rows, which the upgraded ones must match.
  expect(old.tables[0]![0]).toMatchObject({ decided_by: "planner", agent_family: "Claude" });

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  const upgraded = peek(tables);
  peek((now) => {
    expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(events(now)).toEqual(old.events);
    expect(now.query("SELECT list, tag, since, resume, full_pass_at FROM sync_state ORDER BY list").all()).toEqual(
      // A full pass never reads the comment lists: with no since-time they are read from the start.
      [...LISTS, "details"].sort().map((list) => ({
        list,
        ...(list === "details" ? { tag: "t", since: "2026-12-01T00:00:00Z", resume: "r" } : { tag: null, since: null, resume: null }),
        full_pass_at: ["issues", "milestones", "pull_requests"].includes(list) ? null : "2026-12-02T00:00:00Z",
      })),
    );
  });
  const added = { title: "Two", base_branch: "dev", head_branch: "feat/two" };
  for (const [table, rows] of upgraded.entries()) {
    for (const [index, row] of rows.entries()) {
      const before = old.tables[table]![index]!;
      expect(row).toMatchObject(before);
      const filled = Object.fromEntries(Object.entries(row).filter(([column, value]) => !(column in before) && value !== null));
      // Version 59's column is 0, not NULL, on every row of the three tables that have it.
      expect(filled).toEqual({ ...(row.remote_id === "P2" ? added : {}), ...("mentioned" in row ? { mentioned: 0 } : {}) });
    }
  }
  store.rebuildProjections();
  expect(peek(tables)).toEqual(upgraded);
});

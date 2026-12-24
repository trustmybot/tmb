// Schema version 50: a milestone keeps its due date in `due_on`. A version-49 record opens upgraded: its
// milestones and events are unchanged, and the next poll reads every milestone again.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { emptySyncRow } from "../../../../src/engine/record/mirror.ts";
import { HUMAN, atV51, dbPath, downgradeMilestoneDueOnToV49, openTestStore, peek, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = "github.com/o/r";
const milestones = (db: Database) => db.query("SELECT * FROM milestones ORDER BY id").all() as Record<string, unknown>[];
const events = (db: Database) => db.query("SELECT * FROM events ORDER BY id").all();

test("a v49 record keeps its milestones and events, each date NULL, and the milestones list is read again", () => {
  const current = openTestStore();
  const repoId = current.mirror.repoId(SYNCER, ".");
  current.milestones.createMilestone(HUMAN, { title: "local", repoId });
  current.mirror.createMirrored(SYNCER, "milestone", { title: "mirrored", state: "open", repo_id: repoId, remote: REMOTE, remote_id: "M1" });
  for (const list of ["issues", "milestones"]) current.mirror.putSyncRow({ ...emptySyncRow(REMOTE, list), tag: "t", since: "2026-12-01T00:00:00Z", fullPassAt: "2026-12-02T00:00:00Z" });
  current.close();
  const db = new Database(dbPath);
  try {
    downgradeMilestoneDueOnToV49(db);
    db.run("PRAGMA user_version = 49");
  } finally {
    db.close();
  }
  const old = peek((v49) => ({ milestones: milestones(v49), events: events(v49) }));
  expect(old.milestones[0]).not.toHaveProperty("due_on");

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  const upgraded = atV51("milestone", old.milestones.map((row) => ({ ...row, due_on: null })));
  peek((now) => {
    expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(milestones(now)).toEqual(upgraded);
    expect(events(now)).toEqual(old.events);
    expect(now.query("SELECT list, tag, since, full_pass_at FROM sync_state ORDER BY list").all()).toEqual([
      // Version 51 has every list read again.
      { list: "issues", tag: null, since: null, full_pass_at: null },
      { list: "milestones", tag: null, since: null, full_pass_at: null },
    ]);
  });
  store.rebuildProjections();
  expect(peek(milestones)).toEqual(upgraded);
});

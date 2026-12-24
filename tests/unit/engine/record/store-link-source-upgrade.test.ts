// Schema version 53: a linked pull request says how its link was made. A version-52 record opens upgraded, each link
// already there marked as tmb's, with every time as it was, and a rebuild from the events gives the same rows.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeLinkSourceToV52, EVENTS_SQL, expectRebuildEqual, openTestStore, peek, PLANNER, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const pr = (n: number) => `https://github.com/o/r/pull/${n}`;

test("a v52 record's links are marked tmb's, one with no link stays empty, and it equals a fresh record of the same work", () => {
  const current = openTestStore();
  const feature = current.createFeature(PLANNER, { name: "feat/a", baseBranch: "dev", baseCommit: "abc1234" });
  current.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: pr(1), prHeadCommit: "abc1234" });
  const task = current.appendTask(PLANNER, { issueId: current.createIssue(PLANNER, { title: "goal" }), title: "own" });
  current.updateTask(PLANNER, task, { prUrl: pr(2) });
  current.mirror.createMirrored(SYNCER, "pull_request", { url: pr(3), repo_id: current.mirror.repoId(SYNCER, "."), state: "open", remote: "github.com/o/r", remote_id: "P3" });
  current.close();
  const fresh = peek(snapshot);
  const db = new Database(dbPath);
  try {
    downgradeLinkSourceToV52(db);
    db.run("PRAGMA user_version = 52");
  } finally {
    db.close();
  }
  const events = peek((v52) => v52.query(EVENTS_SQL).all());

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  peek((now) => {
    expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(now.query("SELECT url, link_source FROM pull_requests ORDER BY url").all()).toEqual([{ url: pr(1), link_source: "tmb" }, { url: pr(2), link_source: "tmb" }, { url: pr(3), link_source: null }]);
    expect(now.query(EVENTS_SQL).all()).toEqual(events);
    expect(snapshot(now)).toEqual(fresh);
  });
  expect(store.getFeature(feature)?.prUrl).toBe(pr(1));
  expectRebuildEqual(store);
});

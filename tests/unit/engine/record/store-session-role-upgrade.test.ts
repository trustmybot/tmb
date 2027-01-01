// Schema version 60: a session's role may change to the one it claimed. A version-59 record opens upgraded with
// its sessions and events unchanged, and a rebuild folds the role the claim set.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { upgradeHostReport } from "../../../../src/engine/record/upgrade-host-report.ts";
import { besidesConversation, besidesUsage, dbPath, downgradeAttributionToV50, downgradeLabelsToV54, downgradeLaunchFolderToV62, downgradeMentionsToV58, downgradeRunHostReportToV60, EVENTS_SQL, openTestStore, peek, PLANNER, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const sessions = (db: Database) => db.query("SELECT * FROM sessions ORDER BY id").all().map(besidesConversation);
const events = (db: Database) => db.query(EVENTS_SQL).all();
const columns = (db: Database) =>
  db.query("SELECT tables.name AS tableName, cols.name AS columnName FROM sqlite_master AS tables, pragma_table_info(tables.name) AS cols WHERE tables.type = 'table' ORDER BY 1, 2").all();

test("a v59 record keeps its sessions and events and ends with a fresh record's columns, and a role set after the upgrade survives a rebuild", () => {
  const current = openTestStore();
  const id = current.openSession({ host: "host-a", hostSessionId: "s-1", role: "planner" });
  current.close();
  const fresh = peek(columns);
  const db = new Database(dbPath);
  try {
    downgradeRunHostReportToV60(db);
    db.run("PRAGMA user_version = 59");
  } finally {
    db.close();
  }
  // Version 63 adds the launch folder, and version 65 the billing and the provider, null on an older session.
  const old = peek((v59) => ({ sessions: sessions(v59).map((row) => ({ ...row, launch_folder: null, billing: null, provider: null })), events: events(v59) }));

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  peek((now) => {
    expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect(columns(now)).toEqual(fresh);
    expect({ sessions: sessions(now), events: events(now) }).toEqual({ ...old, sessions: old.sessions.map(besidesUsage) });
  });
  store.setSessionRole(PLANNER, id, "worker");
  store.setSessionRole(PLANNER, id, "worker");
  store.rebuildProjections();
  expect(store.getSession(id)!.role).toBe("worker");
  // Its created event, the link the upgrade made and the one claim, with which it left its conversation.
  expect(store.history(id)).toHaveLength(3);
  expect(store.conversations.ofSession(id)).toBeNull();
});

test("a v62 record keeps its sessions and events, with no launch folder, and a new session takes one", () => {
  const current = openTestStore();
  const id = current.openSession({ host: "host-a", hostSessionId: "s-1", role: "planner" });
  current.close();
  const db = new Database(dbPath);
  try {
    downgradeLaunchFolderToV62(db);
    db.run("PRAGMA user_version = 62");
  } finally {
    db.close();
  }
  const old = peek((v62) => ({ sessions: sessions(v62), events: events(v62) }));

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  peek((now) => {
    expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
    expect({ sessions: sessions(now), events: events(now) }).toEqual({ sessions: old.sessions.map((row) => ({ ...besidesUsage(row), launch_folder: null, billing: null, provider: null })), events: old.events });
  });
  expect(store.getSession(id)!.launchFolder).toBeNull();
  store.openSession({ host: "host-a", hostSessionId: "s-2", role: "planner", launchFolder: "." });
  expect(store.sessionOf("host-a", "s-2")!.launchFolder).toBe(".");
});

// Builds of the feature's branch had this step as version 51 and the host report's as 52, the numbers the attribution
// and the GitHub fields took on the base branch, then as 55 and 56, the numbers the labels and the releases took, and
// then as 59 and 60, of which the mentions took 59.
for (const version of [51, 52, 55, 56, 59, 60]) {
  test(`a record a build of the feature's branch left at version ${version} gets every step it missed`, () => {
    const SYNCER = { kind: "tmb", source: "syncer" } as const;
    const REMOTE = "github.com/o/r";
    const current = openTestStore();
    current.openSession({ host: "host-a", hostSessionId: "s-1", role: "planner" });
    current.appendRun(PLANNER, { role: "worker" });
    const pull = { repo_id: current.mirror.repoId(SYNCER, "."), state: "open", url: `https://${REMOTE}/pull/2`, number: 2, title: "Two", base_branch: "dev", head_branch: "feat/two" };
    current.mirror.createMirrored(SYNCER, "pull_request", { ...pull, remote: REMOTE, remote_id: "P2" });
    current.close();
    const fresh = peek(columns);
    const db = new Database(dbPath);
    try {
      if (version < 55) downgradeAttributionToV50(db);
      else if (version < 59) downgradeLabelsToV54(db);
      else downgradeMentionsToV58(db);
      if (version === 52 || version === 56 || version === 60) upgradeHostReport(db);
      db.run(`PRAGMA user_version = ${version}`);
    } finally {
      db.close();
    }
    const old = peek(events);

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    store = result.store;
    peek((now) => {
      expect(now.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(columns(now)).toEqual(fresh);
      expect(events(now)).toEqual(old);
      expect(now.query("SELECT title, base_branch, head_branch FROM pull_requests").get()).toEqual({ title: "Two", base_branch: "dev", head_branch: "feat/two" });
    });
    const upgraded = peek(snapshot);
    store.rebuildProjections();
    expect(peek(snapshot)).toEqual(upgraded);
  });
}

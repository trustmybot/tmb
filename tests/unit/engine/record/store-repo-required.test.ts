// Schema version 39 (trustmybot/tmb#466): every issue, task and feature branch names its repo. An upgrade
// gives each row that names none the project folder's `.` row, made by a `repo` event when the record
// holds none, writes one updated event per row at its own last change, and rebuilds the three tables with
// `repo_id` NOT NULL, keeping every row and index.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import path from "node:path";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { SCHEMA_VERSION, type Actor, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { type RecordKind, applyEvent } from "../../../../src/engine/record/projections.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { dbPath, dir, peek, snapshot, useStoreFixture, EVENTS_SQL, NOT_STATUS_UPGRADE } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const at = (n: number) => `2026-12-01T00:00:${String(n).padStart(2, "0")}.000Z`;
const TABLES = ["issues", "tasks", "features"] as const;

/** A version-38 database whose rows are each folded from its event, as tmb at version 38 wrote them. */
function version38Database() {
  const db = new Database(dbPath, { create: true });
  db.run("PRAGMA foreign_keys = ON");
  for (const step of SCHEMA_STEPS.slice(0, 38)) runStep(db, step);
  db.run("PRAGMA user_version = 38");
  let n = 0;
  const write = (kind: RecordKind, data: Record<string, unknown>, type: "created" | "updated" = "created", id = newId()): string => {
    const event = { id: newId(), recordKind: kind, recordId: id, type, data, actor: PLANNER, at: at(++n) };
    db.query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, ?, ?, 'agent', 'planner', 'host-a', ?)").run(
      event.id,
      kind,
      id,
      type,
      JSON.stringify(data),
      event.at,
    );
    applyEvent(db, event);
    return id;
  };
  const feature = (name: string, repoId?: string) =>
    write("feature", { name, base_branch: "main", base_commit: "0".repeat(40), state: "open", ...(repoId === undefined ? {} : { repo_id: repoId }) });
  const task = (issueId: string, repoId?: string) =>
    write("task", { issue_id: issueId, title: "a task", spec: "", state: "in_progress", kind: "code", ...(repoId === undefined ? {} : { repo_id: repoId }) });
  return { db, write, feature, task };
}

function upgrade(): Store {
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  return (store = result.store);
}

type Column = { name: string; type: string; notnull: number; dflt_value: string | null };
const repoColumn = (db: Database, table: string) => (db.query(`PRAGMA table_info(${table})`).all() as Column[]).find((column) => column.name === "repo_id");
const indexesOf = (db: Database, table: string) =>
  (db.query("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? ORDER BY name").all(table) as { name: string; sql: string | null }[]);
const foreignKeysOf = (db: Database, table: string) => db.query(`PRAGMA foreign_key_list(${table})`).all();
const rowsOf = (db: Database, table: string) => db.query(`SELECT id, repo_id, updated_at FROM ${table} ORDER BY id`).all() as { id: string; repo_id: string; updated_at: string }[];
const upgradeEvents = (db: Database) =>
  (db.query(`SELECT record_kind, record_id, type, data, at FROM events WHERE actor_source = 'upgrade' AND ${NOT_STATUS_UPGRADE} ORDER BY id`).all() as { record_kind: string; record_id: string; type: string; data: string; at: string }[]).map(
    (row) => [row.record_kind, row.record_id, row.type, JSON.parse(row.data), row.at],
  );
const folderOf = (db: Database) => (db.query("SELECT id FROM repos WHERE path = '.'").get() as { id: string } | null)?.id;

/** Rebuilds the projections from the events and expects every table, and the search index, as the upgrade left it. */
function expectRebuildEqual(s: Store): void {
  const before = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(before);
}

describe("an upgrade from v38 makes every issue, task and feature branch name its repo (trustmybot/tmb#466)", () => {
  test("with no `.` row: one repo event makes it, each row that names none gets it at its own time, and the rest keep theirs", () => {
    const { db, write, feature, task } = version38Database();
    const api = write("repo", { path: "api" });
    const issue = write("issue", { title: "Names none", body: "" });
    // A later change keeps its own time, which the upgrade must leave as the row's updated_at.
    write("issue", { title: "Names none, renamed" }, "updated", issue);
    const named = write("issue", { title: "Named", body: "", repo_id: api });
    const unnamedTask = task(issue);
    task(named, api);
    const unnamedFeature = feature("feat/none");
    feature("feat/api", api);
    const before = Object.fromEntries(TABLES.map((table) => [table, { rows: rowsOf(db, table), indexes: indexesOf(db, table), keys: foreignKeysOf(db, table) }]));
    expect(TABLES.map((table) => repoColumn(db, table)?.notnull)).toEqual([0, 0, 0]);
    const oldEvents = db.query(EVENTS_SQL).all();
    db.close();

    const s = upgrade();
    const folder = peek((d) => {
      expect(d.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      for (const table of TABLES) expect(repoColumn(d, table)).toMatchObject({ type: "TEXT", notnull: 1 });
      expect(d.query("PRAGMA foreign_key_check").all()).toEqual([]);
      const id = folderOf(d)!;
      const filled = new Set([issue, unnamedTask, unnamedFeature]);
      for (const table of TABLES) {
        // Every row, and its updated_at, is kept; only a row that named no repo changes, to the `.` row.
        expect(rowsOf(d, table)).toEqual(before[table]!.rows.map((row) => ({ ...row, repo_id: filled.has(row.id) ? id : row.repo_id })));
        expect(indexesOf(d, table)).toEqual(before[table]!.indexes);
        expect(foreignKeysOf(d, table)).toEqual(before[table]!.keys);
      }
      expect(d.query(EVENTS_SQL).all().slice(0, oldEvents.length)).toEqual(oldEvents);
      return id;
    });
    peek((d) => {
      const issueAt = rowsOf(d, "issues").find((row) => row.id === issue)!.updated_at;
      const taskAt = rowsOf(d, "tasks").find((row) => row.id === unnamedTask)!.updated_at;
      const featureAt = rowsOf(d, "features").find((row) => row.id === unnamedFeature)!.updated_at;
      expect(upgradeEvents(d)).toEqual([
        ["repo", folder, "created", { path: "." }, issueAt],
        ["issue", issue, "updated", { repo_id: folder }, issueAt],
        ["task", unnamedTask, "updated", { repo_id: folder }, taskAt],
        ["feature", unnamedFeature, "updated", { repo_id: folder }, featureAt],
      ]);
    });
    expect(s.getIssue(issue)?.repoId).toBe(folder);
    expect(s.getIssue(named)?.repoId).toBe(api);
    expectRebuildEqual(s);
  });

  test("with a `.` row: rows that name none get it, and no repo event is written", () => {
    const { db, write, feature, task } = version38Database();
    const folder = write("repo", { path: "." });
    const issue = write("issue", { title: "Names none", body: "" });
    const unnamedTask = task(issue);
    const unnamedFeature = feature("feat/none");
    db.close();

    const s = upgrade();
    peek((d) => {
      expect(d.query("SELECT id FROM repos").all()).toEqual([{ id: folder }]);
      expect(upgradeEvents(d).map(([kind, id, , data]) => [kind, id, data])).toEqual([
        ["issue", issue, { repo_id: folder }],
        ["task", unnamedTask, { repo_id: folder }],
        ["feature", unnamedFeature, { repo_id: folder }],
      ]);
      expect(d.query("PRAGMA foreign_key_check").all()).toEqual([]);
    });
    expectRebuildEqual(s);
  });

  test("with every row naming a repo: nothing is written, and no `.` row is made", () => {
    const { db, write, feature, task } = version38Database();
    const api = write("repo", { path: "api" });
    task(write("issue", { title: "Named", body: "", repo_id: api }), api);
    feature("feat/api", api);
    db.close();

    const s = upgrade();
    peek((d) => {
      expect(upgradeEvents(d)).toEqual([]);
      expect(folderOf(d)).toBeUndefined();
      for (const table of TABLES) expect(repoColumn(d, table)?.notnull).toBe(1);
    });
    expectRebuildEqual(s);
  });

  test("after it a row that names no repo is refused, and a fresh record has the same columns, keys and indexes", () => {
    const { db } = version38Database();
    db.close();
    upgrade();
    const upgraded = peek((d) => TABLES.map((table) => ({ columns: d.query(`PRAGMA table_info(${table})`).all(), keys: foreignKeysOf(d, table), indexes: indexesOf(d, table) })));
    store!.close();
    store = undefined;

    const raw = new Database(dbPath);
    try {
      raw.run("PRAGMA foreign_keys = ON");
      const by = JSON.stringify(PLANNER);
      expect(() => raw.query("INSERT INTO issues (id, title, state, repo_id, created_by, created_at, updated_at) VALUES (?, 't', 'open', NULL, ?, ?, ?)").run(newId(), by, at(1), at(1))).toThrow(/NOT NULL/);
      expect(() => raw.query("INSERT INTO issues (id, title, state, created_by, created_at, updated_at) VALUES (?, 't', 'open', ?, ?, ?)").run(newId(), by, at(1), at(1))).toThrow(/FOREIGN KEY/);
    } finally {
      raw.close();
    }

    const freshPath = path.join(dir, "fresh.db");
    const opened = openStore(freshPath, { create: true });
    if (!opened.ok) throw opened.error;
    const fresh = (store = opened.store);
    expect(fresh.getIssue(fresh.createIssue(PLANNER, { title: "fresh" }))?.repoId).toEqual(expect.any(String));
    const d = new Database(freshPath, { readonly: true });
    try {
      expect(TABLES.map((table) => ({ columns: d.query(`PRAGMA table_info(${table})`).all(), keys: foreignKeysOf(d, table), indexes: indexesOf(d, table) }))).toEqual(upgraded);
    } finally {
      d.close();
    }
  });
});

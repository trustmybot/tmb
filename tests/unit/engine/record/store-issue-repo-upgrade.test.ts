// Schema version 30 (trustmybot/tmb#466): an issue from before the rules that name its repo gets one by
// the same rules, in order: its remote's repo, the record's only repo, its oldest task's repo, else NULL.
// The open runs every later step too, so version 39 then gives what stayed NULL the project folder's `.` row.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Actor, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { type RecordKind, applyEvent } from "../../../../src/engine/record/projections.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { dbPath, peek, snapshot, useStoreFixture, NOT_STATUS_UPGRADE } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;

/** A version-29 database whose rows are each folded from its event, as tmb at version 29 wrote them. */
function version29Database() {
  const db = new Database(dbPath, { create: true });
  db.run("PRAGMA foreign_keys = ON");
  for (const step of SCHEMA_STEPS.slice(0, 29)) runStep(db, step);
  db.run("PRAGMA user_version = 29");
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
  const task = (issueId: string, repoId: string | null): string =>
    write("task", { issue_id: issueId, title: "a task", spec: "", state: "open", kind: "code", ...(repoId === null ? {} : { repo_id: repoId }) });
  return { db, write, task };
}

/** Opens the version-29 file, which upgrades it, and returns the store. */
function upgrade(): Store {
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  return (store = result.store);
}

const repoOf = (id: string) => peek((db) => (db.query("SELECT repo_id FROM issues WHERE id = ?").get(id) as { repo_id: string | null }).repo_id);
const upgradeEvents = () =>
  peek((db) => db.query(`SELECT record_kind, record_id, type, data, at FROM events WHERE actor_source = 'upgrade' AND ${NOT_STATUS_UPGRADE} ORDER BY id`).all() as { record_kind: string; record_id: string; type: string; data: string; at: string }[]);

/** Rebuilds the projections from the events and expects every table, and the search index, as the upgrade left it. */
function expectRebuildEqual(s: Store): void {
  const before = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(before);
}

describe("an upgrade from v29 names the repo of each issue that names none (trustmybot/tmb#466)", () => {
  test("with several repos: a mirrored issue gets its remote's repo, a local one its oldest task's repo, the rest the project folder's at v39, and one named keeps its own", () => {
    const { db, write, task } = version29Database();
    const web = write("repo", { path: "web" });
    const api = write("repo", { path: "api" });
    const remote = write("remote", { repo_id: api, url: "github.com/trustmybot/tmb" });
    const mirrored = write("issue", { title: "Mirrored", body: "", remote, remote_id: "I1" });
    // Its task names another repo: the remote's comes first.
    task(mirrored, web);
    const tasked = write("issue", { title: "Tasked", body: "" });
    const taskedNoRepo = task(tasked, null);
    task(tasked, web);
    task(tasked, api);
    // A later change keeps its own time, which the upgrade must leave as the row's updated_at.
    write("issue", { title: "Tasked, renamed" }, "updated", tasked);
    const bare = write("issue", { title: "No task", body: "" });
    const unnamedTask = write("issue", { title: "Task names no repo", body: "" });
    const unnamedTasksTask = task(unnamedTask, null);
    const named = write("issue", { title: "Named", body: "", repo_id: api });
    task(named, web);
    const updatedAtBefore = db.query("SELECT id, updated_at FROM issues ORDER BY id").all();
    db.close();

    const s = upgrade();
    peek((d) => {
      expect(d.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(d.query("PRAGMA foreign_key_check").all()).toEqual([]);
      // Every issue keeps its last change's time.
      expect(d.query("SELECT id, updated_at FROM issues ORDER BY id").all()).toEqual(updatedAtBefore);
    });
    expect(repoOf(mirrored)).toBe(api);
    expect(repoOf(tasked)).toBe(web);
    const folder = peek((d) => (d.query("SELECT id FROM repos WHERE path = '.'").get() as { id: string }).id);
    expect(repoOf(bare)).toBe(folder);
    expect(repoOf(unnamedTask)).toBe(folder);
    expect(repoOf(named)).toBe(api);

    // One updated event per issue v30 fills; v39 then makes the `.` row and fills the rest, issues first, then tasks.
    const events = upgradeEvents();
    expect(events.map((e) => [e.record_kind, e.record_id, e.type, JSON.parse(e.data)])).toEqual([
      ["issue", mirrored, "updated", { repo_id: api }],
      ["issue", tasked, "updated", { repo_id: web }],
      ["repo", folder, "created", { path: "." }],
      ["issue", bare, "updated", { repo_id: folder }],
      ["issue", unnamedTask, "updated", { repo_id: folder }],
      ["task", taskedNoRepo, "updated", { repo_id: folder }],
      ["task", unnamedTasksTask, "updated", { repo_id: folder }],
    ]);
    expectRebuildEqual(s);
  });

  test("with one repo: every issue that names none gets it, mirrored or local, with or without a task", () => {
    const { db, write, task } = version29Database();
    const only = write("repo", { path: "." });
    const remote = write("remote", { repo_id: only, url: "github.com/trustmybot/tmb" });
    const mirrored = write("issue", { title: "Mirrored", body: "", remote, remote_id: "I1" });
    const local = write("issue", { title: "Local", body: "" });
    const tasked = write("issue", { title: "Tasked", body: "" });
    task(tasked, null);
    db.close();

    const s = upgrade();
    for (const id of [mirrored, local, tasked]) expect(repoOf(id)).toBe(only);
    // The last is v39's, for the task that named no repo.
    expect(upgradeEvents().map((e) => e.record_id)).toEqual([mirrored, local, tasked, peek((d) => (d.query("SELECT id FROM tasks").get() as { id: string }).id)]);
    expectRebuildEqual(s);
  });

  test("with no repo: v30 leaves a local issue as it is, and v39 gives it the project folder's row", () => {
    const { db, write } = version29Database();
    const local = write("issue", { title: "Local", body: "" });
    db.close();

    const s = upgrade();
    const folder = peek((d) => (d.query("SELECT id FROM repos WHERE path = '.'").get() as { id: string }).id);
    expect(repoOf(local)).toBe(folder);
    expect(upgradeEvents().map((e) => [e.record_kind, e.record_id, JSON.parse(e.data)])).toEqual([
      ["repo", folder, { path: "." }],
      ["issue", local, { repo_id: folder }],
    ]);
    expectRebuildEqual(s);
  });
});

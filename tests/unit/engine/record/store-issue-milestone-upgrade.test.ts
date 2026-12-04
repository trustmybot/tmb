// Schema version 37 (decision 01M902CCS99MF4A471FYVSQSQA, call 5): each issue's milestone title in the
// `issues.milestone` text column moves into a `milestones` row of its repo and its `milestone_id`, and the
// column goes. A version-36 record opens upgraded, keeps its old events, and a rebuild gives the same rows.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { PLANNER, dbPath, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;
const BY = JSON.stringify(PLANNER);

/** A version-36 database whose rows are written as tmb at version 36 wrote them, each with its events. */
function version36Database() {
  const db = new Database(dbPath, { create: true });
  db.run("PRAGMA foreign_keys = ON");
  for (const step of SCHEMA_STEPS.slice(0, 36)) runStep(db, step);
  db.run("PRAGMA user_version = 36");
  const event = (kind: string, id: string, type: "created" | "updated", data: Record<string, unknown>, when: string) =>
    db
      .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, ?, ?, 'agent', 'planner', 'host-a', ?)")
      .run(newId(), kind, id, type, JSON.stringify(data), when);
  const repo = (path: string, n: number): string => {
    const id = newId();
    event("repo", id, "created", { path }, at(n));
    db.query("INSERT INTO repos (id, path, created_by, created_at) VALUES (?, ?, ?, ?)").run(id, path, BY, at(n));
    return id;
  };
  /** An issue made with `milestone`, and changed once more by `update` when one is given. */
  const issue = (title: string, repoId: string | null, milestone: string | null, n: number, update?: { data: Record<string, unknown>; n: number }): string => {
    const id = newId();
    event("issue", id, "created", { title, body: "", milestone, ...(repoId === null ? {} : { repo_id: repoId }) }, at(n));
    if (update !== undefined) event("issue", id, "updated", update.data, at(update.n));
    const held = update !== undefined && "milestone" in update.data ? (update.data.milestone as string | null) : milestone;
    const named = typeof update?.data.title === "string" ? update.data.title : title;
    db.query("INSERT INTO issues (id, title, body, state, milestone, repo_id, created_by, created_at, updated_at) VALUES (?, ?, '', 'open', ?, ?, ?, ?, ?)").run(
      id,
      named,
      held,
      repoId,
      BY,
      at(n),
      at(update?.n ?? n),
    );
    db.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, ?, '')").run(id, id, named);
    return id;
  };
  return { db, event, repo, issue };
}

function upgrade(): Store {
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  return (store = result.store);
}

type MilestoneRow = { id: string; title: string; repo_id: string; state: string; remote: string | null; remote_id: string | null };

describe("an upgrade from v36 moves each issue's milestone title into a milestones row (decision 01M902CCS99MF4A471FYVSQSQA)", () => {
  test("each title gets its repo's milestones row, made with no remote or reused, the column goes, old events stay, and a rebuild gives the same rows", () => {
    expect(SCHEMA_VERSION).toBe(37);
    const { db, event, repo, issue } = version36Database();
    const web = repo("web", 1);
    const api = repo("api", 2);
    // A milestone the syncer mirrored into web, before this step.
    const mirrored = newId();
    event("milestone", mirrored, "created", { title: "v3", state: "open", repo_id: web, remote_id: "M3" }, at(3));
    db.query("INSERT INTO milestones (id, title, state, repo_id, remote_id, created_by, created_at, updated_at) VALUES (?, 'v3', 'open', ?, 'M3', ?, ?, ?)").run(mirrored, web, BY, at(3), at(3));
    const first = issue("First", web, "v1", 4);
    const second = issue("Second", web, "v1", 5, { data: { title: "Second, renamed" }, n: 6 });
    const otherRepo = issue("Other repo", api, "v1", 7);
    const noRepo = issue("No repo", null, "v2", 8);
    const onMirrored = issue("On the mirrored one", web, "v3", 9);
    const blank = issue("Blank", web, "  ", 10);
    const none = issue("None", web, null, 11);
    // Its last change only cleared the milestone: the fold skips that event now, so the upgrade restates it.
    const cleared = issue("Cleared", web, "v9", 12, { data: { milestone: null }, n: 13 });
    // An issue the syncer gave a milestone_id keeps it, whatever its text says.
    const linked = issue("Linked", web, "elsewhere", 14);
    event("issue", linked, "updated", { milestone_id: mirrored }, at(15));
    db.query("UPDATE issues SET milestone_id = ?, updated_at = ? WHERE id = ?").run(mirrored, at(15), linked);
    const oldEvents = db.query("SELECT * FROM events ORDER BY id").all();
    const oldUpdatedAt = db.query("SELECT id, updated_at FROM issues ORDER BY id").all();
    db.close();

    const s = upgrade();
    const rows = peek((d) => {
      expect(d.query("PRAGMA user_version").get()).toEqual({ user_version: 37 });
      const columns = (d.query("PRAGMA table_info(issues)").all() as { name: string }[]).map((column) => column.name);
      expect(columns).not.toContain("milestone");
      expect(columns).toContain("milestone_id");
      const events = d.query("SELECT * FROM events ORDER BY id").all();
      expect(events.slice(0, oldEvents.length)).toEqual(oldEvents);
      expect(d.query("SELECT id, updated_at FROM issues ORDER BY id").all()).toEqual(oldUpdatedAt);
      expect(d.query("PRAGMA foreign_key_check").all()).toEqual([]);
      return {
        milestones: d.query("SELECT id, title, repo_id, state, remote, remote_id FROM milestones ORDER BY id").all() as MilestoneRow[],
        milestoneOf: Object.fromEntries((d.query("SELECT id, milestone_id FROM issues").all() as { id: string; milestone_id: string | null }[]).map((row) => [row.id, row.milestone_id])),
        folder: (d.query("SELECT id FROM repos WHERE path = '.'").get() as { id: string } | null)?.id,
      };
    });

    const titled = (title: string, repoId: string) => rows.milestones.find((row) => row.title === title && row.repo_id === repoId);
    expect(rows.folder).toBeString();
    expect(rows.milestones).toHaveLength(4);
    expect(titled("v1", web)).toMatchObject({ state: "open", remote: null, remote_id: null });
    expect(titled("v1", api)).toMatchObject({ state: "open", remote: null, remote_id: null });
    expect(titled("v2", rows.folder!)).toMatchObject({ state: "open", remote: null, remote_id: null });
    expect(rows.milestoneOf[first]).toBe(titled("v1", web)!.id);
    expect(rows.milestoneOf[second]).toBe(titled("v1", web)!.id);
    expect(rows.milestoneOf[otherRepo]).toBe(titled("v1", api)!.id);
    expect(rows.milestoneOf[noRepo]).toBe(titled("v2", rows.folder!)!.id);
    expect(rows.milestoneOf[onMirrored]).toBe(mirrored);
    expect(rows.milestoneOf[linked]).toBe(mirrored);
    for (const id of [blank, none, cleared]) expect(rows.milestoneOf[id]).toBeNull();
    expect(s.getIssue(first)?.milestone).toBe("v1");
    expect(s.getIssue(noRepo)?.milestone).toBe("v2");
    expect(s.getIssue(linked)?.milestone).toBe("v3");

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("a v36 record with no milestone text upgrades with no event written", () => {
    const { db, repo, issue } = version36Database();
    const web = repo("web", 1);
    issue("None", web, null, 2);
    const oldEvents = db.query("SELECT * FROM events ORDER BY id").all();
    db.close();
    upgrade();
    peek((d) => {
      expect(d.query("SELECT * FROM events ORDER BY id").all()).toEqual(oldEvents);
      expect(d.query("SELECT count(*) AS n FROM milestones").get()).toEqual({ n: 0 });
    });
  });
});

// Schema version 26 (trustmybot/tmb#402, trustmybot/tmb#409): an issue's priority, type, labels,
// assignees and repo are set in the record, issues link to one another, and a local issue is published once.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Actor, type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { OPERATIONS } from "../../../../src/engine/tools/handlers/operation-table.ts";
import { issueGet, issueGetSchema, issueList, issueListSchema } from "../../../../src/engine/tools/handlers/operations.ts";
import { HUMAN, PLANNER, dbPath, openTestStore, peek, snapshot, useStoreFixture, EVENTS_SQL } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;
const REMOTE = "github.com/o/r";

/** Rebuilds the projections from the events and expects every table as it was. */
function expectRebuildEqual(s: Store): void {
  const before = peek(snapshot);
  s.rebuildProjections();
  expect(peek(snapshot)).toEqual(before);
}

describe("an upgrade from v25 (trustmybot/tmb#472)", () => {
  test("keeps every issue with priority NULL, writes no event of its own, version 39 gives each the project folder's repo, leaves no broken link, and a rebuild gives the same rows", () => {
    const old = new Database(dbPath, { create: true });
    old.run("PRAGMA foreign_keys = ON");
    for (const step of SCHEMA_STEPS.slice(0, 25)) runStep(old, step);
    old.run("PRAGMA user_version = 25");
    const by = JSON.stringify(PLANNER);
    const event = (kind: string, id: string, type: string, data: Record<string, unknown>, when: string) =>
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, ?, ?, 'agent', 'planner', 'host-a', ?)")
        .run(newId(), kind, id, type, JSON.stringify(data), when);
    const local = newId();
    event("issue", local, "created", { title: "Local", body: "b", milestone: null }, at(1));
    old.query("INSERT INTO issues (id, title, body, state, created_by, created_at, updated_at) VALUES (?, 'Local', 'b', 'open', ?, ?, ?)").run(local, by, at(1), at(1));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'Local', 'b')").run(local, local);
    const closed = newId();
    event("issue", closed, "created", { title: "Closed", body: "", milestone: "Level 1", labels: ["bug"] }, at(2));
    event("issue", closed, "updated", { state: "closed" }, at(3));
    old
      .query("INSERT INTO issues (id, title, body, state, milestone, labels, created_by, created_at, updated_at) VALUES (?, 'Closed', '', 'closed', 'Level 1', '[\"bug\"]', ?, ?, ?)")
      .run(closed, by, at(2), at(3));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'Closed', '')").run(closed, closed);
    const oldIssues = old.query("SELECT * FROM issues ORDER BY id").all() as Record<string, unknown>[];
    const oldEvents = old.query(EVENTS_SQL).all();
    old.close();

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 45 });
      // Version 37 moves the closed issue's milestone into a milestones row and drops the `milestone` column.
      const levelOne = db.query("SELECT id FROM milestones WHERE title = 'Level 1'").get() as { id: string };
      // Version 39 gives each issue the project folder's repo row, the one version 37 made.
      const folder = (db.query("SELECT id FROM repos WHERE path = '.'").get() as { id: string }).id;
      // Version 43 gives a local issue its status by its state: open reads backlog, closed reads done.
      const upgraded = oldIssues.map(({ milestone, ...row }) => ({ ...row, priority: null, repo_id: folder, milestone_id: milestone === null ? null : levelOne.id, fields: null, status: row.state === "closed" ? "done" : "backlog" }));
      expect(db.query("SELECT * FROM issues ORDER BY id").all()).toEqual(upgraded);
      expect(db.query("SELECT * FROM issue_links").all()).toEqual([]);
      // No row changed at version 26, so it wrote no event; version 37's follow the old ones.
      const events = db.query(EVENTS_SQL).all();
      expect(events.slice(0, oldEvents.length)).toEqual(oldEvents);
      expect(events.slice(oldEvents.length)).toMatchObject([
        { record_kind: "repo" },
        { record_kind: "milestone" },
        { record_kind: "issue", record_id: closed },
        { record_kind: "issue", record_id: local, data: JSON.stringify({ repo_id: folder }) },
        { record_kind: "issue", record_id: closed, data: JSON.stringify({ repo_id: folder }) },
      ]);
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    });
    expect(s.getIssue(closed)).toMatchObject({ priority: null, type: null, labels: ["bug"], assignees: [], repoId: expect.any(String), links: [], blocked: false });
    expectRebuildEqual(s);
  });
});

describe("an issue's priority, type, labels, assignees and repo (trustmybot/tmb#402)", () => {
  test("the record sets them on create and on update, and reads them back", () => {
    const s = (store = openTestStore());
    const repoId = s.registerRepo(HUMAN, "web");
    const id = s.createIssue(PLANNER, { title: "Goal", priority: "high", type: "bug", labels: ["ui"], assignees: ["octocat"], repoId });
    expect(s.getIssue(id)).toMatchObject({ priority: "high", type: "bug", labels: ["ui"], assignees: ["octocat"], repoId });
    const api = s.registerRepo(HUMAN, "api");
    s.updateIssue(HUMAN, id, { priority: "low", type: "feature", labels: [], assignees: ["a", "b"], repoId: api });
    expect(s.getIssue(id)).toMatchObject({ priority: "low", type: "feature", labels: [], assignees: ["a", "b"], repoId: api });
    s.updateIssue(HUMAN, id, { priority: null, type: null });
    expect(s.getIssue(id)).toMatchObject({ priority: null, type: null });
    expect(s.listIssues()[0]).toMatchObject({ priority: null, type: null, labels: [], assignees: ["a", "b"] });
    expectRebuildEqual(s);
  });

  test("a priority off the list is refused from tmb's own writes and kept as it is from the syncer's mirror write", () => {
    const s = (store = openTestStore());
    expect(() => s.createIssue(PLANNER, { title: "Goal", priority: "P0" })).toThrow(ValueError);
    const id = s.createIssue(PLANNER, { title: "Goal" });
    expect(() => s.updateIssue(HUMAN, id, { priority: "whenever" })).toThrow(ValueError);
    expect(s.getIssue(id)!.priority).toBeNull();
    const mirrored = s.mirror.createMirrored(SYNCER, "issue", { title: "From the remote", priority: "P0", remote: REMOTE, remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    expect(s.getIssue(mirrored)!.priority).toBe("P0");
    s.mirror.updateMirrored(SYNCER, "issue", mirrored, { priority: "P1" });
    expect(s.getIssue(mirrored)!.priority).toBe("P1");
    // The syncer's value stays as it is even when the record's own write on the same issue would be refused.
    expect(() => s.updateIssue(PLANNER, mirrored, { priority: "P2" })).toThrow(ValueError);
    expectRebuildEqual(s);
  });

  test("a repo the record does not hold, and labels or assignees that are not a list of texts, are refused", () => {
    const s = (store = openTestStore());
    expect(() => s.createIssue(PLANNER, { title: "Goal", repoId: newId() })).toThrow(ValueError);
    const id = s.createIssue(PLANNER, { title: "Goal" });
    expect(() => s.updateIssue(PLANNER, id, { labels: "bug" as never })).toThrow(ValueError);
    expect(() => s.updateIssue(PLANNER, id, { assignees: [""] })).toThrow(ValueError);
    expect(() => s.updateIssue(PLANNER, id, { type: " " })).toThrow(ValueError);
    expect(s.history(id)).toHaveLength(1);
  });

  test("a priority order puts urgent first, a value off the list after low, and none last; the default orders stay", () => {
    const s = (store = openTestStore());
    const none = s.createIssue(PLANNER, { title: "None" });
    const low = s.createIssue(PLANNER, { title: "Low", priority: "low" });
    const off = s.mirror.createMirrored(SYNCER, "issue", { title: "Off", priority: "P0", remote: REMOTE, remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    const urgent = s.createIssue(PLANNER, { title: "Urgent", priority: "urgent" });
    const medium = s.createIssue(PLANNER, { title: "Medium", priority: "medium" });
    const high = s.createIssue(PLANNER, { title: "High", priority: "high" });
    const urgentToo = s.createIssue(PLANNER, { title: "Urgent too", priority: "urgent" });
    expect(s.listIssues({ order: "priority" }).map((issue) => issue.id)).toEqual([urgent, urgentToo, high, medium, low, off, none]);
    expect(s.pageIssues({ order: "priority", limit: 10, offset: 0 }).issues.map((issue) => issue.id)).toEqual([urgentToo, urgent, high, medium, low, off, none]);
    expect(s.listIssues().map((issue) => issue.id)).toEqual([none, low, off, urgent, medium, high, urgentToo]);
    expect(s.pageIssues({ limit: 10, offset: 0 }).issues.map((issue) => issue.id)).toEqual([urgentToo, high, medium, urgent, off, low, none]);
  });
});

describe("issue links (trustmybot/tmb#402)", () => {
  test("link, remove and re-add keep one row; both issues read the live link", () => {
    const s = (store = openTestStore());
    const b = s.createIssue(PLANNER, { title: "B" });
    const a = s.createIssue(PLANNER, { title: "A" });
    const id = s.linkIssues(b, "parent", a, PLANNER);
    expect(s.linkIssues(b, "parent", a, PLANNER)).toBe(id);
    const link = { id, issueId: b, kind: "parent" as const, targetId: a, stage: null, createdBy: PLANNER, createdAt: expect.any(String) };
    expect(s.getIssue(b)!.links).toEqual([link]);
    expect(s.getIssue(a)!.links).toEqual([link]);
    s.unlinkIssues(b, "parent", a, HUMAN);
    expect(s.getIssue(b)!.links).toEqual([]);
    expect(s.getIssue(a)!.links).toEqual([]);
    expect(() => s.unlinkIssues(b, "parent", a, HUMAN)).toThrow(ValueError);
    expect(s.linkIssues(b, "parent", a, PLANNER)).toBe(id);
    expect(s.getIssue(b)!.links).toEqual([link]);
    peek((db) => {
      expect(db.query("SELECT id, removed_at FROM issue_links").all()).toEqual([{ id, removed_at: null }]);
      expect(db.query("SELECT type, json_extract(data, '$.removed_at') AS removed FROM events WHERE record_id = ? ORDER BY id").all(id)).toEqual([
        { type: "created", removed: null },
        { type: "updated", removed: expect.any(String) },
        { type: "updated", removed: null },
      ]);
    });
  });

  test("a self-link, a mutual block, an unknown issue and an unknown kind are refused", () => {
    const s = (store = openTestStore());
    const a = s.createIssue(PLANNER, { title: "A" });
    const b = s.createIssue(PLANNER, { title: "B" });
    expect(() => s.linkIssues(a, "parent", a, PLANNER)).toThrow(/itself/);
    expect(() => s.linkIssues(a, "parent", newId(), PLANNER)).toThrow(ValueError);
    expect(() => s.linkIssues(newId(), "duplicate_of", a, PLANNER)).toThrow(ValueError);
    expect(() => s.linkIssues(a, "relates_to" as never, b, PLANNER)).toThrow(ValueError);
    s.linkIssues(b, "blocked_by", a, PLANNER);
    expect(() => s.linkIssues(a, "blocked_by", b, PLANNER)).toThrow(/block each other/);
    // Only a live block counts: once removed, the other way round is allowed.
    s.unlinkIssues(b, "blocked_by", a, PLANNER);
    s.linkIssues(a, "blocked_by", b, PLANNER);
    // And the removed one cannot come back while the other way is live.
    expect(() => s.linkIssues(b, "blocked_by", a, PLANNER)).toThrow(ValueError);
    peek((db) => expect(db.query("SELECT count(*) AS n FROM issue_links").get()).toEqual({ n: 2 }));
  });

  test("an issue blocked by an open issue reads as blocked, and not once that issue closes or the link is removed", () => {
    const s = (store = openTestStore());
    const a = s.createIssue(PLANNER, { title: "A" });
    const b = s.createIssue(PLANNER, { title: "B" });
    s.linkIssues(b, "blocked_by", a, PLANNER);
    expect(s.getIssue(b)!.blocked).toBe(true);
    expect(s.getIssue(a)!.blocked).toBe(false);
    expect(s.listIssues().map((issue) => [issue.id, issue.blocked])).toEqual([
      [a, false],
      [b, true],
    ]);
    s.updateIssue(HUMAN, a, { state: "closed" });
    expect(s.getIssue(b)!.blocked).toBe(false);
    s.updateIssue(HUMAN, a, { state: "open" });
    expect(s.getIssue(b)!.blocked).toBe(true);
    s.unlinkIssues(b, "blocked_by", a, PLANNER);
    expect(s.getIssue(b)!.blocked).toBe(false);
    // A parent or a duplicate never blocks.
    s.linkIssues(b, "parent", a, PLANNER);
    s.linkIssues(b, "duplicate_of", a, PLANNER);
    expect(s.getIssue(b)!.blocked).toBe(false);
  });

  test("a rebuild from events reproduces issue_links, a removed link included", () => {
    const s = (store = openTestStore());
    const a = s.createIssue(PLANNER, { title: "A" });
    const b = s.createIssue(PLANNER, { title: "B" });
    const c = s.createIssue(PLANNER, { title: "C" });
    s.linkIssues(b, "blocked_by", a, PLANNER);
    s.linkIssues(c, "parent", a, PLANNER);
    s.linkIssues(c, "duplicate_of", b, PLANNER);
    s.unlinkIssues(c, "duplicate_of", b, HUMAN);
    peek((db) => expect(db.query("SELECT count(*) AS n FROM issue_links WHERE removed_at IS NOT NULL").get()).toEqual({ n: 1 }));
    expectRebuildEqual(s);
    peek((db) => {
      expect(db.query("SELECT count(*) AS n FROM issue_links WHERE removed_at IS NOT NULL").get()).toEqual({ n: 1 });
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    });
  });
});

describe("publishing a local issue (trustmybot/tmb#409)", () => {
  const published = { remote: REMOTE, remoteId: "I7", remoteUrl: "https://github.com/o/r/issues/7" };

  test("fills its remote, remote id and address once, by one updated event", () => {
    const s = (store = openTestStore());
    const id = s.createIssue(HUMAN, { title: "Local" });
    s.publishIssue(HUMAN, id, published);
    const row = s.mirror.rowOf("issue", id)!;
    expect(row).toMatchObject({ remote: REMOTE, remote_id: "I7", remote_url: "https://github.com/o/r/issues/7" });
    expect(s.getIssue(id)!.remoteUrl).toBe("https://github.com/o/r/issues/7");
    const events = s.history(id);
    expect(events.map((event) => event.type)).toEqual(["created", "updated"]);
    expect(Object.keys(events[1]!.data).sort()).toEqual(["remote", "remote_id", "remote_url"]);
    expect(() => s.publishIssue(HUMAN, id, { ...published, remoteId: "I8", remoteUrl: "https://github.com/o/r/issues/8" })).toThrow(/published already/);
    expect(s.history(id)).toHaveLength(2);
    expectRebuildEqual(s);
  });

  test("is refused for a mirrored issue, an unknown issue, an address another issue holds and a blank field", () => {
    const s = (store = openTestStore());
    const mirrored = s.mirror.createMirrored(SYNCER, "issue", { title: "Mirrored", remote: REMOTE, remote_id: "I7", remote_url: "https://github.com/o/r/issues/7" });
    expect(() => s.publishIssue(HUMAN, mirrored, { ...published, remoteId: "I9", remoteUrl: "https://github.com/o/r/issues/9" })).toThrow(ValueError);
    expect(() => s.publishIssue(HUMAN, newId(), published)).toThrow(ValueError);
    const local = s.createIssue(HUMAN, { title: "Local" });
    expect(() => s.publishIssue(HUMAN, local, published)).toThrow(/holds/);
    expect(() => s.publishIssue(HUMAN, local, { ...published, remoteId: " " })).toThrow(ValueError);
    expect(s.history(local)).toHaveLength(1);
  });
});

describe("the issue tools only gain fields (trustmybot/tmb#402)", () => {
  test("issue_get and issue_list read priority, type, labels, assignees, links and blocked; their names and inputs stay", () => {
    const s = (store = openTestStore());
    const a = s.createIssue(PLANNER, { title: "A", priority: "urgent", type: "bug", labels: ["ui"], assignees: ["octocat"] });
    const b = s.createIssue(PLANNER, { title: "B" });
    const link = s.linkIssues(b, "blocked_by", a, PLANNER);
    const detail = issueGet(s, HUMAN, { id: b });
    expect(detail.issue).toMatchObject({ id: b, priority: null, type: null, labels: [], assignees: [], blocked: true, links: [{ id: link, issueId: b, kind: "blocked_by", targetId: a }] });
    expect(Object.keys(detail).sort()).toEqual(["comments", "intent", "issue", "newestDecision", "progress"]);
    const list = issueList(s, HUMAN, {});
    expect(list.issues.map((issue) => issue.id)).toEqual([b, a]);
    expect(list.issues[1]).toEqual({ id: a, ref: null, title: "A", state: "open", milestone: null, snippet: "", priority: "urgent", type: "bug", status: "backlog", labels: ["ui"], assignees: ["octocat"], links: [expect.objectContaining({ id: link })], blocked: false });
    expect(Object.keys(issueListSchema.properties ?? {}).sort()).toEqual(["limit", "milestone", "offset", "order", "repo", "state", "status"]);
    expect(Object.keys(issueGetSchema.properties ?? {})).toEqual(["id"]);
    const names = Object.keys(OPERATIONS);
    expect(names).toContain("issue_get");
    expect(names).toContain("issue_list");
    expect(names.some((name) => /link|publish/.test(name))).toBe(false);
  });
});

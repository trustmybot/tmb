// Schema version 27 (trustmybot/tmb#302): a repo's design documents are `docs` rows, a task names
// the doc it implements, and search finds a doc by its title, purpose or body.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { SCHEMA_VERSION, type Store, ValueError, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { OPERATIONS } from "../../../../src/engine/tools/handlers/operation-table.ts";
import { search, searchSchema } from "../../../../src/engine/tools/handlers/operations.ts";
import { HUMAN, PLANNER, atV31, dbPath, openTestStore, peek, snapshot, useStoreFixture, EVENTS_SQL, expectRebuildEqual } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;

/** A store with one repo, and the id of that repo's row. */
function withRepo(): { s: Store; repoId: string } {
  const s = (store = openTestStore());
  return { s, repoId: s.registerRepo(HUMAN, "web") };
}

describe("an upgrade from v26 (trustmybot/tmb#472)", () => {
  test("keeps every task with doc_id NULL, writes no event, leaves no broken link, and a rebuild gives the same rows", () => {
    const old = new Database(dbPath, { create: true });
    old.run("PRAGMA foreign_keys = ON");
    for (const step of SCHEMA_STEPS.slice(0, 26)) runStep(old, step);
    old.run("PRAGMA user_version = 26");
    const by = JSON.stringify(PLANNER);
    const event = (kind: string, id: string, type: string, data: Record<string, unknown>, when: string) =>
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, ?, ?, 'agent', 'planner', 'host-a', ?)")
        .run(newId(), kind, id, type, JSON.stringify(data), when);
    const repoId = newId();
    event("repo", repoId, "created", { path: "." }, at(1));
    old.query("INSERT INTO repos (id, path, created_by, created_at) VALUES (?, '.', ?, ?)").run(repoId, by, at(1));
    const issueId = newId();
    event("issue", issueId, "created", { title: "Goal", body: "b", milestone: null }, at(2));
    old.query("INSERT INTO issues (id, title, body, state, created_by, created_at, updated_at) VALUES (?, 'Goal', 'b', 'open', ?, ?, ?)").run(issueId, by, at(2), at(2));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, 'Goal', 'b')").run(issueId, issueId);
    for (const [n, title, state] of [[3, "Open task", "pending"], [4, "Closed task", "closed"]] as const) {
      const taskId = newId();
      event("task", taskId, "created", { issue_id: issueId, title, spec: "the spec", state: "pending", repo_id: repoId }, at(n));
      if (state === "closed") event("task", taskId, "updated", { state }, at(n + 1));
      old
        .query("INSERT INTO tasks (id, issue_id, title, spec, state, repo_id, created_by, created_at, updated_at) VALUES (?, ?, ?, 'the spec', ?, ?, ?, ?, ?)")
        .run(taskId, issueId, title, state, repoId, by, at(n), at(state === "closed" ? n + 1 : n));
      old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('task', ?, ?, ?, 'the spec')").run(taskId, issueId, title);
    }
    const oldTasks = old.query("SELECT * FROM tasks ORDER BY id").all() as Record<string, unknown>[];
    const oldEvents = old.query(EVENTS_SQL).all();
    const oldSearch = old.query("SELECT * FROM search ORDER BY record_id").all();
    old.close();

    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);
    peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      expect(db.query("SELECT * FROM tasks ORDER BY id").all()).toEqual(oldTasks.map((row) => ({ ...atV31("task", row), doc_id: null })));
      expect(db.query("SELECT * FROM docs").all()).toEqual([]);
      // No row changed, so no event was written and the search index gained no row; version 30's event naming the issue's repo aside.
      expect(db.query("SELECT * FROM events WHERE NOT (coalesce(actor_source, '') = 'upgrade' AND record_kind = 'issue') ORDER BY id").all()).toEqual(oldEvents);
      expect(db.query("SELECT * FROM search ORDER BY record_id").all()).toEqual(oldSearch);
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    });
    expect(s.listTasks().map((task) => task.docId)).toEqual([null, null]);
    expectRebuildEqual(s);
  });
});

describe("docs (trustmybot/tmb#302)", () => {
  test("the store adds, gets, updates and retires a doc; a retired doc keeps its row", () => {
    const { s, repoId } = withRepo();
    const id = s.addDoc(PLANNER, { repoId, location: "docs/design.md", title: "Design", purpose: "How the record is built" });
    expect(s.getDoc(id)).toEqual({
      id,
      repoId,
      location: "docs/design.md",
      body: null,
      title: "Design",
      purpose: "How the record is built",
      state: "current",
      createdBy: PLANNER,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    s.updateDoc(HUMAN, id, { location: "wiki:Design", title: "The design", purpose: "Read before a record change", body: "Kept in the record" });
    expect(s.getDoc(id)).toMatchObject({ location: "wiki:Design", title: "The design", purpose: "Read before a record change", body: "Kept in the record", state: "current" });
    s.updateDoc(PLANNER, id, { body: null });
    expect(s.getDoc(id)!.body).toBeNull();
    s.retireDoc(PLANNER, id);
    expect(s.getDoc(id)).toMatchObject({ state: "retired", title: "The design" });
    // Retiring a retired doc writes nothing more.
    s.retireDoc(PLANNER, id);
    expect(s.history(id).map((event) => event.type)).toEqual(["created", "updated", "updated", "updated"]);
    s.updateDoc(HUMAN, id, { state: "current" });
    expect(s.getDoc(id)!.state).toBe("current");
    expectRebuildEqual(s);
  });

  test("a repo's docs list the current ones oldest first, and the retired ones too on request", () => {
    const { s, repoId } = withRepo();
    const other = s.registerRepo(HUMAN, "api");
    const first = s.addDoc(PLANNER, { repoId, location: "docs/a.md", title: "A", purpose: "First" });
    const retired = s.addDoc(PLANNER, { repoId, location: "docs/b.md", title: "B", purpose: "Second" });
    const third = s.addDoc(HUMAN, { repoId, location: "https://wiki.example/c", title: "C", purpose: "Third" });
    const elsewhere = s.addDoc(PLANNER, { repoId: other, location: "docs/a.md", title: "A of api", purpose: "Same path, other repo" });
    s.retireDoc(HUMAN, retired);
    expect(s.listDocs(repoId).map((doc) => doc.id)).toEqual([first, third]);
    expect(s.listDocs(repoId, { retired: true }).map((doc) => doc.id)).toEqual([first, retired, third]);
    expect(s.listDocs(other).map((doc) => doc.id)).toEqual([elsewhere]);
    expect(s.listDocs(newId())).toEqual([]);
  });

  test("an unknown repo, a blank location, title or purpose, and a second doc at one location in a repo are refused", () => {
    const { s, repoId } = withRepo();
    const doc = { repoId, location: "docs/design.md", title: "Design", purpose: "Why" };
    expect(() => s.addDoc(PLANNER, { ...doc, repoId: newId() })).toThrow(ValueError);
    for (const blank of ["", "   "]) {
      expect(() => s.addDoc(PLANNER, { ...doc, location: blank })).toThrow(ValueError);
      expect(() => s.addDoc(PLANNER, { ...doc, title: blank })).toThrow(ValueError);
      expect(() => s.addDoc(PLANNER, { ...doc, purpose: blank })).toThrow(ValueError);
    }
    const id = s.addDoc(PLANNER, doc);
    expect(() => s.addDoc(HUMAN, { ...doc, title: "Again" })).toThrow(ValueError);
    // A retired doc keeps its location, so a new doc there is refused too.
    s.retireDoc(PLANNER, id);
    expect(() => s.addDoc(HUMAN, { ...doc, title: "Again" })).toThrow(/retired doc/);
    const other = s.addDoc(PLANNER, { ...doc, location: "docs/other.md" });
    expect(() => s.updateDoc(PLANNER, other, { location: "docs/design.md" })).toThrow(ValueError);
    expect(() => s.updateDoc(PLANNER, other, { title: " " })).toThrow(ValueError);
    expect(() => s.updateDoc(PLANNER, other, { purpose: "" })).toThrow(ValueError);
    expect(() => s.updateDoc(PLANNER, other, { location: "" })).toThrow(ValueError);
    expect(() => s.updateDoc(PLANNER, other, { state: "draft" as never })).toThrow(ValueError);
    expect(() => s.updateDoc(PLANNER, other, {})).toThrow(ValueError);
    // Setting a doc's own location again is no clash.
    s.updateDoc(PLANNER, other, { location: "docs/other.md" });
    expect(s.history(other)).toHaveLength(2);
    peek((db) => expect(db.query("SELECT count(*) AS n FROM docs").get()).toEqual({ n: 2 }));
  });

  test("an update or a retire of a doc the record does not hold is refused", () => {
    const s = (store = openTestStore());
    expect(() => s.updateDoc(PLANNER, newId(), { title: "T" })).toThrow(ValueError);
    expect(() => s.retireDoc(PLANNER, newId())).toThrow(ValueError);
    expect(s.newestEventId()).toBeNull();
  });
});

describe("a task names its doc (trustmybot/tmb#302)", () => {
  test("a task made with a current doc reads it back as docId; a task with none reads null", () => {
    const { s, repoId } = withRepo();
    const issueId = s.createIssue(PLANNER, { title: "Goal" });
    const docId = s.addDoc(PLANNER, { repoId, location: "docs/design.md", title: "Design", purpose: "Why" });
    const named = s.appendTask(PLANNER, { issueId, title: "Build it", docId });
    const plain = s.appendTask(PLANNER, { issueId, title: "Other" });
    expect(s.getTask(named)!.docId).toBe(docId);
    expect(s.getTask(plain)!.docId).toBeNull();
    expect(s.listTasks().map((task) => task.docId)).toEqual([docId, null]);
    // A doc retired later stays the design of the task that named it.
    s.retireDoc(HUMAN, docId);
    expect(s.getTask(named)!.docId).toBe(docId);
    expectRebuildEqual(s);
  });

  test("an unknown or a retired doc is refused, and no task is made", () => {
    const { s, repoId } = withRepo();
    const issueId = s.createIssue(PLANNER, { title: "Goal" });
    expect(() => s.appendTask(PLANNER, { issueId, title: "Build it", docId: newId() })).toThrow(ValueError);
    const docId = s.addDoc(PLANNER, { repoId, location: "docs/design.md", title: "Design", purpose: "Why" });
    s.retireDoc(HUMAN, docId);
    expect(() => s.appendTask(PLANNER, { issueId, title: "Build it", docId })).toThrow(/retired/);
    expect(s.listTasks()).toEqual([]);
  });
});

describe("search over docs (trustmybot/tmb#302)", () => {
  test("finds a doc by words in its title, purpose or body, and follows an update", () => {
    const { s, repoId } = withRepo();
    const id = s.addDoc(PLANNER, { repoId, location: "docs/ledger.md", title: "Ledger design", purpose: "Explains reconciliation", body: "Uses doubleentry bookkeeping" });
    const hit = { kind: "doc" as const, id, issueId: null, title: "Ledger design", state: "current" as "current" | "retired", snippet: expect.any(String) as string, more: 0 };
    expect(s.search("ledger")).toEqual([hit]);
    expect(s.search("reconciliation")).toEqual([hit]);
    expect(s.search("doubleentry")).toEqual([hit]);
    s.updateDoc(HUMAN, id, { title: "Journal design", body: null });
    expect(s.search("doubleentry")).toEqual([]);
    expect(s.search("journal")).toEqual([{ ...hit, title: "Journal design" }]);
    s.retireDoc(HUMAN, id);
    expect(s.search("journal")).toEqual([{ ...hit, title: "Journal design", state: "retired" }]);
    expectRebuildEqual(s);
  });

  test("issue and task hits keep their fields beside a doc hit", () => {
    const { s, repoId } = withRepo();
    const issueId = s.createIssue(PLANNER, { title: "Widget issue", body: "about widgets" });
    const docId = s.addDoc(PLANNER, { repoId, location: "docs/widgets.md", title: "Widget design", purpose: "Widgets explained" });
    const hits = s.search("widget");
    expect(hits).toHaveLength(2);
    expect(hits).toContainEqual({ kind: "issue", id: issueId, issueId, ref: null, title: "Widget issue", state: "open", snippet: expect.any(String), more: 0 });
    expect(hits).toContainEqual({ kind: "doc", id: docId, issueId: null, title: "Widget design", state: "current", snippet: expect.any(String), more: 0 });
  });

  test("docs have no issue, so each matching doc is its own hit with more 0", () => {
    const { s, repoId } = withRepo();
    const first = s.addDoc(PLANNER, { repoId, location: "docs/a.md", title: "Walrus one", purpose: "Walrus" });
    const second = s.addDoc(PLANNER, { repoId, location: "docs/b.md", title: "Walrus two", purpose: "Walrus" });
    const hits = s.search("walrus");
    expect(hits.map((hit) => hit.id).toSorted()).toEqual([first, second].toSorted());
    expect(hits.map((hit) => hit.more)).toEqual([0, 0]);
  });
});

describe("the MCP tools (trustmybot/tmb#302: tool inputs are frozen in this parallel session)", () => {
  test("the issue_search tool takes query, queries and limit, and its output only gains doc hits", () => {
    expect(OPERATIONS.issue_search.inputSchema).toBe(searchSchema);
    expect(Object.keys(searchSchema.properties ?? {})).toEqual(["query", "queries", "limit"]);
    expect(searchSchema.required).toEqual([]);
    const { s, repoId } = withRepo();
    const docId = s.addDoc(PLANNER, { repoId, location: "docs/a.md", title: "Gadget", purpose: "Gadgets" });
    const hit = { kind: "doc", id: docId, issueId: null, title: "Gadget", state: "current", snippet: expect.any(String), more: 0 } as const;
    expect(search(s, PLANNER, { query: "gadget" })).toEqual([hit]);
    expect(search(s, PLANNER, { queries: ["nothing", "gadgets"] })).toEqual([hit]);
    expect(search(s, PLANNER, { query: "gadget", queries: ["gadgets"] })).toEqual([hit]);
    expect(search(s, PLANNER, { query: "()" })).toEqual([]);
    expect(() => search(s, PLANNER, {})).toThrow("needs query or queries");
    for (const queries of [[], Array(9).fill("gadget"), [" "], "gadget"]) expect(() => search(s, PLANNER, { queries })).toThrow("queries must be a list");
  });
});

describe("a rebuild (trustmybot/tmb#472)", () => {
  test("reproduces docs, a retired one included, the tasks that name them, and their search rows", () => {
    const { s, repoId } = withRepo();
    const issueId = s.createIssue(PLANNER, { title: "Goal" });
    const kept = s.addDoc(PLANNER, { repoId, location: "docs/kept.md", title: "Kept", purpose: "Stays", body: "words" });
    const retired = s.addDoc(HUMAN, { repoId, location: "docs/old.md", title: "Old", purpose: "Goes" });
    s.appendTask(PLANNER, { issueId, title: "Build", docId: retired });
    s.updateDoc(PLANNER, kept, { purpose: "Stays put" });
    s.retireDoc(HUMAN, retired);
    const before = peek(snapshot);
    expect(before.docs).toHaveLength(2);
    expect((before.search as { record_kind: string }[]).filter((row) => row.record_kind === "doc")).toHaveLength(2);
    const db = new Database(dbPath);
    db.run("DELETE FROM search");
    db.run("UPDATE docs SET title = 'tampered'");
    db.close();
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
    expect(s.getDoc(retired)!.state).toBe("retired");
    peek((db) => expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]));
  });
});

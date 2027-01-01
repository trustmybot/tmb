// The full-text index holds no text and stays in step with the texts of the record's tables, whatever changes them: after each change it
// equals an index built fresh from the rows, and a word only an older text held finds nothing.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeSearchIndexToV83, eventCount, expectRebuildEqual, HUMAN, openTestStore, peek, PLANNER, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = { remote: "github.com/o/r", remote_updated_at: "2026-12-21T10:00:00Z", remote_gone_at: null };
const review = (remoteId: string, body: string) => ({ remoteId, state: "commented", body, author: "ann", authorAssociation: "MEMBER", commit: null, submittedAt: "2026-12-21T11:00:00Z", url: null });

/** Every word the index holds, with its entry, column and place, and the length it keeps of each entry. */
function indexWords(db: Database): unknown {
  db.run("CREATE VIRTUAL TABLE temp.words USING fts5vocab('main', 'search', 'instance')");
  const words = db.query("SELECT term, doc, col, offset FROM temp.words ORDER BY doc, col, offset, term").all();
  db.run("DROP TABLE temp.words");
  return { words, lengths: db.query("SELECT id, hex(sz) AS sz FROM search_docsize ORDER BY id").all() };
}

/** Expects one entry for each searched record, and the index's words to be those of the rows, by FTS5's own check and beside an index built fresh. */
function expectInStep(): void {
  const db = new Database(dbPath);
  try {
    const searched = db.query(`SELECT 'issue' AS kind, id FROM issues UNION ALL SELECT 'comment', id FROM comments UNION ALL SELECT 'task', id FROM tasks
      UNION ALL SELECT 'doc', id FROM docs UNION ALL SELECT 'pull_request_review', id FROM pull_request_reviews WHERE remote_gone_at IS NULL ORDER BY id`).all();
    expect(db.query("SELECT record_kind AS kind, record_id AS id FROM search_entries ORDER BY record_id").all()).toEqual(searched);
    // With rank 1 it compares the index with the texts it reads, not only with itself.
    db.run("INSERT INTO search (search, rank) VALUES ('integrity-check', 1)");
    const kept = indexWords(db);
    db.run("BEGIN");
    db.run("INSERT INTO search (search) VALUES ('rebuild')");
    expect(kept).toEqual(indexWords(db));
    db.run("ROLLBACK");
  } finally {
    db.close();
  }
}

/** What a word finds, as the kind of each hit's entry. */
const found = (word: string): string[] => store!.search(word).map((hit) => hit.kind);

/** Runs `change`, then expects the index in step, `gone` to find nothing and `here` to find one entry of `kind`. */
function changes(change: () => void, { gone = [], here = [], kind }: { gone?: string[]; here?: string[]; kind: string }): void {
  change();
  expectInStep();
  for (const word of gone) expect({ word, found: found(word) }).toEqual({ word, found: [] });
  for (const word of here) expect({ word, found: found(word) }).toEqual({ word, found: [kind] });
}

/** A pull request tied to no issue, so each of its reviews is a hit of its own. */
function pullRequest(): string {
  return store!.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/o/r/pull/3", repo_id: store!.mirror.repoId(SYNCER, "."), state: "open", remote_id: "P3", ...REMOTE });
}

test("an issue, a comment, a task and a doc are found by the texts they have now, after each edit and each change of something else", () => {
  const s = (store = openTestStore());
  let issue = "";
  changes(() => (issue = s.createIssue(PLANNER, { title: "aardvark", body: "badger badger" })), { here: ["aardvark", "badger"], kind: "issue" });
  changes(() => s.updateIssue(HUMAN, issue, { title: "caracal" }), { gone: ["aardvark"], here: ["caracal", "badger"], kind: "issue" });
  changes(() => s.updateIssue(HUMAN, issue, { body: "dingo" }), { gone: ["badger"], here: ["caracal", "dingo"], kind: "issue" });
  changes(() => s.updateIssue(HUMAN, issue, { priority: "high" }), { here: ["caracal", "dingo"], kind: "issue" });

  let comment = "";
  changes(() => (comment = s.mirror.createMirrored(SYNCER, "comment", { issue_id: issue, kind: "comment", body: "echidna", remote_author: "ann", remote_id: "C1", ...REMOTE })), { here: ["echidna"], kind: "comment" });
  changes(() => s.mirror.updateMirrored(SYNCER, "comment", comment, { body: "ferret" }), { gone: ["echidna"], here: ["ferret"], kind: "comment" });
  changes(() => void s.appendComment(PLANNER, { issueId: issue, kind: "note", body: "gibbon" }), { here: ["gibbon", "ferret"], kind: "comment" });

  let task = "";
  changes(() => (task = s.appendTask(PLANNER, { issueId: issue, title: "hyena", spec: { intent: "ibis" } as never })), { here: ["hyena", "ibis"], kind: "task" });
  // A close keeps the checklist's marks in the spec, and a reopen amends the title and the spec.
  changes(() => s.updateTask(PLANNER, task, { state: "done", move: { cause: "merged", causeRef: null }, spec: { intent: "jackal" } as never }), { gone: ["ibis"], here: ["hyena", "jackal"], kind: "task" });
  changes(() => s.updateTask(PLANNER, task, { state: "in_progress", move: { cause: "reopened", causeRef: null, note: "more to do" } }), { here: ["hyena", "jackal"], kind: "task" });
  changes(() => s.updateTask(PLANNER, task, { title: "koala" }), { gone: ["hyena"], here: ["koala", "jackal"], kind: "task" });
  changes(() => s.updateTask(PLANNER, task, { spec: { intent: "lemur" } as never }), { gone: ["jackal"], here: ["koala", "lemur"], kind: "task" });

  let doc = "";
  const repoId = s.mirror.repoId(SYNCER, ".");
  changes(() => (doc = s.addDoc(PLANNER, { repoId, location: "docs/a.md", title: "marmot", purpose: "narwhal" })), { here: ["marmot", "narwhal"], kind: "doc" });
  changes(() => s.updateDoc(PLANNER, doc, { body: "ocelot" }), { here: ["marmot", "narwhal", "ocelot"], kind: "doc" });
  changes(() => s.updateDoc(PLANNER, doc, { title: "pangolin" }), { gone: ["marmot"], here: ["pangolin", "narwhal", "ocelot"], kind: "doc" });
  changes(() => s.updateDoc(PLANNER, doc, { purpose: "quokka" }), { gone: ["narwhal"], here: ["pangolin", "quokka", "ocelot"], kind: "doc" });
  changes(() => s.retireDoc(HUMAN, doc), { here: ["pangolin", "quokka", "ocelot"], kind: "doc" });
});

test("a review is found by its text until it is gone from the remote, and again once it is back, with its old text or a new one", () => {
  const s = (store = openTestStore());
  const on = pullRequest();
  const read = (...reviews: ReturnType<typeof review>[]) => () => void s.pullRequestReviews.recordReviews(SYNCER, on, [...reviews, review("R0", "")], true, () => SYNCER);
  const kind = "pull_request_review";
  changes(read(review("R1", "aardvark")), { here: ["aardvark"], kind });
  changes(read(review("R1", "badger")), { gone: ["aardvark"], here: ["badger"], kind });
  changes(read(), { gone: ["badger"], kind });
  changes(read(review("R1", "badger")), { here: ["badger"], kind });
  changes(read(), { gone: ["badger"], kind });
  changes(read(review("R1", "caracal")), { gone: ["badger"], here: ["caracal"], kind });
});

test("a change that fails leaves the index as it was", () => {
  const s = (store = openTestStore());
  const issue = s.createIssue(PLANNER, { title: "aardvark", body: "" });
  changes(() => expect(() => s.transaction(() => {
    s.updateIssue(HUMAN, issue, { title: "badger" });
    throw new Error("stopped");
  })).toThrow("stopped"), { gone: ["badger"], here: ["aardvark"], kind: "issue" });
});

/** Writes past the store, as no tmb does, so the full-text index no longer matches the texts. */
function pastTheStore(sql: string, ...values: string[]): void {
  const db = new Database(dbPath);
  db.query(sql).run(...values);
  db.close();
}

/** Expects FTS5 to refuse to take this record's entry out of the index, as the index holds fewer words than its texts have now. */
function expectRefused(id: string): void {
  const db = new Database(dbPath);
  try {
    expect(() => db.query("INSERT INTO search (search, rowid, title, body) SELECT 'delete', entry, title, body FROM search_texts WHERE record_id = ?").run(id)).toThrow(expect.objectContaining({ code: "SQLITE_CORRUPT_VTAB" }));
  } finally {
    db.close();
  }
}

const LONGER = "zebra ".repeat(500);

test("a title, a body and a spec altered past the store until FTS5 refuses them are changed through it, and the index is in step again", () => {
  const s = (store = openTestStore());
  const issue = s.createIssue(PLANNER, { title: "aardvark", body: "badger" });
  const task = s.appendTask(PLANNER, { issueId: issue, title: "caracal", spec: { intent: "dingo" } as never });
  const cases = [
    { id: issue, sql: "UPDATE issues SET title = ? WHERE id = ?", change: () => s.updateIssue(HUMAN, issue, { title: "echidna" }), gone: ["aardvark", "zebra"], here: ["echidna", "badger"], kind: "issue" },
    { id: issue, sql: "UPDATE issues SET body = ? WHERE id = ?", change: () => s.updateIssue(HUMAN, issue, { body: "ferret" }), gone: ["badger", "zebra"], here: ["echidna", "ferret"], kind: "issue" },
    { id: task, sql: "UPDATE tasks SET spec = ? WHERE id = ?", change: () => s.updateTask(PLANNER, task, { spec: { intent: "gibbon" } as never }), gone: ["dingo", "zebra"], here: ["caracal", "gibbon"], kind: "task" },
  ];
  for (const { id, sql, change, ...words } of cases) {
    pastTheStore(sql, LONGER, id);
    expectRefused(id);
    changes(change, words);
  }
  expectRebuildEqual(s);
  expectInStep();
});

test("an index made again in a change that then fails goes back with it, and the next change makes it again", () => {
  const s = (store = openTestStore());
  const issue = s.createIssue(PLANNER, { title: "aardvark", body: "" });
  pastTheStore("UPDATE issues SET title = ? WHERE id = ?", LONGER, issue);
  expect(() => s.transaction(() => {
    s.updateIssue(HUMAN, issue, { title: "badger" });
    throw new Error("stopped");
  })).toThrow("stopped");
  expectRefused(issue);
  changes(() => s.updateIssue(HUMAN, issue, { title: "caracal" }), { gone: ["aardvark", "badger", "zebra"], here: ["caracal"], kind: "issue" });
});

test("another error of the index still fails the change, which then changes nothing", () => {
  const s = (store = openTestStore());
  const issue = s.createIssue(PLANNER, { title: "aardvark", body: "" });
  pastTheStore("DROP VIEW search_texts");
  const events = eventCount();
  expect(() => s.updateIssue(HUMAN, issue, { title: "badger" })).toThrow("no such table: search_texts");
  expect(s.getIssue(issue)!.title).toBe("aardvark");
  expect(eventCount()).toBe(events);
});

/** A record with an entry of each kind, one of them edited, and a review that left and came back, so its entry is newer than its review. */
function seed(s: Store): void {
  const issue = s.createIssue(PLANNER, { title: "aardvark", body: "shared words here" });
  s.appendComment(PLANNER, { issueId: issue, kind: "note", body: "badger shared" });
  s.appendTask(PLANNER, { issueId: issue, title: "caracal", spec: { intent: "shared" } as never });
  s.addDoc(PLANNER, { repoId: s.mirror.repoId(SYNCER, "."), location: "docs/a.md", title: "dingo", purpose: "shared", body: "echidna" });
  const on = pullRequest();
  for (const reviews of [[review("R1", "ferret shared"), review("R2", "ferret shared")], [review("R2", "ferret shared")], [review("R1", "ferret shared"), review("R2", "ferret shared")]]) {
    s.pullRequestReviews.recordReviews(SYNCER, on, reviews, true, () => SYNCER);
  }
  s.updateIssue(HUMAN, issue, { title: "gibbon" });
}

const answers = () => ["shared", "ferret", "gibbon", "aardvark", "dingo echidna"].map((words) => store!.search(words));

test("a rebuild and a VACUUM keep the index in step and its answers", () => {
  store = openTestStore();
  seed(store);
  const before = answers();
  store.rebuildProjections();
  expectInStep();
  // The review that came back has its first place again, as its entry is made once; every other answer is the same.
  expect(answers().filter((_, i) => i !== 1)).toEqual(before.filter((_, i) => i !== 1));
  const rebuilt = answers();
  const db = new Database(dbPath);
  db.run("VACUUM");
  db.close();
  expectInStep();
  expect(answers()).toEqual(rebuilt);
});

test("no table of the index holds a text", () => {
  store = openTestStore();
  store.createIssue(PLANNER, { title: "Title", body: "aardvark badger caracal" });
  peek((db) => {
    const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'search%' ORDER BY name").all() as { name: string }[]).map(({ name }) => name);
    expect(tables).toEqual(["search", "search_config", "search_data", "search_docsize", "search_entries", "search_idx"]);
    for (const table of tables.filter((name) => name !== "search")) expect(JSON.stringify(db.query(`SELECT * FROM ${table}`).values().map((row) => row.map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : value))))).not.toContain("aardvark badger");
  });
});

test("the upgrade from version 83 gives each entry its key, adds one the old index lacked, drops one with no record, and answers as before", () => {
  store = openTestStore();
  seed(store);
  const before = answers();
  const entries = (db: Database) => db.query("SELECT rowid, record_kind, record_id, issue_id, title, body FROM search ORDER BY rowid").all() as { record_id: string; record_kind: string }[];
  const held = peek(entries);
  store.close();
  const db = new Database(dbPath);
  try {
    downgradeSearchIndexToV83(db);
    expect(entries(db)).toEqual(held);
    const doc = held.find((entry) => entry.record_kind === "doc")!;
    db.query("DELETE FROM search WHERE record_id = ?").run(doc.record_id);
    db.run("INSERT INTO search (rowid, record_kind, record_id, title, body) VALUES (900, 'issue', 'none', 'nobody', 'shared')");
    db.run("PRAGMA user_version = 83");
  } finally {
    db.close();
  }
  const opened = openStore(dbPath, { create: false });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  const isDoc = (entry: { record_kind: string }) => entry.record_kind === "doc";
  const now = peek(entries);
  expect(now.filter((entry) => !isDoc(entry))).toEqual(held.filter((entry) => !isDoc(entry)));
  expect(now.filter(isDoc)).toHaveLength(1);
  expectInStep();
  expect(answers()[1]).toEqual(before[1]!);
  expect(found("nobody")).toEqual([]);
  expect(found("echidna")).toEqual(["doc"]);
});

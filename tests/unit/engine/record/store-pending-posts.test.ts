// The local issues and comments to be posted, as the record keeps them, and the schema step that adds their table to a version-72 record, alone or after the steps before it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { openStore, SCHEMA_VERSION, type Store, ValueError } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeMessagesToV68, downgradePendingPostsToV72, expectRebuildEqual, HUMAN, openTestStore, peek, PLANNER, snapshot, useStoreFixture, WORKER, EVENTS_SQL, besidesConversations } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const note = (s: Store, issueId: string, body = "A note") => s.appendComment(PLANNER, { issueId, kind: "note", body });

test.each([[72, downgradePendingPostsToV72], [68, downgradeMessagesToV68]] as const)("a v%d record upgraded equals a fresh one, in its rows, its events and its schema, with nothing queued of the issues and notes it held", (version, downgrade) => {
  const current = openTestStore();
  const issueId = current.createIssue(HUMAN, { title: "Older" });
  note(current, issueId);
  if (version === 72) {
    current.messages.create(PLANNER, { kind: "notice", fromSession: current.openSession({ host: "host-a", hostSessionId: "one", role: "planner" }), body: "Hold merges" });
    current.messages.create(HUMAN, { kind: "notice", fromSession: null, body: "Hold" });
    const taskId = current.appendTask(PLANNER, { issueId, title: "Work", state: "in_progress" });
    current.questions.ask(WORKER, { runId: current.appendRun(WORKER, { taskId, role: "worker" }), question: "A or B?", options: ["A", "B"] });
  }
  current.close();
  const schema = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name IN ('pending_posts', 'questions', 'messages', 'deliveries') ORDER BY name").all();
  // A fresh record's session names its conversation in its created event, an upgraded one's in an event of its own.
  const eventsOf = (db: Database) =>
    (db.query(EVENTS_SQL).all() as { record_kind: string; data: string }[]).flatMap((event) => (event.record_kind === "conversation" ? [] : [{ ...event, data: { ...(JSON.parse(event.data) as object), conversation_id: undefined } }]));
  const read = (db: Database) => ({ rows: besidesConversations(snapshot(db)), events: eventsOf(db), schema: schema(db) });
  const fresh = peek(read);
  const db = new Database(dbPath);
  try {
    downgrade(db);
    expect(db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('pending_posts', 'questions', 'messages', 'deliveries') ORDER BY name").all()).toEqual(version === 72 ? [{ name: "deliveries" }, { name: "messages" }, { name: "questions" }] : []);
    db.run(`PRAGMA user_version = ${version}`);
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  expect(fresh.rows.pending_posts).toEqual([]);
  expect((fresh.rows.messages as { from_session: string | null }[]).filter((row) => row.from_session === null)).toHaveLength(version === 72 ? 1 : 0);
  expect(fresh.rows.questions).toHaveLength(version === 72 ? 1 : 0);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
});

test("an issue or a comment has one live row; a refused one waits again when asked anew, and a settled one makes room for another", () => {
  store = openTestStore();
  const { pendingPosts } = store;
  const issueId = store.createIssue(HUMAN, { title: "Mine" });
  const first = pendingPosts.ask(PLANNER, { issueId });
  expect(first).toMatchObject({ issueId, commentId: null, state: "waiting", why: null, sendingUntil: null, sent: null, askedBy: PLANNER });
  expect(pendingPosts.ask(HUMAN, { issueId })).toEqual(first);
  const sent = { title: "Mine", body: "" };
  expect(pendingPosts.update(SYNCER, first.id, { state: "sending", sendingUntil: "2026-12-25T10:00:00.000Z", sent })).toBe(true);
  expect(pendingPosts.ask(HUMAN, { issueId }).state).toBe("sending");
  pendingPosts.update(SYNCER, first.id, { state: "refused", why: "the title is too long" });
  expect(pendingPosts.liveOf({ issueId })).toMatchObject({ state: "refused", why: "the title is too long" });
  expect(pendingPosts.ask(HUMAN, { issueId })).toEqual({ ...first, sendingUntil: "2026-12-25T10:00:00.000Z", sent });
  pendingPosts.update(SYNCER, first.id, { state: "sent" });
  expect(pendingPosts.liveOf({ issueId })).toBeNull();
  expect(pendingPosts.update(SYNCER, first.id, { state: "sending" })).toBe(false);
  expect(pendingPosts.get(first.id)!.state).toBe("sent");
  expect(pendingPosts.ask(HUMAN, { issueId }).id).not.toBe(first.id);
  expectRebuildEqual(store);
});

test("a repo's live rows come with issues before comments, each the oldest first, and leave out settled ones and other repos'", () => {
  store = openTestStore();
  const { pendingPosts } = store;
  const [web, api] = ["web", "api"].map((name) => store!.registerRepo(HUMAN, name)) as [string, string];
  const [one, two, done] = ["One", "Two", "Done"].map((title) => store!.createIssue(HUMAN, { title, repoId: web })) as [string, string, string];
  const elsewhere = store.createIssue(HUMAN, { title: "Elsewhere", repoId: api });
  const onOne = note(store, one);
  pendingPosts.ask(HUMAN, { issueId: one });
  pendingPosts.ask(HUMAN, { commentId: onOne });
  pendingPosts.ask(HUMAN, { issueId: elsewhere });
  pendingPosts.update(SYNCER, pendingPosts.ask(HUMAN, { issueId: done }).id, { state: "sent" });
  pendingPosts.ask(HUMAN, { issueId: two });
  expect(pendingPosts.liveIn(web).map(({ issueId, commentId }) => issueId ?? commentId)).toEqual([one, two, onOne]);
  expect(pendingPosts.liveIn(api).map(({ issueId }) => issueId)).toEqual([elsewhere]);
  expect(pendingPosts.liveOn(one).map(({ issueId, commentId }) => issueId ?? commentId)).toEqual([one, onOne]);
});

test("dropping an issue's post drops those of its comments too, and leaves one that is being sent", () => {
  store = openTestStore();
  const { pendingPosts } = store;
  const issueId = store.createIssue(HUMAN, { title: "Mine" });
  const commentId = note(store, issueId);
  const issuePost = pendingPosts.ask(HUMAN, { issueId });
  const commentPost = pendingPosts.ask(HUMAN, { commentId });
  pendingPosts.update(SYNCER, issuePost.id, { state: "sending" });
  pendingPosts.dropIssue(HUMAN, issueId, "closed");
  expect(pendingPosts.liveOn(issueId).map(({ state }) => state)).toEqual(["sending", "waiting"]);
  pendingPosts.update(SYNCER, issuePost.id, { state: "refused" });
  pendingPosts.dropIssue(HUMAN, issueId, "closed");
  expect([issuePost, commentPost].map(({ id }) => pendingPosts.get(id))).toMatchObject([{ state: "dropped", why: "closed" }, { state: "dropped", why: "closed" }]);
  expectRebuildEqual(store);
});

test("every live row is read issues first, and the last one sent of an issue is kept once it is settled", () => {
  store = openTestStore();
  const { pendingPosts } = store;
  const [one, two] = [store.createIssue(HUMAN, { title: "One" }), store.createIssue(HUMAN, { title: "Two" })];
  const post = pendingPosts.ask(HUMAN, { issueId: one });
  const commentId = note(store, one);
  pendingPosts.ask(HUMAN, { commentId });
  pendingPosts.ask(HUMAN, { issueId: two });
  expect(pendingPosts.live().map(({ issueId, commentId: on }) => issueId ?? on)).toEqual([one, two, commentId]);
  expect(pendingPosts.lastSent({ issueId: one })).toBeNull();
  pendingPosts.update(SYNCER, post.id, { state: "sent", sent: { title: "One" } });
  expect(pendingPosts.lastSent({ issueId: one })).toMatchObject({ state: "sent", sent: { title: "One" } });
  expect(pendingPosts.live().map(({ issueId, commentId: on }) => issueId ?? on)).toEqual([two, commentId]);
});

test("posts are sent in order of their last try, those never tried first", () => {
  store = openTestStore();
  const { pendingPosts } = store;
  const [first, second, third, fourth] = ["1", "2", "3", "4"].map((title) => pendingPosts.ask(HUMAN, { issueId: store!.createIssue(HUMAN, { title }) }).id) as [string, string, string, string];
  const order = () => pendingPosts.byLastTry(pendingPosts.live(), ({ issueId }) => issueId!).map(({ id }) => id);
  const fail = (id: string) => {
    pendingPosts.update(SYNCER, id, { state: "sending", sent: { title: id } });
    pendingPosts.update(SYNCER, id, { state: "waiting", why: "no", sent: null });
  };
  expect(order()).toEqual([first, second, third, fourth]);
  fail(second);
  fail(first);
  expect(order()).toEqual([third, fourth, second, first]);
  fail(second);
  expect(order()).toEqual([third, fourth, first, second]);
});

test("posts on one issue keep their order whichever was tried, and the issue tried last goes last", () => {
  store = openTestStore();
  const { pendingPosts } = store;
  const [one, two] = [store.createIssue(HUMAN, { title: "One" }), store.createIssue(HUMAN, { title: "Two" })];
  const ask = (issueId: string) => pendingPosts.ask(HUMAN, { commentId: note(store!, issueId) }).id;
  const [first, other, second, third] = [ask(one), ask(two), ask(one), ask(one)];
  const issueOf = ({ commentId }: { commentId: string | null }) => String(store!.mirror.rowOf("comment", commentId!)!.issue_id);
  const order = () => pendingPosts.byLastTry(pendingPosts.live(), issueOf).map(({ id }) => id);
  const fail = (id: string) => {
    pendingPosts.update(SYNCER, id, { state: "sending", sent: { body: id } });
    pendingPosts.update(SYNCER, id, { state: "waiting", why: "no", sent: null });
  };
  expect(order()).toEqual([first, other, second, third]);
  fail(second);
  expect(order()).toEqual([other, first, second, third]);
  fail(other);
  expect(order()).toEqual([first, second, third, other]);
  expect(pendingPosts.byLastTry([], issueOf)).toEqual([]);
});

test("a row stands for exactly one of an issue and a comment, and a state off the list is refused", () => {
  store = openTestStore();
  const { pendingPosts } = store;
  const issueId = store.createIssue(HUMAN, { title: "Mine" });
  const commentId = note(store, issueId);
  expect(() => pendingPosts.ask(HUMAN, { issueId, commentId } as never)).toThrow(/CHECK/);
  expect(() => pendingPosts.ask(HUMAN, {} as never)).toThrow();
  const { id } = pendingPosts.ask(HUMAN, { issueId });
  expect(() => pendingPosts.update(HUMAN, id, { state: "posted" as "sent" })).toThrow(ValueError);
});

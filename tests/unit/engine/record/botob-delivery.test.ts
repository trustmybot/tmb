import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { EventLog } from "../../../../src/engine/record/event-log.ts";
import { type BotobBinding, type Message, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, SCHEMA_VERSION, runStep } from "../../../../src/engine/record/schema.ts";
import { openedStore } from "../../../lib/record.ts";
import { EVENTS_SQL, PLANNER, dbPath, downgradeBotobCommentRoutesToV79, downgradeBotobDeliveryToV77, downgradeMessageRoutesToV76, openTestStore, peek, takeTodaysSessions, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

const VERIFIED = "2026-12-30T22:00:00.000Z";
const VERIFIED_LATER = "2026-12-30T22:01:00.000Z";
const stores = new Set<Store>();
const keep = (store: Store) => { stores.add(store); return store; };
useStoreFixture(() => {
  for (const store of stores) store.close();
  stores.clear();
});

const open = () => keep(openedStore(openStore(dbPath, { create: false })));
const hostSession = (id: string) => ({
  host: "host-a", host_session_id: id, role: "planner", started_at: VERIFIED, tmb_version: "2.0.0",
});

function binding(store: Store, hostId: string): BotobBinding {
  const sessionId = store.sessions.openSession({ host: "host-a", hostSessionId: hostId, role: "planner" });
  return {
    sessionId, hostSessionId: hostId, name: "botob-" + hostId, bindingRef: "binding-" + hostId,
    scope: "/project", verifiedAt: VERIFIED,
  };
}

function setup() {
  const store = keep(openTestStore());
  const sender = binding(store, "sender");
  const first = binding(store, "first");
  const second = binding(store, "second");
  const bindings = store.botobDelivery;
  for (const recipient of [first, second]) expect(bindings.saveBinding(recipient)).toBe(true);
  const issueId = store.createIssue(PLANNER, { title: "Import" });
  const comment = store.appendComment(PLANNER, { issueId, kind: "note", body: "TMB keeps this comment" });
  return { store, sender, first, second, bindings, routes: bindings.comments, eventId: store.history(comment)[0]!.id };
}

/** A request with the rows that an earlier build kept of its wake, which no build writes any more. */
function requestWithRoutes(store: Store, from: BotobBinding, to: BotobBinding): string {
  const { id } = store.messages.create(PLANNER, { kind: "request", fromSession: from.sessionId, toSession: to.sessionId, body: "TMB keeps this content" });
  const db = new Database(dbPath);
  try {
    db.query("INSERT INTO message_routes VALUES (?, ?, 'botob', 'unknown', ?, ?)").run(id, to.sessionId, VERIFIED, VERIFIED);
    db.query("INSERT INTO botob_wake_routes VALUES (?, ?, ?, ?, ?, 'event-abc', ?, 'queued', 'waiting_for_idle', ?, ?)")
      .run(id, to.sessionId, to.name, to.bindingRef, to.scope, VERIFIED, VERIFIED, VERIFIED);
  } finally {
    db.close();
  }
  return id;
}

const messageRoutes = () => peek((db) => db.query("SELECT * FROM message_routes").all());
const wakeRoutes = () => peek((db) => db.query("SELECT * FROM botob_wake_routes").all());

/** A message without its conversations, which an upgrade makes anew. */
const besidesConversationIds = ({ fromConversationId: _, toConversationId: __, heldByConversationId: ___, ...message }: Message) => message;

test("the schema upgrade preserves existing routes and events", () => {
  const db = new Database(dbPath, { create: true });
  try {
    for (const step of SCHEMA_STEPS.slice(0, 77)) runStep(db, step);
    takeTodaysSessions(db);
    db.run("PRAGMA user_version = 77");
    const log = new EventLog(db);
    const sender = log.create(PLANNER, "session", hostSession("sender"));
    const recipient = log.create(PLANNER, "session", hostSession("old-recipient"));
    const request = "01MB4KVWMD7C3WS9QJGCG2KZXA";
    log.create(PLANNER, "message", {
      kind: "request", state: "submitted", thread_id: request, from_session: sender, to_session: recipient, body: "old request",
    }, request);
    db.query("INSERT INTO message_routes VALUES (?, ?, 'botob', 'accepted', ?, ?)").run(request, recipient, VERIFIED, VERIFIED);
  } finally {
    db.close();
  }
  const before = peek((db) => db.query(EVENTS_SQL).all());
  const previousRoutes = messageRoutes();
  const store = open();
  expect(peek((db) => db.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expect(peek((db) => db.query(EVENTS_SQL).all())).toEqual(before);
  expect(previousRoutes).toHaveLength(1);
  expect(messageRoutes()).toEqual(previousRoutes);
  expect(store.botobDelivery.comments.pendingReceipts()).toEqual([]);
});

test.each([77, 76] as const)("downgraded v%i fixtures reopen with messages and events intact", (version) => {
  const { store, sender, first } = setup();
  const id = requestWithRoutes(store, sender, first);
  const legacyRoutes = messageRoutes();
  expect(legacyRoutes).toHaveLength(1);
  const message = besidesConversationIds(store.messages.get(id)!);
  store.close();
  stores.delete(store);

  const db = new Database(dbPath);
  let events: unknown[];
  try {
    (version === 77 ? downgradeBotobDeliveryToV77 : downgradeMessageRoutesToV76)(db);
    db.run(`PRAGMA user_version = ${version}`);
    events = db.query(EVENTS_SQL).all();
    expect(db.query("SELECT name FROM sqlite_master WHERE tbl_name IN ('botob_bindings', 'botob_wake_routes')").all()).toEqual([]);
    expect(db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'message_routes'").get())
      .toEqual(version === 77 ? { name: "message_routes" } : null);
  } finally {
    db.close();
  }

  const upgraded = open();
  expect(besidesConversationIds(upgraded.messages.get(id)!)).toEqual(message);
  expect(peek((db) => db.query(EVENTS_SQL).all())).toEqual(events);
  expect(messageRoutes()).toEqual(version === 77 ? legacyRoutes : []);
  expect(upgraded.botobDelivery.getBinding(first.sessionId)).toBeNull();
  expect(wakeRoutes()).toEqual([]);
});

test("new binding evidence for the same name does not change a chosen route", () => {
  const { bindings, routes, first, eventId } = setup();
  expect(routes.addRoute(eventId, eventId, first)).toBe(true);
  const accepted = { ...first, bindingRef: "replacement", verifiedAt: VERIFIED_LATER };
  expect(bindings.saveBinding(accepted)).toBe(true);
  expect(bindings.saveBinding(first)).toBe(false);
  expect(bindings.saveBinding({ ...accepted, hostSessionId: "another-host", verifiedAt: "2026-12-31T00:00:00.000Z" })).toBe(false);
  expect(bindings.removeBinding(first.sessionId, first.bindingRef)).toBe(false);
  expect(bindings.getBinding(first.sessionId)).toEqual(accepted);
  expect(routes.routesForSession(first.sessionId)).toEqual(routes.routesFor(eventId));
  expect(routes.routesFor(eventId)).toEqual([{
    eventId, sessionId: first.sessionId, name: first.name, bindingRef: first.bindingRef,
    scope: first.scope, eventKey: eventId, claimedAt: null, enqueue: null, delivery: null,
    createdAt: expect.any(String), updatedAt: expect.any(String),
  }]);
  expect(bindings.removeBinding(first.sessionId, accepted.bindingRef)).toBe(true);
  expect(bindings.getBinding(first.sessionId)).toBeNull();
  expect(routes.routesFor(eventId)[0]?.bindingRef).toBe(first.bindingRef);
});

test("a name belongs to the session with the newest evidence, moves back with newer evidence, and leaves chosen routes alone", () => {
  const { bindings, routes, first, second, eventId } = setup();
  routes.addRoute(eventId, eventId, first);
  const chosen = routes.routesFor(eventId);
  const held = () => [first, second].map(({ sessionId }) => bindings.getBinding(sessionId));

  const moved = { ...second, name: first.name, verifiedAt: VERIFIED_LATER };
  expect(bindings.saveBinding(moved)).toBe(true);
  expect(held()).toEqual([null, moved]);
  expect(bindings.saveBinding(first)).toBe(false);
  expect(held()).toEqual([null, moved]);

  const back = { ...first, verifiedAt: "2026-12-30T22:02:00.000Z" };
  expect(bindings.saveBinding(back)).toBe(true);
  expect(held()).toEqual([back, null]);
  expect(routes.routesFor(eventId)).toEqual(chosen);
});

test("a binding that is not saved takes no name, and one that is refused keeps the session's own", () => {
  const { bindings, first, second } = setup();
  const renamed = { ...second, name: "desk-b", verifiedAt: VERIFIED_LATER };
  expect(bindings.saveBinding(renamed)).toBe(true);
  expect(bindings.saveBinding({ ...second, name: first.name })).toBe(false);
  expect(bindings.saveBinding({ ...first, name: "desk-b", verifiedAt: "2026-12-30T22:00:30.000Z" })).toBe(false);
  expect([first, second].map(({ sessionId }) => bindings.getBinding(sessionId))).toEqual([first, renamed]);
});

test("at the same time the binding saved last has the name, and upper and lower case make two names", () => {
  const { bindings, first, second } = setup();
  const upper = { ...second, name: first.name.toUpperCase(), verifiedAt: VERIFIED_LATER };
  expect(bindings.saveBinding(upper)).toBe(true);
  expect(bindings.getBinding(first.sessionId)).toEqual(first);
  const same = { ...first, name: upper.name, verifiedAt: VERIFIED_LATER };
  expect(bindings.saveBinding(same)).toBe(true);
  expect([first, second].map(({ sessionId }) => bindings.getBinding(sessionId))).toEqual([same, null]);
});

test("worktree planners, child sessions and conflicting event keys cannot add routes", () => {
  const { store, bindings, routes, sender, first, second, eventId } = setup();
  const roleSessions = [
    { hostSessionId: "worker", role: "worker" },
    { hostSessionId: "child", role: "planner", parentId: sender.sessionId },
    { hostSessionId: "worktree-planner", role: "planner", startedInTask: "task-123" },
  ];
  for (const session of roleSessions) {
    const sessionId = store.sessions.openSession({ host: "host-a", ...session });
    expect(bindings.saveBinding({ ...first, sessionId, hostSessionId: session.hostSessionId })).toBe(false);
    expect(bindings.getBinding(sessionId)).toBeNull();
  }

  expect(routes.addRoute(eventId, eventId, first)).toBe(true);
  expect(routes.addRoute(eventId, "different-event", second)).toBe(false);
  expect(routes.routesFor(eventId)).toHaveLength(1);
});

test("a rollback drops the comment and its route", () => {
  const { store, routes, first } = setup();
  const issueId = store.createIssue(PLANNER, { title: "Export" });
  let eventId = "";
  expect(() => store.transaction(() => {
    eventId = store.history(store.appendComment(PLANNER, { issueId, kind: "note", body: "cancelled" }))[0]!.id;
    expect(routes.addRoute(eventId, eventId, first)).toBe(true);
    throw new Error("no route committed");
  })).toThrow("no route committed");
  expect(store.eventsById([eventId])).toEqual([]);
  expect(routes.routesFor(eventId)).toEqual([]);
});

test("a claim, its result and its receipt hold across connections and a restart", () => {
  const { store, routes, first, second, eventId } = setup();
  for (const recipient of [first, second]) expect(routes.addRoute(eventId, eventId, recipient)).toBe(true);
  const another = open();
  expect(routes.pendingReceipts()).toEqual([]);
  expect(another.botobDelivery.comments.claimDispatch(eventId, first.sessionId)).toMatchObject({ claimedAt: expect.any(String), enqueue: null });
  expect(routes.claimDispatch(eventId, first.sessionId)).toBeNull();
  expect(routes.claimDispatch(eventId, second.sessionId)).toMatchObject({ eventKey: eventId });
  expect(routes.settleEnqueue(eventId, second.sessionId, "target_changed")).toBe(true);
  for (const connection of [store, another]) { connection.close(); stores.delete(connection); }

  const reopened = open().botobDelivery.comments;
  expect(reopened.claimDispatch(eventId, first.sessionId)).toBeNull();
  expect(reopened.pendingReceipts()).toEqual([expect.objectContaining({ eventId, sessionId: first.sessionId, enqueue: null })]);
  expect(reopened.recordReceipt(eventId, first.sessionId, "host_written")).toBe(true);
  expect(reopened.recordReceipt(eventId, second.sessionId, "host_accepted")).toBe(false);
  expect(reopened.pendingReceipts()).toEqual([]);
  expect(reopened.getRoute(eventId, first.sessionId)).toMatchObject({ enqueue: null, delivery: "host_written" });
  expect(reopened.getRoute(eventId, second.sessionId)).toMatchObject({ enqueue: "target_changed", delivery: null });
});

test("delayed replies and receipts cannot undo newer dispatch or terminal evidence", () => {
  const { routes, first, eventId } = setup();
  expect(routes.addRoute(eventId, eventId, first)).toBe(true);
  expect(routes.recordReceipt(eventId, first.sessionId, "host_accepted")).toBe(false);
  expect(routes.settleEnqueue(eventId, first.sessionId, "not_sent")).toBe(false);
  expect(routes.claimDispatch(eventId, first.sessionId)).not.toBeNull();
  expect(routes.recordReceipt(eventId, first.sessionId, "dispatching")).toBe(true);
  expect(routes.settleEnqueue(eventId, first.sessionId, "queued", "waiting_for_host")).toBe(true);
  expect(routes.recordReceipt(eventId, first.sessionId, "queued")).toBe(false);
  expect(routes.routesFor(eventId)[0]).toMatchObject({ enqueue: "queued", delivery: "dispatching" });
  expect(routes.recordReceipt(eventId, first.sessionId, "host_accepted")).toBe(true);
  expect(routes.settleEnqueue(eventId, first.sessionId, "duplicate", "host_written")).toBe(false);
  expect(routes.recordReceipt(eventId, first.sessionId, "ambiguous")).toBe(false);
  expect(routes.routesFor(eventId)[0]).toMatchObject({ enqueue: "queued", delivery: "host_accepted" });
  expect(routes.pendingReceipts()).toEqual([]);
});

test("only a claimed route without any result is removed, and its session may then be claimed for the same key again", () => {
  const { routes, first, second, eventId } = setup();
  const remove = ({ sessionId }: BotobBinding) => routes.removeUnsubmitted(eventId, sessionId);
  expect(remove(first)).toBe(false);
  for (const recipient of [first, second]) routes.addRoute(eventId, eventId, recipient);
  expect(remove(first)).toBe(false);
  for (const recipient of [first, second]) routes.claimDispatch(eventId, recipient.sessionId);
  expect(remove(first)).toBe(true);
  expect(routes.routesFor(eventId).map(({ sessionId }) => sessionId)).toEqual([second.sessionId]);
  expect(routes.addRoute(eventId, eventId, first)).toBe(true);
  expect(routes.claimDispatch(eventId, first.sessionId)).toMatchObject({ eventKey: eventId, enqueue: null });

  routes.recordReceipt(eventId, first.sessionId, "dispatching");
  routes.settleEnqueue(eventId, second.sessionId, "unknown");
  const kept = routes.routesFor(eventId);
  expect([remove(first), remove(second)]).toEqual([false, false]);
  expect(routes.routesFor(eventId)).toEqual(kept);
});

test("version 79 upgrades to an empty table of comment routes, with bindings, message routes and events as they were", () => {
  const { store, sender, first } = setup();
  requestWithRoutes(store, sender, first);
  const kept = [messageRoutes(), wakeRoutes()];
  expect(kept.flat()).toHaveLength(2);
  store.close();
  stores.delete(store);
  const db = new Database(dbPath);
  try {
    downgradeBotobCommentRoutesToV79(db);
    db.run("PRAGMA user_version = 79");
  } finally {
    db.close();
  }
  const events = peek((held) => held.query(EVENTS_SQL).all());

  const upgraded = open();
  expect(peek((held) => held.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expect(peek((held) => held.query("SELECT * FROM botob_comment_routes").all())).toEqual([]);
  expect(peek((held) => held.query(EVENTS_SQL).all())).toEqual(events);
  expect(upgraded.botobDelivery.getBinding(first.sessionId)).toEqual(first);
  expect([messageRoutes(), wakeRoutes()]).toEqual(kept);
});

test("a comment and a session have one route and one claim across connections, and a later recipient shares the event key", () => {
  const { first, second, eventId, routes } = setup();
  const another = open().botobDelivery.comments;
  expect(routes.addRoute(eventId, eventId, first)).toBe(true);
  expect(another.addRoute(eventId, eventId, first)).toBe(false);
  expect(another.addRoute(eventId, "another-key", second)).toBe(false);
  expect(another.claimDispatch(eventId, first.sessionId)).toMatchObject({ eventId, eventKey: eventId, claimedAt: expect.any(String), enqueue: null });
  expect(routes.claimDispatch(eventId, first.sessionId)).toBeNull();
  expect(routes.addRoute(eventId, eventId, second)).toBe(true);
  expect(routes.routesFor(eventId).map(({ sessionId }) => sessionId)).toEqual([first.sessionId, second.sessionId].sort());
});

test("a rebuild keeps the bindings, the comment routes and what became of them, and the message routes of an earlier build", () => {
  const { store, sender, bindings, first, second, eventId, routes } = setup();
  for (const recipient of [first, second]) {
    routes.addRoute(eventId, eventId, recipient);
    routes.claimDispatch(eventId, recipient.sessionId);
  }
  routes.settleEnqueue(eventId, first.sessionId, "queued", "waiting_for_idle");
  requestWithRoutes(store, sender, first);
  const kept = [routes.routesFor(eventId), messageRoutes(), wakeRoutes()];
  store.rebuildProjections();
  expect([routes.routesFor(eventId), messageRoutes(), wakeRoutes()]).toEqual(kept);
  expect(bindings.getBinding(first.sessionId)).toEqual(first);
  expect(routes.pendingReceipts()).toHaveLength(2);
  expect(peek((held) => held.query("PRAGMA foreign_key_check").all())).toEqual([]);
});

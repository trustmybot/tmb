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
  const routes = store.botobDelivery;
  for (const recipient of [first, second]) expect(routes.saveBinding(recipient)).toBe(true);
  const request = (recipients: BotobBinding[], eventKey = "event-abc") => store.transaction(() => {
    const { id } = store.messages.create(PLANNER, {
      kind: "request", fromSession: sender.sessionId, body: "TMB keeps this content",
      toSession: recipients.length === 1 ? recipients[0]!.sessionId : undefined,
    });
    for (const recipient of recipients) expect(routes.addRoute(id, eventKey, recipient)).toBe(true);
    return id;
  });
  return { store, sender, first, second, routes, request };
}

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
  const previousRoutes = peek((db) => db.query("SELECT * FROM message_routes").all());
  const store = open();
  expect(peek((db) => db.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expect(peek((db) => db.query(EVENTS_SQL).all())).toEqual(before);
  expect(peek((db) => db.query("SELECT * FROM message_routes").all())).toEqual(previousRoutes);
  expect(store.botobDelivery.pendingReceipts()).toEqual([]);
});

test.each([77, 76] as const)("downgraded v%i fixtures reopen with messages and events intact", (version) => {
  const { store, first, request } = setup();
  const id = request([first]);
  store.messageRoutes.add(id, first.sessionId, "botob");
  const legacyRoute = store.messageRoutes.get(id);
  expect(legacyRoute).not.toBeNull();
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
  expect(upgraded.messageRoutes.get(id)).toEqual(version === 77 ? legacyRoute : null);
  expect(upgraded.botobDelivery.getBinding(first.sessionId)).toBeNull();
  expect(upgraded.botobDelivery.routesForMessage(id)).toEqual([]);
});

test("new binding evidence for the same name does not change a chosen route", () => {
  const { store, routes, first, request } = setup();
  const id = request([first]);
  const accepted = { ...first, bindingRef: "replacement", verifiedAt: VERIFIED_LATER };
  expect(routes.saveBinding(accepted)).toBe(true);
  expect(routes.saveBinding(first)).toBe(false);
  expect(routes.saveBinding({ ...accepted, hostSessionId: "another-host", verifiedAt: "2026-12-31T00:00:00.000Z" })).toBe(false);
  expect(routes.removeBinding(first.sessionId, first.bindingRef)).toBe(false);
  expect(routes.getBinding(first.sessionId)).toEqual(accepted);
  expect(routes.routesForSession(first.sessionId)).toEqual(routes.routesForMessage(id));
  expect(routes.routesForMessage(id)).toEqual([{
    messageId: id, sessionId: first.sessionId, name: first.name, bindingRef: first.bindingRef,
    scope: first.scope, eventKey: "event-abc", claimedAt: null, enqueue: null, delivery: null,
    createdAt: expect.any(String), updatedAt: expect.any(String),
  }]);
  expect(routes.removeBinding(first.sessionId, accepted.bindingRef)).toBe(true);
  expect(routes.getBinding(first.sessionId)).toBeNull();
  expect(routes.routesForMessage(id)[0]?.bindingRef).toBe(first.bindingRef);
  expect(store.messages.get(id)?.body).toBe("TMB keeps this content");
});

test("worktree planners, child sessions and conflicting event keys cannot add routes", () => {
  const { store, routes, sender, first, second, request } = setup();
  const roleSessions = [
    { hostSessionId: "worker", role: "worker" },
    { hostSessionId: "child", role: "planner", parentId: sender.sessionId },
    { hostSessionId: "worktree-planner", role: "planner", startedInTask: "task-123" },
  ];
  for (const session of roleSessions) {
    const sessionId = store.sessions.openSession({ host: "host-a", ...session });
    expect(routes.saveBinding({ ...first, sessionId, hostSessionId: session.hostSessionId })).toBe(false);
    expect(routes.getBinding(sessionId)).toBeNull();
  }

  const id = request([first]);
  expect(routes.addRoute(id, "different-event", second)).toBe(false);
  expect(routes.routesForMessage(id)).toHaveLength(1);
});

test("a rollback drops both the request and selected recipient row", () => {
  const { store, routes, sender, first } = setup();
  let id = "";
  expect(() => store.transaction(() => {
    id = store.messages.create(PLANNER, { kind: "request", fromSession: sender.sessionId, body: "cancelled" }).id;
    expect(routes.addRoute(id, "rolled-back", first)).toBe(true);
    throw new Error("no route committed");
  })).toThrow("no route committed");
  expect(store.messages.get(id)).toBeNull();
  expect(routes.routesForMessage(id)).toEqual([]);
});

test("a Broadcast gives each recipient one dispatch claim across connections and restart", () => {
  const { store, routes, first, second, request } = setup();
  const id = request([first, second]);
  const another = open();
  expect(routes.addRoute(id, "another-key", first)).toBe(false);
  expect(routes.pendingReceipts()).toEqual([]);
  expect(another.botobDelivery.claimDispatch(id, first.sessionId)).toMatchObject({ claimedAt: expect.any(String), enqueue: null });
  expect(routes.claimDispatch(id, first.sessionId)).toBeNull();
  expect(routes.claimDispatch(id, second.sessionId)).toMatchObject({ eventKey: "event-abc" });
  expect(routes.settleEnqueue(id, second.sessionId, "target_changed")).toBe(true);
  for (const connection of [store, another]) { connection.close(); stores.delete(connection); }

  const reopened = open();
  expect(reopened.botobDelivery.claimDispatch(id, first.sessionId)).toBeNull();
  expect(reopened.botobDelivery.pendingReceipts()).toEqual([
    expect.objectContaining({ messageId: id, sessionId: first.sessionId, eventKey: "event-abc", enqueue: null }),
  ]);
  expect(reopened.botobDelivery.recordReceipt(id, first.sessionId, "host_written")).toBe(true);
  expect(reopened.botobDelivery.recordReceipt(id, second.sessionId, "host_accepted")).toBe(false);
  expect(reopened.botobDelivery.pendingReceipts()).toEqual([]);
  expect(reopened.botobDelivery.routesForMessage(id)).toEqual([
    expect.objectContaining({ sessionId: first.sessionId, enqueue: null, delivery: "host_written" }),
    expect.objectContaining({ sessionId: second.sessionId, enqueue: "target_changed", delivery: null }),
  ]);
});

test("delayed replies and receipts cannot undo newer dispatch or terminal evidence", () => {
  const { routes, first, request } = setup();
  const id = request([first]);
  expect(routes.recordReceipt(id, first.sessionId, "host_accepted")).toBe(false);
  expect(routes.settleEnqueue(id, first.sessionId, "not_sent")).toBe(false);
  expect(routes.claimDispatch(id, first.sessionId)).not.toBeNull();
  expect(routes.recordReceipt(id, first.sessionId, "dispatching")).toBe(true);
  expect(routes.settleEnqueue(id, first.sessionId, "queued", "waiting_for_host")).toBe(true);
  expect(routes.recordReceipt(id, first.sessionId, "queued")).toBe(false);
  expect(routes.routesForMessage(id)[0]).toMatchObject({ enqueue: "queued", delivery: "dispatching" });
  expect(routes.recordReceipt(id, first.sessionId, "host_accepted")).toBe(true);
  expect(routes.settleEnqueue(id, first.sessionId, "duplicate", "host_written")).toBe(false);
  expect(routes.recordReceipt(id, first.sessionId, "ambiguous")).toBe(false);
  expect(routes.routesForMessage(id)[0]).toMatchObject({ enqueue: "queued", delivery: "host_accepted" });
  expect(routes.pendingReceipts()).toEqual([]);
});

test("a rebuild keeps verified binding and route evidence while replaying the request", () => {
  const { store, routes, first, request } = setup();
  const id = request([first]);
  routes.claimDispatch(id, first.sessionId);
  routes.settleEnqueue(id, first.sessionId, "unknown");
  const evidence = routes.routesForMessage(id);
  store.rebuildProjections();
  expect(routes.getBinding(first.sessionId)).toEqual(first);
  expect(routes.routesForMessage(id)).toEqual(evidence);
  expect(routes.pendingReceipts()).toEqual(evidence);
  expect(store.messages.get(id)?.body).toBe("TMB keeps this content");
});

/** The event of a new comment, and the routes for comments with both recipients bound. */
function commentSetup() {
  const { store, first, second } = setup();
  const issueId = store.createIssue(PLANNER, { title: "Import" });
  const comment = store.appendComment(PLANNER, { issueId, kind: "note", body: "TMB keeps this comment" });
  return { store, first, second, eventId: store.history(comment)[0]!.id, routes: store.botobDelivery.comments };
}

test("version 79 upgrades to an empty table of comment routes, with bindings, message routes and events as they were", () => {
  const { store, first, request } = setup();
  const id = request([first]);
  store.botobDelivery.claimDispatch(id, first.sessionId);
  const kept = store.botobDelivery.routesForMessage(id);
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
  expect(upgraded.botobDelivery.routesForMessage(id)).toEqual(kept);
});

test("a comment and a session have one route and one claim across connections, and a later recipient shares the event key", () => {
  const { store, first, second, eventId, routes } = commentSetup();
  const another = open().botobDelivery.comments;
  expect(routes.addRoute(eventId, eventId, first)).toBe(true);
  expect(another.addRoute(eventId, eventId, first)).toBe(false);
  expect(another.addRoute(eventId, "another-key", second)).toBe(false);
  expect(another.claimDispatch(eventId, first.sessionId)).toMatchObject({ eventId, eventKey: eventId, claimedAt: expect.any(String), enqueue: null });
  expect(routes.claimDispatch(eventId, first.sessionId)).toBeNull();
  expect(routes.addRoute(eventId, eventId, second)).toBe(true);
  expect(routes.routesFor(eventId).map(({ sessionId }) => sessionId)).toEqual([first.sessionId, second.sessionId].sort());
  expect(store.botobDelivery.pendingReceipts()).toEqual([]);
});

test("a rebuild keeps the comment routes and what became of them", () => {
  const { store, first, second, eventId, routes } = commentSetup();
  for (const recipient of [first, second]) {
    routes.addRoute(eventId, eventId, recipient);
    routes.claimDispatch(eventId, recipient.sessionId);
  }
  routes.settleEnqueue(eventId, first.sessionId, "queued", "waiting_for_idle");
  const kept = routes.routesFor(eventId);
  store.rebuildProjections();
  expect(routes.routesFor(eventId)).toEqual(kept);
  expect(routes.pendingReceipts()).toHaveLength(2);
  expect(peek((held) => held.query("PRAGMA foreign_key_check").all())).toEqual([]);
});

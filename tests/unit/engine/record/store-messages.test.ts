// The names of sessions, the messages between them and what each is to be told of, as the record keeps them, and the schema step that
// adds them to a version-68 record (trustmybot/tmb#1146).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { renameSync } from "node:fs";
import { type DeliveryRule, type Message, type MessageState, openStore, SCHEMA_VERSION, type SessionNameSource, SHAPE_WRITER_KEY, type Store, ValueError } from "../../../../src/engine/record/index.ts";
import type { EventLog } from "../../../../src/engine/record/event-log.ts";
import { runStep, SCHEMA_STEPS } from "../../../../src/engine/record/schema.ts";
import { SessionRepository } from "../../../../src/engine/record/sessions.ts";
import { UsageRecorder } from "../../../../src/engine/record/usage-recorder.ts";
import { upgradeUserNotices } from "../../../../src/engine/record/upgrade-user-notices.ts";
import { besidesConversation, besidesUsage, dbPath, downgradeConversationsToV78, downgradeMessagesToV68, EVENTS_SQL, expectRebuildEqual, HUMAN, openTestStore, peek, PLANNER, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const session = (s: Store, name: string): string => s.openSession({ host: "host-a", hostSessionId: name, role: "planner" });
/** An open record with three planner sessions and the event of an outside change. */
function setUp(): { s: Store; a: string; b: string; c: string; change: string } {
  const s = (store = openTestStore());
  const [a, b, c] = ["a", "b", "c"].map((name) => session(s, name)) as [string, string, string];
  s.createIssue(HUMAN, { title: "Outside", body: "" });
  return { s, a, b, c, change: s.newestEventId()! };
}
const deliveries = () => peek((db) => db.query("SELECT * FROM deliveries ORDER BY session_id, event_id").all());

test("a v68 record upgraded keeps every row and both told-through keys, and has a fresh record's schema", () => {
  const current = openTestStore();
  session(current, "a");
  const issue = current.createIssue(HUMAN, { title: "One", body: "text" });
  current.updateIssue(HUMAN, issue, { title: "Two" });
  const told = current.newestEventId()!;
  current.close();
  const schema = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all();
  // The upgrade signs the record's shape again; every other row is compared.
  const rows = (db: Database) => ({
    ...Object.fromEntries(["issues", "search"].map((table) => [table, db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all()])),
    events: db.query(EVENTS_SQL).all(),
    sessions: db.query("SELECT * FROM sessions ORDER BY id").all().map(besidesConversation).map(besidesUsage),
    meta: db.query("SELECT * FROM meta WHERE key != ? ORDER BY key").all(SHAPE_WRITER_KEY),
  });
  const fresh = peek(schema);
  const db = new Database(dbPath);
  try {
    downgradeMessagesToV68(db);
    db.query("INSERT INTO meta (key, value) VALUES ('planner_told_through', json_quote(?1)), ('pending_told_through', json_quote(?1))").run(told);
    db.run("PRAGMA user_version = 68");
  } finally {
    db.close();
  }
  expect(peek(schema)).not.toEqual(fresh);
  const old = peek(rows);
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(schema)).toEqual(fresh);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expect(peek(rows)).toEqual(old);
  expect([store.plannerToldThrough(), store.pendingToldThrough()]).toEqual([told, told]);
  expect(deliveries()).toEqual([]);
  expectRebuildEqual(store);
});

test("a record from before the user's notices opens with every message, thread and delivery as it was, and then takes one", () => {
  const { s, a, b, c, change } = setUp();
  const notice = s.messages.create(PLANNER, { kind: "notice", fromSession: a, body: "Hold merges" });
  s.deliveries.add(s.newestEventId()!, [b, c].map((sessionId) => ({ sessionId, messageId: notice.id })));
  s.deliveries.markTold(b, [s.newestEventId()!]);
  const lifted = s.messages.create(PLANNER, { kind: "notice", fromSession: b, body: "Over" });
  s.messages.update(PLANNER, lifted.id, { state: "lifted" });
  const { request } = s.messages.claimChange(PLANNER, { aboutEvent: change }, b);
  s.deliveries.add(change, [{ sessionId: a, rule: "all" }]);
  const answer = s.messages.create(PLANNER, { kind: "answer", threadId: request.id, fromSession: b, toSession: a, body: "Done" });
  s.deliveries.add(s.newestEventId()!, [{ sessionId: a, messageId: answer.id }]);
  s.messages.update(PLANNER, request.id, { state: "completed" });
  s.messages.create(PLANNER, { kind: "request", fromSession: a, toSession: c, issueId: s.createIssue(HUMAN, { title: "Mine", body: "" }), body: "Review it" });
  s.close();
  const old = new Database(dbPath);
  try {
    downgradeConversationsToV78(old);
  } finally {
    old.close();
  }
  const TABLES = ["issues", "sessions", "events", "messages", "deliveries"];
  const rows = (db: Database) => ({
    ...Object.fromEntries(TABLES.map((table) => [table, db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all()])),
    events: db.query(EVENTS_SQL).all(),
    sessions: db.query("SELECT * FROM sessions ORDER BY id").all().map(besidesConversation).map(besidesUsage),
  }) as Record<string, unknown[]>;
  const messagesSchema = (db: Database) => db.query("SELECT type, name, sql FROM sqlite_master WHERE tbl_name IN ('messages', 'deliveries') ORDER BY type, name").all();
  const held = peek(rows);
  const fresh = peek(messagesSchema);
  expect([held.messages!.length, held.deliveries!.length]).toEqual([5, 4]);

  // The record as the build before made it: its own steps, with these rows.
  const newer = `${dbPath}.newer`;
  renameSync(dbPath, newer);
  const before = SCHEMA_STEPS.indexOf(upgradeUserNotices);
  const db = new Database(dbPath, { create: true });
  try {
    for (const step of SCHEMA_STEPS.slice(0, before)) runStep(db, step);
    db.query("ATTACH ? AS newer").run(newer);
    db.run("PRAGMA foreign_keys = OFF");
    for (const table of ["repos", "search", ...TABLES]) {
      const columns = (db.query("SELECT name FROM pragma_table_info(?)").all(table) as { name: string }[]).map(({ name }) => name).join(", ");
      db.run(`INSERT INTO main.${table} (${columns}) SELECT ${columns} FROM newer.${table}`);
    }
    db.run(`PRAGMA user_version = ${before}`);
    expect(() => db.run("UPDATE messages SET from_session = NULL")).toThrow("NOT NULL");
  } finally {
    db.close();
  }

  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(rows)).toEqual(held);
  expect(peek(messagesSchema)).toEqual(fresh);
  expect(peek((now) => now.query("PRAGMA foreign_key_check").all())).toEqual([]);
  expect(store.messages.get(answer.id)!.threadId).toBe(request.id);
  const sent = store.messages.create(HUMAN, { kind: "notice", fromSession: null, body: "Hold" });
  expect([notice, sent].map(({ id }) => store!.messages.get(id))).toMatchObject([{ state: "active", fromSession: a }, { state: "active", fromSession: null }]);
  expect(() => store!.deliveries.add(change, [{ sessionId: b, messageId: "none" }])).toThrow("FOREIGN KEY");
  expectRebuildEqual(store);
});

test("when sessions were last active is read from an index, and no events table is scanned", () => {
  const { s, a, b } = setUp();
  let asked = "";
  peek((db) => {
    const log = { db: { query: (sql: string) => db.query((asked = sql)) } } as unknown as EventLog;
    expect(new SessionRepository(log, s.modelRequests, new UsageRecorder(log, s.modelRequests)).lastEventsAt([a, b])).toEqual(s.sessions.lastEventsAt([a, b]));
    const plan = (db.query(`EXPLAIN QUERY PLAN ${asked}`).all(JSON.stringify([a, b])) as { detail: string }[]).map(({ detail }) => detail);
    expect(plan).toContainEqual(expect.stringMatching(/^SEARCH events USING COVERING INDEX idx_events_actor_session /));
    expect(plan.filter((detail) => detail.startsWith("SCAN events"))).toEqual([]);
  });
});

test("a rebuild gives the same sessions and messages, and leaves every delivery as it was", () => {
  const { s, a, b, c, change } = setUp();
  s.sessions.setName(PLANNER, a, "billing", "user");
  s.sessions.setHostName(PLANNER, a, "Session 1");
  s.conversations.join(PLANNER, b, s.conversations.ofSession(a)!.id);
  const notice = s.messages.create(PLANNER, { kind: "notice", fromSession: a, body: "Hold merges" });
  const noticeEvent = s.newestEventId()!;
  const { request } = s.messages.claimChange(PLANNER, { aboutEvent: change }, b);
  const answer = s.messages.create(PLANNER, { kind: "answer", threadId: request.id, fromSession: b, toSession: a, body: "Done" });
  s.messages.update(PLANNER, request.id, { state: "completed" });
  s.deliveries.add(change, [{ sessionId: c, rule: "all" }, { sessionId: b, rule: "worked" }]);
  s.deliveries.add(noticeEvent, [{ sessionId: b, messageId: notice.id }, { sessionId: c, messageId: notice.id }]);
  s.deliveries.markTold(b, [change]);
  const before = deliveries();
  expect(before).toHaveLength(4);
  expectRebuildEqual(s);
  expect(deliveries()).toEqual(before);
  expect([request, answer].map(({ id }) => s.messages.get(id))).toMatchObject([{ kind: "request", state: "completed", heldBy: b }, { kind: "answer", state: null, heldBy: null }]);
});

describe("a conversation's name", () => {
  const read = (s: Store, id: string) => {
    const { name, nameSource, hostName } = s.getSession(id)!;
    return [name, nameSource, hostName];
  };

  test("stays when its host calls the session something else, which another conversation may be called too", () => {
    const { s, a, b } = setUp();
    expect(read(s, a)).toEqual([null, null, null]);
    s.sessions.setName(PLANNER, a, "billing", "host");
    for (const id of [a, b]) for (const hostName of ["Billing", "Session 4"]) s.sessions.setHostName(PLANNER, id, hostName);
    expect([read(s, a), read(s, b)]).toEqual([["billing", "host", "Session 4"], [null, null, "Session 4"]]);
    const conversation = s.conversations.ofSession(a)!.id;
    const events = s.history(conversation).length;
    s.sessions.setName(PLANNER, a, "billing", "host");
    s.sessions.setHostName(PLANNER, a, "Session 4");
    expect(s.history(conversation)).toHaveLength(events);
    expect(() => s.sessions.setName(PLANNER, a, " ", "tmb")).toThrow("non-blank");
    expect(() => s.sessions.setName(PLANNER, a, "x", "agent" as SessionNameSource)).toThrow(ValueError);
  });

  test("is refused when another conversation has it in another case, a closed one too, and the refusal names that one", () => {
    const { s, a, b } = setUp();
    s.sessions.setName(PLANNER, a, "billing", "tmb");
    s.endSession("host-a", "a");
    expect(() => s.sessions.setName(HUMAN, b, "Billing", "user")).toThrow(`conversation ${s.conversations.ofSession(a)!.id} has the name "billing" already`);
    expect(read(s, b)).toEqual([null, null, null]);
    s.sessions.setName(HUMAN, a, "Billing", "user");
    expect(read(s, a)).toEqual(["Billing", "user", null]);
    const db = new Database(dbPath);
    try {
      expect(() => db.query("UPDATE conversations SET name = 'BILLING' WHERE id = ?").run(s.conversations.ofSession(b)!.id)).toThrow("UNIQUE");
    } finally {
      db.close();
    }
  });

  test("moves with the session that joins an unnamed conversation, with where it came from, and a rebuild gives the same", () => {
    const { s, a, b } = setUp();
    s.sessions.setName(HUMAN, a, "billing", "user");
    s.sessions.setHostName(PLANNER, a, "Session 1");
    s.sessions.setHostName(PLANNER, b, "Session 2");
    s.conversations.join(PLANNER, a, s.conversations.ofSession(b)!.id);
    expect(read(s, b)).toEqual(["billing", "user", "Session 2"]);
    expectRebuildEqual(s);
    expect(read(s, a)).toEqual(["billing", "user", "Session 2"]);
  });
});

describe("a claim", () => {
  test("of a request goes to the first of two, also from another connection, and the second is told who holds it", () => {
    const { s, a, b, c } = setUp();
    const { id } = s.messages.create(PLANNER, { kind: "request", fromSession: a, body: "Who can fix this?" });
    const second = openTestStore();
    try {
      expect(s.messages.claim(PLANNER, id, b)).toMatchObject({ claimed: true, request: { state: "working", heldBy: b } });
      expect(second.messages.claim(PLANNER, id, c)).toMatchObject({ claimed: false, request: { state: "working", heldBy: b } });
    } finally {
      second.close();
    }
    expect(s.messages.claim(PLANNER, id, b).claimed).toBe(true);
    s.messages.update(PLANNER, id, { state: "completed" });
    expect(s.messages.claim(PLANNER, id, b).claimed).toBe(false);
    expect(s.history(id)).toHaveLength(3);
    const notice = s.messages.create(PLANNER, { kind: "notice", fromSession: a, body: "Hold" });
    expect(() => s.messages.claim(PLANNER, notice.id, b)).toThrow(`no request ${notice.id}`);
  });

  test("of an outside change goes to the first of two, and takes up a request about it that none has claimed", () => {
    const { s, a, b, c, change } = setUp();
    const asked = s.messages.create(PLANNER, { kind: "request", fromSession: a, aboutEvent: change });
    expect(s.messages.claimChange(PLANNER, { aboutEvent: change }, b)).toMatchObject({ claimed: true, request: { id: asked.id, heldBy: b } });
    expect(s.messages.claimChange(PLANNER, { aboutEvent: change }, c)).toMatchObject({ claimed: false, request: { id: asked.id, heldBy: b } });
  });

  test.each(["canceled", "rejected", "failed"] as const)("of an outside change can be made again once its request was %s", (state) => {
    const { s, b, c, change } = setUp();
    const first = s.messages.claimChange(PLANNER, { aboutEvent: change }, b).request;
    expect(() => s.messages.create(PLANNER, { kind: "request", fromSession: c, aboutEvent: change })).toThrow("UNIQUE");
    s.messages.update(PLANNER, first.id, { state });
    const again = s.messages.claimChange(PLANNER, { aboutEvent: change }, c);
    expect(again).toMatchObject({ claimed: true, request: { heldBy: c, state: "working" } });
    expect(again.request.id).not.toBe(first.id);
    expectRebuildEqual(s);
  });

  test("of an outside change whose request was completed is refused", () => {
    const { s, b, c, change } = setUp();
    const { request } = s.messages.claimChange(PLANNER, { aboutEvent: change }, b);
    s.messages.update(PLANNER, request.id, { state: "completed" });
    expect(s.messages.claimChange(PLANNER, { aboutEvent: change }, c)).toMatchObject({ claimed: false, request: { id: request.id, heldBy: b } });
  });
});

test("the open claims are the requests about a change, claimed or handed over, and none with a text of its own", () => {
  const { s, a, b, c, change } = setUp();
  s.messages.create(PLANNER, { kind: "notice", fromSession: a, body: "Hold" });
  s.messages.claim(PLANNER, s.messages.create(PLANNER, { kind: "request", fromSession: a, body: "One" }).id, b);
  const { request } = s.messages.claimChange(PLANNER, { aboutEvent: change }, b);
  const issue = s.createIssue(HUMAN, { title: "Mine", body: "" });
  const handed = s.messages.create(PLANNER, { kind: "request", fromSession: a, toSession: c, aboutEvent: s.history(issue)[0]!.id });
  const open = () => s.messages.openClaims().map(({ id }) => id);
  expect(open()).toEqual([request.id, handed.id]);
  s.messages.update(PLANNER, request.id, { heldBy: c });
  s.messages.update(PLANNER, request.id, { heldBy: c });
  expect(s.messages.get(request.id)).toMatchObject({ state: "working", heldBy: c });
  expect(s.history(request.id)).toHaveLength(2);
  s.messages.update(PLANNER, request.id, { state: "completed" });
  expect(open()).toEqual([handed.id]);
});

describe("a delivery", () => {
  test("is one a session and event: a row that exists stays as it is", () => {
    const { s, a, b, change } = setUp();
    s.deliveries.add(change, [{ sessionId: a, rule: "doing" }]);
    s.deliveries.markTold(a, [change]);
    const [told] = deliveries();
    s.deliveries.add(change, [{ sessionId: a, rule: "all" }, { sessionId: b, rule: "all" }, { sessionId: b, rule: "label" }]);
    expect(deliveries()).toEqual([told, expect.objectContaining({ session_id: b, rule: "all", told_at: null })]);
  });

  test("is untold in the order of the events until it is marked, and only an untold one can be taken back", () => {
    const { s, a, b, change } = setUp();
    const notice = s.messages.create(PLANNER, { kind: "notice", fromSession: a, body: "Hold" });
    const told = () => s.deliveries.ofEvents([created]).filter(({ toldAt }) => toldAt !== null);
    const created = s.newestEventId()!;
    s.deliveries.add(created, [a, b].map((sessionId) => ({ sessionId, messageId: notice.id })));
    s.deliveries.add(change, [{ sessionId: b, rule: "all" }]);
    expect(s.deliveries.untold(b).map(({ eventId }) => eventId)).toEqual([change, created]);
    expect(told()).toEqual([]);
    s.deliveries.markTold(b, [created]);
    expect(s.deliveries.untold(b).map(({ eventId }) => eventId)).toEqual([change]);
    expect(told()).toEqual([expect.objectContaining({ sessionId: b, eventId: created, rule: null, toldAt: expect.any(String) })]);
    expect([s.deliveries.removeUntold(b, created), s.deliveries.removeUntold(b, change), s.deliveries.removeUntold(b, change)]).toEqual([false, true, false]);
    expect(deliveries()).toHaveLength(2);
  });

  test("names a session, an event and a message the record holds, and a rule on the list", () => {
    const { s, a, change } = setUp();
    expect(() => s.deliveries.add(change, [{ sessionId: "none", rule: "all" }])).toThrow("FOREIGN KEY");
    expect(() => s.deliveries.add("none", [{ sessionId: a, rule: "all" }])).toThrow("FOREIGN KEY");
    expect(() => s.deliveries.add(change, [{ sessionId: a, messageId: "none" }])).toThrow("FOREIGN KEY");
    expect(() => s.deliveries.add(change, [{ sessionId: a, rule: "guess" as DeliveryRule }])).toThrow(ValueError);
    expect(deliveries()).toEqual([]);
  });
});

describe("the schema refuses", () => {
  /** Writes one row straight to the table, past the repositories, and undoes it. */
  function insert(table: string, row: Record<string, string | null>): void {
    const db = new Database(dbPath);
    try {
      db.run("BEGIN");
      const columns = Object.keys(row);
      db.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(row));
      db.run("ROLLBACK");
    } finally {
      db.close();
    }
  }
  const STATES: Record<string, (MessageState | null)[]> = {
    notice: ["active", "lifted"],
    request: ["submitted", "working", "completed", "canceled", "failed", "rejected"],
    answer: [null],
  };
  const message = (row: Record<string, string | null>) => ({ id: "m", thread_id: "m", from_session: "a", to_session: "b", body: "text", held_by: null, created_by: "{}", created_at: "t", updated_at: "t", ...row });

  test("a state that does not fit the kind", () => {
    setUp();
    for (const [kind, own] of Object.entries(STATES)) {
      for (const state of Object.values(STATES).flat()) {
        const write = () => insert("messages", message({ kind, state, held_by: kind === "request" ? "a" : null }));
        if (own.includes(state)) expect(write).not.toThrow();
        else expect(write).toThrow("CHECK");
      }
    }
    expect(() => insert("messages", message({ kind: "chat", state: null }))).toThrow("CHECK");
  });

  test.each([
    ["both a body and an event", { kind: "request", state: "submitted", about_event: "e" }],
    ["neither a body nor an event", { kind: "request", state: "submitted", body: null }],
    ["a notice about an event", { kind: "notice", state: "active", body: null, about_event: "e" }],
    ["an answer about an event", { kind: "answer", state: null, body: null, about_event: "e" }],
    ["an answer to no session", { kind: "answer", state: null, to_session: null }],
    ["a notice that is held", { kind: "notice", state: "active", held_by: "a" }],
    ["an answer that is held", { kind: "answer", state: null, held_by: "a" }],
    ["work nobody holds", { kind: "request", state: "working" }],
  ] as [string, Record<string, string | null>][])("%s", (_, row) => {
    setUp();
    expect(() => insert("messages", message(row))).toThrow("CHECK");
  });

  test("a message from no session, but for a notice the user made", () => {
    setUp();
    const from = (row: Record<string, string | null>) => () => insert("messages", message({ from_session: null, to_session: null, ...row }));
    const [user, agent] = ['{"kind":"human"}', '{"kind":"agent","role":"planner","host":"human"}'];
    expect(from({ kind: "notice", state: "active", created_by: user })).not.toThrow();
    for (const created_by of [agent, "{}"]) expect(from({ kind: "notice", state: "active", created_by })).toThrow("CHECK");
    expect(from({ kind: "request", state: "submitted", created_by: user })).toThrow("CHECK");
    expect(from({ kind: "answer", state: null, to_session: "b", created_by: user })).toThrow("CHECK");
  });

  test("a delivery with both a rule and a message, or neither", () => {
    setUp();
    const row = { session_id: "a", event_id: "e", created_at: "t" };
    expect(() => insert("deliveries", { ...row, rule: "all", message_id: "m" })).toThrow("CHECK");
    expect(() => insert("deliveries", row)).toThrow("CHECK");
    expect(() => insert("deliveries", { ...row, rule: "all" })).not.toThrow();
  });
});

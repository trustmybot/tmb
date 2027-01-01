// Schema version 79: a version 78 record gets a conversation for each chain of planner sessions a clear linked and for each other planner
// session, written with events, so that a rebuild gives the same rows. No session, cost, message, delivery or older event is lost.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { newId } from "../../../../src/engine/platform/index.ts";
import { type Store, openStore } from "../../../../src/engine/record/index.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { openedStore } from "../../../lib/record.ts";
import { besidesConversation, besidesUsage, dbPath, EVENTS_SQL, expectRebuildEqual, peek, PLANNER, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const AT = "2026-12-01T00:00:00.000Z";
const COST = [{ model: "claude-opus-5-6", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }];
type Row = Record<string, string | null>;

/** Writes rows and events as version 78 did, whose columns today's projection no longer fills. */
class Older {
  constructor(private readonly db: Database) {}

  private event(kind: string, id: string, type: string, data: object): string {
    const event = newId((this.db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined);
    this.db
      .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, at) VALUES (?, ?, ?, ?, ?, 'agent', 'planner', 'host-a', ?)")
      .run(event, kind, id, type, JSON.stringify(data), AT);
    return event;
  }

  private insert(table: string, row: Row): void {
    const columns = Object.keys(row);
    this.db.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(row));
  }

  session(hostSessionId: string, { role = "planner", startedIn = {}, ...changes }: { role?: string; startedIn?: object; areas?: string[]; name?: string; name_source?: string; host_name?: string; continues_id?: string } = {}): string {
    const id = newId();
    const made = { host: "host-a", host_session_id: hostSessionId, role, started_at: AT, tmb_version: "2.0.0" };
    this.event("session", id, "created", { ...made, ...startedIn });
    this.event("session", id, "updated", { cost: COST });
    if (Object.keys(changes).length > 0) this.event("session", id, "updated", changes);
    const { areas, ...texts } = changes;
    this.insert("sessions", { id, ...made, cost: JSON.stringify(COST), ...texts, ...(areas === undefined ? {} : { areas: JSON.stringify(areas) }), created_by: JSON.stringify(PLANNER), created_at: AT, updated_at: AT });
    return id;
  }

  notice(from: string, to: string): void {
    const id = newId();
    const made = { thread_id: id, kind: "notice", from_session: from, body: "Hold merges", state: "active" };
    const event = this.event("message", id, "created", made);
    this.insert("messages", { id, ...made, created_by: JSON.stringify(PLANNER), created_at: AT, updated_at: AT });
    this.insert("deliveries", { session_id: to, event_id: event, message_id: id, created_at: AT, told_at: null });
  }
}

/** Opens a version 78 record that `write` filled, checking that everything but the conversations is as it was. */
function upgraded(write: (older: Older) => void): Store {
  const db = new Database(dbPath, { create: true });
  try {
    for (const step of SCHEMA_STEPS.slice(0, 78)) runStep(db, step);
    db.run("PRAGMA user_version = 78");
    write(new Older(db));
  } finally {
    db.close();
  }
  const read = (held: Database) => ({
    sessions: held.query("SELECT * FROM sessions ORDER BY id").all().map(besidesConversation).map(besidesUsage),
    messages: held.query("SELECT * FROM messages ORDER BY id").all(),
    deliveries: held.query("SELECT * FROM deliveries ORDER BY event_id").all(),
    events: held.query(EVENTS_SQL).all(),
  });
  const before = peek(read);
  store = openedStore(openStore(dbPath, { create: false }));
  expect(peek(read)).toEqual(before);
  expect(peek((held) => held.query("PRAGMA foreign_key_check").all())).toEqual([]);
  return store;
}

const conversations = () => peek((db) => db.query("SELECT * FROM conversations ORDER BY id").all());

test("each chain of planner sessions gets one conversation with what its newest holds, each other planner session its own, and a worker's or a reviewer's none", () => {
  const ids: Record<string, string> = {};
  const s = upgraded((older) => {
    ids.first = older.session("first", { host_name: "Old name" });
    ids.second = older.session("second", { continues_id: ids.first, host_name: "Older name" });
    ids.third = older.session("third", { continues_id: ids.second, name: "billing", name_source: "user", host_name: "Billing", areas: ["area/billing"] });
    ids.single = older.session("single", { name: "release", name_source: "host" });
    ids.plain = older.session("plain");
    ids.worker = older.session("worker", { role: "worker", name: "helper", name_source: "tmb" });
    ids.reviewer = older.session("reviewer", { role: "reviewer" });
    ids.inTask = older.session("inTask", { startedIn: { started_in_task: newId() } });
    ids.inReview = older.session("inReview", { startedIn: { started_in_review: newId() } });
    older.notice(ids.first, ids.single);
  });
  const of = (name: string) => s.conversations.ofSession(ids[name]!);
  expect(of("first")).toMatchObject({ host: "host-a", hostConversationId: null, name: "billing", nameSource: "user", hostName: "Billing", areas: ["area/billing"], sessionId: ids.third!, sessionIds: [ids.first!, ids.second!, ids.third!] });
  expect([of("second")!.id, of("third")!.id]).toEqual([of("first")!.id, of("first")!.id]);
  expect(of("single")).toMatchObject({ name: "release", nameSource: "host", hostName: null, areas: [], sessionIds: [ids.single!] });
  expect(of("plain")).toMatchObject({ name: null, sessionIds: [ids.plain!] });
  expect(["worker", "reviewer", "inTask", "inReview"].map(of)).toEqual([null, null, null, null]);
  expect(conversations()).toHaveLength(3);
  expect([...s.sessions.namesEverUsed()].toSorted()).toEqual(["billing", "helper", "release"]);
  const [notice] = s.deliveries.untold(ids.single!);
  expect(s.messages.get(notice!.messageId!)).toMatchObject({ fromSession: ids.third!, fromConversationId: of("first")!.id });
  expect(s.deliveries.untold(ids.single!)).toHaveLength(1);
  expect(s.getSession(ids.first!)!.cost).toMatchObject([{ model: "claude-opus-5-6", inputTokens: 10 }]);
  expectRebuildEqual(s);
});

test("a chain that a claim broke gives each planner session left in it a conversation of its own", () => {
  const ids: string[] = [];
  const s = upgraded((older) => {
    ids.push(older.session("a"));
    ids.push(older.session("b", { continues_id: ids[0]!, role: "worker" }));
    ids.push(older.session("c", { continues_id: ids[1]! }));
  });
  expect(ids.map((id) => s.conversations.ofSession(id)?.sessionIds ?? null)).toEqual([[ids[0]!], null, [ids[2]!]]);
  expectRebuildEqual(s);
});

test("a record with no planner session gets no conversation and no event", () => {
  const s = upgraded((older) => void older.session("worker", { role: "worker" }));
  expect(conversations()).toEqual([]);
  expect(peek((db) => db.query("SELECT count(*) AS n FROM events WHERE actor_source = 'upgrade'").get())).toEqual({ n: 0 });
  expectRebuildEqual(s);
});

// What each planner session is to be told of (trustmybot/tmb#1146): one row per session and event, for the news by the rule that chose
// the session, for a message by the message. Like sync_state it is not folded from events, as being told is no change to the work: a
// rebuild leaves the rows as they are. Who is to be told is decided elsewhere; this file only keeps the rows.
import type { EventLog } from "./event-log.ts";
import { assertOneOf, DELIVERY_RULES, type DeliveryRule } from "./values.ts";

export type Delivery = {
  sessionId: string;
  eventId: string;
  /** The message its event is about; null on news. */
  messageId: string | null;
  /** The rule that chose the session for the news; null on a message. */
  rule: DeliveryRule | null;
  createdAt: string;
  /** When the session was told; null until then. */
  toldAt: string | null;
};

/** The session an event is delivered to, and why: the rule that chose it, or the message the event is about. */
export type NewDelivery = { sessionId: string } & ({ rule: DeliveryRule; messageId?: undefined } | { messageId: string; rule?: undefined });

type DeliveryRow = { session_id: string; event_id: string; message_id: string | null; rule: DeliveryRule | null; created_at: string; told_at: string | null };

const toDelivery = (row: DeliveryRow): Delivery => ({
  sessionId: row.session_id,
  eventId: row.event_id,
  messageId: row.message_id,
  rule: row.rule,
  createdAt: row.created_at,
  toldAt: row.told_at,
});

/** Whether another session of the conversation of the session ?1 has a delivery of the event `event`, as `such` says. */
const givenInConversation = (event: string, such = "1"): string =>
  `EXISTS (SELECT 1 FROM deliveries given JOIN sessions other ON other.id = given.session_id WHERE given.event_id = ${event} AND ${such} AND other.id <> ?1 AND other.conversation_id = (SELECT conversation_id FROM sessions WHERE id = ?1))`;

/** Gives what some sessions were not told of yet to another, but for what that one has already. */
export function moveUntold(log: EventLog, fromIds: readonly string[], toId: string): void {
  log.write(() => log.db.query("UPDATE OR IGNORE deliveries SET session_id = ? WHERE session_id IN (SELECT value FROM json_each(?)) AND told_at IS NULL").run(toId, JSON.stringify(fromIds)));
}

export class DeliveryRepository {
  constructor(private readonly log: EventLog) {}

  /** Adds the event's deliveries, all or none; a session that has one of the event keeps it as it is, and news that its conversation has is not given to it again. */
  add(eventId: string, deliveries: readonly NewDelivery[]): void {
    for (const { rule } of deliveries) if (rule !== undefined) assertOneOf("a delivery's rule", DELIVERY_RULES, rule);
    this.log.write(() => {
      const insert = this.log.db.query(`INSERT INTO deliveries (session_id, event_id, message_id, rule, created_at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE ?4 IS NULL OR NOT ${givenInConversation("?2")} ON CONFLICT (session_id, event_id) DO NOTHING`);
      for (const { sessionId, messageId, rule } of deliveries) insert.run(sessionId, eventId, messageId ?? null, rule ?? null, this.log.now());
    });
  }

  /** What the session was not told of yet, in the order of the events; news that another session of its conversation was told of is left out. */
  untold(sessionId: string): Delivery[] {
    return (this.log.db.query(`SELECT * FROM deliveries WHERE session_id = ?1 AND told_at IS NULL AND (rule IS NULL OR NOT ${givenInConversation("deliveries.event_id", "given.told_at IS NOT NULL")}) ORDER BY event_id`).all(sessionId) as DeliveryRow[]).map(toDelivery);
  }

  /**
   * The news that no session was told of and that no request holds, as every session's deliveries of it, offers included. The end of a run
   * is left out: it concerns only the planner that started the run, so no other session is offered it.
   * It starts from the untold deliveries and asks the index on events once for each, so the ones told, which only grow in number, cost nothing.
   */
  toldToNone(): Delivery[] {
    const told = "SELECT 1 FROM deliveries other WHERE other.event_id = picked.event_id AND other.told_at IS NOT NULL";
    const claimed = "SELECT 1 FROM messages WHERE about_event = picked.event_id AND state NOT IN ('canceled', 'rejected', 'failed')";
    const isRunEnd = "SELECT 1 FROM events WHERE events.id = picked.event_id AND events.record_kind = 'run'";
    // The "+" keeps SQLite from reading every delivery through the index on events to save the sort.
    const rows = this.log.db.query(`SELECT * FROM deliveries picked WHERE told_at IS NULL AND rule IS NOT NULL AND NOT EXISTS (${told}) AND NOT EXISTS (${claimed}) AND NOT EXISTS (${isRunEnd}) ORDER BY +event_id, session_id`).all();
    return (rows as DeliveryRow[]).map(toDelivery);
  }

  /** Marks the session as told of these events now; one it was told of before keeps its time. */
  markTold(sessionId: string, eventIds: readonly string[]): void {
    this.log.write(() =>
      this.log.db.query("UPDATE deliveries SET told_at = ? WHERE session_id = ? AND told_at IS NULL AND event_id IN (SELECT value FROM json_each(?))").run(this.log.now(), sessionId, JSON.stringify(eventIds)),
    );
  }

  /** Every session's deliveries of these events, told or not. */
  ofEvents(eventIds: readonly string[]): Delivery[] {
    const rows = this.log.db.query("SELECT * FROM deliveries WHERE event_id IN (SELECT value FROM json_each(?)) ORDER BY event_id, session_id").all(JSON.stringify(eventIds));
    return (rows as DeliveryRow[]).map(toDelivery);
  }

  /** Every session's deliveries of the message, told or not, in the order of the events. */
  ofMessage(messageId: string): Delivery[] {
    return (this.log.db.query("SELECT * FROM deliveries WHERE message_id = ? ORDER BY event_id, session_id").all(messageId) as DeliveryRow[]).map(toDelivery);
  }

  /** The deliveries of the message that sessions were told of, in the order of the events. */
  toldOf(messageId: string): Delivery[] {
    return (this.log.db.query("SELECT * FROM deliveries WHERE message_id = ? AND told_at IS NOT NULL ORDER BY event_id, session_id").all(messageId) as DeliveryRow[]).map(toDelivery);
  }

  /** Takes back a delivery the session was not told of yet; false when there is none. */
  removeUntold(sessionId: string, eventId: string): boolean {
    return this.log.write(() => this.log.db.query("DELETE FROM deliveries WHERE session_id = ? AND event_id = ? AND told_at IS NULL").run(sessionId, eventId).changes > 0);
  }

  /** Takes back what sessions were not told of the message yet: one session's, or everyone's. */
  removeUntoldOf(messageId: string, sessionId: string | null = null): void {
    this.log.write(() => this.log.db.query("DELETE FROM deliveries WHERE message_id = ?1 AND told_at IS NULL AND (?2 IS NULL OR session_id = ?2)").run(messageId, sessionId));
  }
}

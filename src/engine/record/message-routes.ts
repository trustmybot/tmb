// The requests whose wake goes through another program than tmb: one row per request, written with it, before anything is sent. Like
// `deliveries` it is not folded from events, and a rebuild leaves the rows as they are. A request with no row takes tmb's own wake.
import type { EventLog } from "./event-log.ts";
import { assertOneOf, MESSAGE_ROUTE_OUTCOMES, type MessageRouteOutcome, type MessageTransport } from "./values.ts";

export type MessageRoute = { messageId: string; sessionId: string; transport: MessageTransport; outcome: MessageRouteOutcome; createdAt: string; updatedAt: string };

type MessageRouteRow = { message_id: string; session_id: string; transport: MessageTransport; outcome: MessageRouteOutcome; created_at: string; updated_at: string };

export class MessageRouteRepository {
  constructor(private readonly log: EventLog) {}

  /** Keeps that the request's wake to the session goes by `transport`, and is about to be sent. */
  add(messageId: string, sessionId: string, transport: MessageTransport): void {
    const now = this.log.now();
    this.log.write(() => this.log.db.query("INSERT INTO message_routes (message_id, session_id, transport, outcome, created_at, updated_at) VALUES (?, ?, ?, 'sending', ?, ?)").run(messageId, sessionId, transport, now, now));
  }

  /** Keeps how the send ended; an outcome kept before stays. */
  settle(messageId: string, outcome: Exclude<MessageRouteOutcome, "sending">): void {
    assertOneOf("a route's outcome", MESSAGE_ROUTE_OUTCOMES, outcome);
    this.log.write(() => this.log.db.query("UPDATE message_routes SET outcome = ?, updated_at = ? WHERE message_id = ? AND outcome = 'sending'").run(outcome, this.log.now(), messageId));
  }

  get(messageId: string): MessageRoute | null {
    const row = this.log.db.query("SELECT * FROM message_routes WHERE message_id = ?").get(messageId) as MessageRouteRow | null;
    return row === null ? null : { messageId: row.message_id, sessionId: row.session_id, transport: row.transport, outcome: row.outcome, createdAt: row.created_at, updatedAt: row.updated_at };
  }
}

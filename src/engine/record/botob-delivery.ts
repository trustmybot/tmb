import path from "node:path";
import type { EventLog } from "./event-log.ts";
import type { SessionRepository } from "./sessions.ts";
import { assertOneOf, BOTOB_DELIVERY_STATES, BOTOB_ENQUEUE_STATES, BOTOB_EVENT_KEY, BOTOB_WAITING_STATES, type BotobDeliveryState, type BotobEnqueueState } from "./values.ts";

export type BotobBinding = {
  sessionId: string;
  hostSessionId: string;
  name: string;
  bindingRef: string;
  scope: string;
  verifiedAt: string;
};

/** What a wake route holds, whatever the wake is for. */
export type BotobRoute = Pick<BotobBinding, "sessionId" | "name" | "bindingRef" | "scope"> & {
  eventKey: string;
  claimedAt: string | null;
  enqueue: BotobEnqueueState | null;
  delivery: BotobDeliveryState | null;
  createdAt: string;
  updatedAt: string;
};
/** A route for a message between sessions. */
export type BotobWakeRoute = BotobRoute & { messageId: string };
/** A route for a comment on the remote, by the event that made the comment. */
export type BotobCommentRoute = BotobRoute & { eventId: string };

const BINDING_COLUMNS = `session_id AS sessionId, host_session_id AS hostSessionId,
  name, binding_ref AS bindingRef, scope, verified_at AS verifiedAt`;
const ROUTE_COLUMNS = `session_id AS sessionId,
  name, binding_ref AS bindingRef, scope, event_key AS eventKey, claimed_at AS claimedAt,
  enqueue, delivery, created_at AS createdAt, updated_at AS updatedAt`;

const MAY_HAVE_ENQUEUED = "enqueue IS NULL OR enqueue IN ('queued', 'duplicate', 'unknown')";
const INCOMPLETE_DELIVERY = ["queued", ...BOTOB_WAITING_STATES, "dispatching"] as const;
const DELIVERY_NOT_FINAL = `delivery IS NULL OR delivery IN (${INCOMPLETE_DELIVERY.map((state) => `'${state}'`).join(", ")})`;

function progressingDelivery(current: BotobDeliveryState | null, observation: BotobDeliveryState): boolean {
  if (current === null) return true;
  if (current === observation || !INCOMPLETE_DELIVERY.some((state) => current === state)) return false;
  if (current === "dispatching") return !INCOMPLETE_DELIVERY.some((state) => observation === state);
  return observation !== "queued";
}

/** The routes of one table: the state rules are the same whatever the wake is for, which `subject` names. */
class BotobRoutes<Route extends BotobRoute> {
  private readonly columns: string;

  constructor(protected readonly log: EventLog, private readonly sessions: SessionRepository, private readonly table: string, private readonly subject: string, field: string) {
    this.columns = `${subject} AS ${field}, ${ROUTE_COLUMNS}`;
  }

  /** Call inside the transaction that chooses the recipient, or creates the message. The binding is checked again against the stored snapshot. */
  addRoute(subjectId: string, eventKey: string, binding: BotobBinding): boolean {
    if (!BOTOB_EVENT_KEY.test(eventKey)) throw new Error("Invalid BoToB event key");
    const { sessionId, hostSessionId, name, bindingRef, scope } = binding;
    return this.log.write(() => {
      if (!this.isCurrentPlanner(sessionId, hostSessionId)) return false;
      return this.log.db.query(`
        INSERT INTO ${this.table} (${this.subject}, session_id, name, binding_ref, scope, event_key, created_at, updated_at)
        SELECT ?1, session_id, name, binding_ref, scope, ?7, ?8, ?8 FROM botob_bindings
        WHERE session_id = ?2 AND host_session_id = ?3 AND name = ?4 AND binding_ref = ?5 AND scope = ?6
          AND NOT EXISTS (SELECT 1 FROM ${this.table} WHERE ${this.subject} = ?1 AND event_key <> ?7)
        ON CONFLICT DO NOTHING
      `).run(subjectId, sessionId, hostSessionId, name, bindingRef, scope, eventKey, this.log.now()).changes === 1;
    });
  }

  claimDispatch(subjectId: string, sessionId: string): Route | null {
    return this.log.write(() => this.log.db.query<Route, [string, string, string]>(`
      UPDATE ${this.table} SET claimed_at = ?3, updated_at = ?3
      WHERE ${this.subject} = ?1 AND session_id = ?2 AND claimed_at IS NULL
      RETURNING ${this.columns}
    `).get(subjectId, sessionId, this.log.now()));
  }

  settleEnqueue(subjectId: string, sessionId: string, enqueue: BotobEnqueueState, delivery?: BotobDeliveryState): boolean {
    assertOneOf("the BoToB enqueue result", BOTOB_ENQUEUE_STATES, enqueue);
    if (delivery !== undefined) {
      if (enqueue !== "queued" && enqueue !== "duplicate") throw new Error("Only an accepted BoToB enqueue has delivery evidence");
      assertOneOf("the BoToB delivery state", BOTOB_DELIVERY_STATES, delivery);
    }
    return this.log.write(() => {
      const route = this.getRoute(subjectId, sessionId);
      if (route === null || route.claimedAt === null || route.enqueue !== null) return false;
      if (route.delivery !== null && enqueue !== "queued" && enqueue !== "duplicate" && enqueue !== "unknown") return false;
      const next = delivery !== undefined && progressingDelivery(route.delivery, delivery) ? delivery : route.delivery;
      this.log.db.query(`
        UPDATE ${this.table} SET enqueue = ?, delivery = ?, updated_at = ?
        WHERE ${this.subject} = ? AND session_id = ?
      `).run(enqueue, next, this.log.now(), subjectId, sessionId);
      return true;
    });
  }

  /** A recorded receipt advances delivery evidence independently of the initial enqueue response. */
  recordReceipt(subjectId: string, sessionId: string, delivery: BotobDeliveryState): boolean {
    assertOneOf("the BoToB delivery state", BOTOB_DELIVERY_STATES, delivery);
    return this.log.write(() => {
      const route = this.getRoute(subjectId, sessionId);
      if (route === null || route.claimedAt === null || !progressingDelivery(route.delivery, delivery)) return false;
      return this.log.db.query(`
        UPDATE ${this.table} SET delivery = ?, updated_at = ?
        WHERE ${this.subject} = ? AND session_id = ? AND (${MAY_HAVE_ENQUEUED})
      `).run(delivery, this.log.now(), subjectId, sessionId).changes === 1;
    });
  }

  routesFor(subjectId: string): Route[] {
    return this.log.db.query<Route, [string]>(`
      SELECT ${this.columns} FROM ${this.table} WHERE ${this.subject} = ? ORDER BY session_id
    `).all(subjectId);
  }

  routesForSession(sessionId: string): Route[] {
    return this.log.db.query<Route, [string]>(`
      SELECT ${this.columns} FROM ${this.table} WHERE session_id = ? ORDER BY ${this.subject}
    `).all(sessionId);
  }

  pendingReceipts(): Route[] {
    return this.log.db.query<Route, []>(`
      SELECT ${this.columns} FROM ${this.table}
      WHERE claimed_at IS NOT NULL AND (${MAY_HAVE_ENQUEUED}) AND (${DELIVERY_NOT_FINAL})
      ORDER BY claimed_at, ${this.subject}, session_id
    `).all();
  }

  getRoute(subjectId: string, sessionId: string): Route | null {
    return this.log.db.query<Route, [string, string]>(`
      SELECT ${this.columns} FROM ${this.table} WHERE ${this.subject} = ? AND session_id = ?
    `).get(subjectId, sessionId);
  }

  protected isCurrentPlanner(sessionId: string, hostSessionId: string): boolean {
    const session = this.sessions.getSession(sessionId);
    return session !== null && session.hostSessionId === hostSessionId && session.endedAt === null
      && session.parentId === null && this.sessions.isPlannerSession(sessionId);
  }
}

/** The verified bindings and the routes for messages; `comments` holds the routes for comments. */
export class BotobDeliveryRepository extends BotobRoutes<BotobWakeRoute> {
  readonly comments: BotobRoutes<BotobCommentRoute>;

  constructor(log: EventLog, sessions: SessionRepository) {
    super(log, sessions, "botob_wake_routes", "message_id", "messageId");
    this.comments = new BotobRoutes<BotobCommentRoute>(log, sessions, "botob_comment_routes", "event_id", "eventId");
  }

  /** The caller supplies evidence from a verified enrollment. A late observation cannot replace a newer one. */
  saveBinding(binding: BotobBinding): boolean {
    const { sessionId, hostSessionId, name, bindingRef, scope, verifiedAt } = binding;
    if (!hostSessionId || !name || !bindingRef || !path.isAbsolute(scope) || path.resolve(scope) !== scope) {
      throw new Error("Invalid BoToB binding evidence");
    }
    const verified = new Date(verifiedAt).toISOString();
    return this.log.write(() => {
      if (!this.isCurrentPlanner(sessionId, hostSessionId)) return false;
      return this.log.db.query(`
        INSERT INTO botob_bindings (session_id, host_session_id, name, binding_ref, scope, verified_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (session_id) DO UPDATE SET
          host_session_id = excluded.host_session_id, name = excluded.name, binding_ref = excluded.binding_ref,
          scope = excluded.scope, verified_at = excluded.verified_at
        WHERE excluded.verified_at > botob_bindings.verified_at
      `).run(sessionId, hostSessionId, name, bindingRef, scope, verified).changes === 1;
    });
  }

  getBinding(sessionId: string): BotobBinding | null {
    return this.log.db.query<BotobBinding, [string]>(`
      SELECT ${BINDING_COLUMNS} FROM botob_bindings WHERE session_id = ?
    `).get(sessionId);
  }

  removeBinding(sessionId: string, bindingRef: string): boolean {
    return this.log.write(() => this.log.db.query(
      "DELETE FROM botob_bindings WHERE session_id = ? AND binding_ref = ?",
    ).run(sessionId, bindingRef).changes === 1);
  }

  routesForMessage(messageId: string): BotobWakeRoute[] {
    return this.routesFor(messageId);
  }
}

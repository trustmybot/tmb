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

/** The wake of one session for a comment on the remote, by the event that made the comment. */
export type BotobCommentRoute = Pick<BotobBinding, "sessionId" | "name" | "bindingRef" | "scope"> & {
  eventId: string;
  eventKey: string;
  claimedAt: string | null;
  enqueue: BotobEnqueueState | null;
  delivery: BotobDeliveryState | null;
  createdAt: string;
  updatedAt: string;
};

const BINDING_COLUMNS = `session_id AS sessionId, host_session_id AS hostSessionId,
  name, binding_ref AS bindingRef, scope, verified_at AS verifiedAt`;
const ROUTE_COLUMNS = `event_id AS eventId, session_id AS sessionId,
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

/** Whether the row is an open main planner session with this id of its host's. */
function isCurrentPlanner(sessions: SessionRepository, sessionId: string, hostSessionId: string): boolean {
  const session = sessions.getSession(sessionId);
  return session !== null && session.hostSessionId === hostSessionId && session.endedAt === null
    && session.parentId === null && sessions.isPlannerSession(sessionId);
}

class BotobCommentRouteRepository {
  constructor(private readonly log: EventLog, private readonly sessions: SessionRepository) {}

  /** Call inside the transaction that chooses the recipient. The binding is checked again against the stored snapshot. */
  addRoute(eventId: string, eventKey: string, binding: BotobBinding): boolean {
    if (!BOTOB_EVENT_KEY.test(eventKey)) throw new Error("Invalid BoToB event key");
    const { sessionId, hostSessionId, name, bindingRef, scope } = binding;
    return this.log.write(() => {
      if (!isCurrentPlanner(this.sessions, sessionId, hostSessionId)) return false;
      return this.log.db.query(`
        INSERT INTO botob_comment_routes (event_id, session_id, name, binding_ref, scope, event_key, created_at, updated_at)
        SELECT ?1, session_id, name, binding_ref, scope, ?7, ?8, ?8 FROM botob_bindings
        WHERE session_id = ?2 AND host_session_id = ?3 AND name = ?4 AND binding_ref = ?5 AND scope = ?6
          AND NOT EXISTS (SELECT 1 FROM botob_comment_routes WHERE event_id = ?1 AND event_key <> ?7)
        ON CONFLICT DO NOTHING
      `).run(eventId, sessionId, hostSessionId, name, bindingRef, scope, eventKey, this.log.now()).changes === 1;
    });
  }

  claimDispatch(eventId: string, sessionId: string): BotobCommentRoute | null {
    return this.log.write(() => this.log.db.query<BotobCommentRoute, [string, string, string]>(`
      UPDATE botob_comment_routes SET claimed_at = ?3, updated_at = ?3
      WHERE event_id = ?1 AND session_id = ?2 AND claimed_at IS NULL
      RETURNING ${ROUTE_COLUMNS}
    `).get(eventId, sessionId, this.log.now()));
  }

  settleEnqueue(eventId: string, sessionId: string, enqueue: BotobEnqueueState, delivery?: BotobDeliveryState): boolean {
    assertOneOf("the BoToB enqueue result", BOTOB_ENQUEUE_STATES, enqueue);
    if (delivery !== undefined) {
      if (enqueue !== "queued" && enqueue !== "duplicate") throw new Error("Only an accepted BoToB enqueue has delivery evidence");
      assertOneOf("the BoToB delivery state", BOTOB_DELIVERY_STATES, delivery);
    }
    return this.log.write(() => {
      const route = this.getRoute(eventId, sessionId);
      if (route === null || route.claimedAt === null || route.enqueue !== null) return false;
      if (route.delivery !== null && enqueue !== "queued" && enqueue !== "duplicate" && enqueue !== "unknown") return false;
      const next = delivery !== undefined && progressingDelivery(route.delivery, delivery) ? delivery : route.delivery;
      this.log.db.query(`
        UPDATE botob_comment_routes SET enqueue = ?, delivery = ?, updated_at = ?
        WHERE event_id = ? AND session_id = ?
      `).run(enqueue, next, this.log.now(), eventId, sessionId);
      return true;
    });
  }

  /** Removes a claimed route that BoToB recorded nothing of, so its session may be tried again; false when the route holds any result or delivery. */
  removeUnsubmitted(eventId: string, sessionId: string): boolean {
    return this.log.write(() => this.log.db.query(`
      DELETE FROM botob_comment_routes
      WHERE event_id = ? AND session_id = ? AND claimed_at IS NOT NULL AND enqueue IS NULL AND delivery IS NULL
    `).run(eventId, sessionId).changes === 1);
  }

  /** A recorded receipt advances delivery evidence independently of the initial enqueue response. */
  recordReceipt(eventId: string, sessionId: string, delivery: BotobDeliveryState): boolean {
    assertOneOf("the BoToB delivery state", BOTOB_DELIVERY_STATES, delivery);
    return this.log.write(() => {
      const route = this.getRoute(eventId, sessionId);
      if (route === null || route.claimedAt === null || !progressingDelivery(route.delivery, delivery)) return false;
      return this.log.db.query(`
        UPDATE botob_comment_routes SET delivery = ?, updated_at = ?
        WHERE event_id = ? AND session_id = ? AND (${MAY_HAVE_ENQUEUED})
      `).run(delivery, this.log.now(), eventId, sessionId).changes === 1;
    });
  }

  routesFor(eventId: string): BotobCommentRoute[] {
    return this.log.db.query<BotobCommentRoute, [string]>(`
      SELECT ${ROUTE_COLUMNS} FROM botob_comment_routes WHERE event_id = ? ORDER BY session_id
    `).all(eventId);
  }

  routesForSession(sessionId: string): BotobCommentRoute[] {
    return this.log.db.query<BotobCommentRoute, [string]>(`
      SELECT ${ROUTE_COLUMNS} FROM botob_comment_routes WHERE session_id = ? ORDER BY event_id
    `).all(sessionId);
  }

  /** The routes claimed since `since`, the newest `max`, newest first. */
  claimedSince(since: string, max: number): (BotobCommentRoute & { claimedAt: string })[] {
    return this.log.db.query<BotobCommentRoute & { claimedAt: string }, [string, number]>(`
      SELECT ${ROUTE_COLUMNS} FROM botob_comment_routes WHERE claimed_at >= ?
      ORDER BY claimed_at DESC, event_id DESC, session_id LIMIT ?
    `).all(since, max);
  }

  pendingReceipts(): BotobCommentRoute[] {
    return this.log.db.query<BotobCommentRoute, []>(`
      SELECT ${ROUTE_COLUMNS} FROM botob_comment_routes
      WHERE claimed_at IS NOT NULL AND (${MAY_HAVE_ENQUEUED}) AND (${DELIVERY_NOT_FINAL})
      ORDER BY claimed_at, event_id, session_id
    `).all();
  }

  getRoute(eventId: string, sessionId: string): BotobCommentRoute | null {
    return this.log.db.query<BotobCommentRoute, [string, string]>(`
      SELECT ${ROUTE_COLUMNS} FROM botob_comment_routes WHERE event_id = ? AND session_id = ?
    `).get(eventId, sessionId);
  }
}

/** The verified bindings; `comments` holds the routes of the wakes for comments. */
export class BotobDeliveryRepository {
  readonly comments: BotobCommentRouteRepository;

  constructor(private readonly log: EventLog, private readonly sessions: SessionRepository) {
    this.comments = new BotobCommentRouteRepository(log, sessions);
  }

  /** The caller supplies evidence from a verified enrollment. A late observation cannot replace a newer one, nor take its name from the session that has it since. */
  saveBinding(binding: BotobBinding): boolean {
    const { sessionId, hostSessionId, name, bindingRef, scope, verifiedAt } = binding;
    if (!hostSessionId || !name || !bindingRef || !path.isAbsolute(scope) || path.resolve(scope) !== scope) {
      throw new Error("Invalid BoToB binding evidence");
    }
    const verified = new Date(verifiedAt).toISOString();
    return this.log.write(() => {
      if (!isCurrentPlanner(this.sessions, sessionId, hostSessionId)) return false;
      if (this.isNameHeldSince(binding)) return false;
      const isSaved = this.log.db.query(`
        INSERT INTO botob_bindings (session_id, host_session_id, name, binding_ref, scope, verified_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (session_id) DO UPDATE SET
          host_session_id = excluded.host_session_id, name = excluded.name, binding_ref = excluded.binding_ref,
          scope = excluded.scope, verified_at = excluded.verified_at
        WHERE excluded.verified_at > botob_bindings.verified_at
      `).run(sessionId, hostSessionId, name, bindingRef, scope, verified).changes === 1;
      if (isSaved) this.log.db.query("DELETE FROM botob_bindings WHERE name = ? AND session_id <> ?").run(name, sessionId);
      return isSaved;
    });
  }

  /** Whether another session has the name by evidence newer than this. */
  isNameHeldSince({ name, sessionId, verifiedAt }: Pick<BotobBinding, "name" | "sessionId" | "verifiedAt">): boolean {
    return this.log.db.query(
      "SELECT 1 FROM botob_bindings WHERE name = ? AND session_id <> ? AND verified_at > ?",
    ).get(name, sessionId, new Date(verifiedAt).toISOString()) !== null;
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
}

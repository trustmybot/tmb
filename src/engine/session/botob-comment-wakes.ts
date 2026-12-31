// A comment's wake through BoToB (docs/architecture/COMMUNICATION.md, "A comment's wake may go through BoToB"): wakeForComments picks the
// session, and this file records the route, claims it, sends it once and reads what became of it. Nothing of the comment is sent.
import { DAY_MS } from "../platform/index.ts";
import type { BotobCommentRoute, BotobEnqueueState, Session, Store } from "../record/index.ts";
import { readSettings } from "../workspace/index.ts";
import { type BotobServiceProvider, bindingMatches, enabledScope, lookUpReceipts, namedOnce, receiptsAt, serviceAt, submitClaimed } from "./botob-dispatch.ts";
import { isOpenMainPlanner } from "./botob.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";
import { wakeRule } from "./outside-changes.ts";

/** The results that say for certain that BoToB took no wake. */
const REFUSALS: ReadonlySet<BotobEnqueueState> = new Set(["not_sent", "unauthorized", "not_enrolled", "target_changed"]);

/** Whether the route woke its session, as far as tmb knows: one whose result is missing or not sure did. */
export const countsAsWake = ({ claimedAt, enqueue }: BotobCommentRoute): boolean => claimedAt !== null && (enqueue === null || !REFUSALS.has(enqueue));

/**
 * What became of a wake: it counts as one; it certainly woke nobody, so another session may be picked; the comment may wake
 * the session no more; or BoToB cannot take it and no route was written, so the host's own way is free.
 */
export type CommentWake = "woken" | "refused" | "settled" | "unavailable";

export type CommentWaker = {
  /** Whether BoToB can deliver a wake to this open session now. Reserves the writer at the first session that is bound. */
  reaches(session: Session): boolean;
  wake(session: Session, eventId: string): CommentWake;
};

const isUntold = (store: Store, sessionId: string, eventId: string): boolean => store.deliveries.untold(sessionId).some((delivery) => delivery.eventId === eventId);

/** Delivers the wakes of one pass over the comments. `provider` is one that `withBotobDispatch` reserves; without it no session is reached. */
export function commentWaker(store: Store, projectDir: string, open: readonly Session[], now: Date, signs: SessionSigns, provider: BotobServiceProvider | undefined): CommentWaker {
  const scope = provider === undefined ? null : enabledScope(store, projectDir);
  if (provider === undefined || scope === null) return { reaches: () => false, wake: () => "unavailable" };

  /** The open sessions whose enrollment could be read; the others are woken by their host's own way. */
  const enrolled = (): Session[] =>
    open.filter((session) => {
      try {
        if (isOpenMainPlanner(store, session)) provider.consumeEnrollment?.(store, session, scope);
        return true;
      } catch {
        return false;
      }
    });
  let bound: ReadonlySet<string> | undefined;
  const isBound = ({ id }: Session): boolean => (bound ??= new Set(namedOnce(store, enrolled(), scope).map(({ sessionId }) => sessionId))).has(id);

  /** Writes and claims the route, once everything it stands on is read again under the write lock. */
  const claim = (sessionId: string, eventId: string): BotobCommentRoute | CommentWake =>
    store.transaction(() => {
      const routes = store.botobDelivery.comments;
      const held = routes.getRoute(eventId, sessionId);
      if (held !== null) return countsAsWake(held) ? "woken" : "refused";
      const event = store.eventsById([eventId])[0];
      if (event === undefined || !isUntold(store, sessionId, eventId) || !wakeRule(store, readSettings(store), undefined, now)(event)) return "settled";
      const { open: openNow } = plannerSessionsNow(store, null, signs);
      if (!openNow.some(({ id }) => id === sessionId)) return "refused";
      if (enabledScope(store, projectDir) !== scope) return "unavailable";
      const binding = namedOnce(store, openNow, scope).find((each) => each.sessionId === sessionId);
      if (binding === undefined || !routes.addRoute(eventId, eventId, binding)) return "unavailable";
      return routes.claimDispatch(eventId, sessionId)!;
    });

  return {
    reaches: (session) => isBound(session) && serviceAt(provider, scope) !== undefined,
    wake: (session, eventId) => {
      const service = serviceAt(provider, scope);
      if (service === undefined) return "unavailable";
      const claimed = claim(session.id, eventId);
      if (typeof claimed === "string") return claimed;
      const routes = store.botobDelivery.comments;
      submitClaimed(service, claimed.eventKey, [claimed], ({ sessionId }, enqueue, delivery) => void routes.settleEnqueue(eventId, sessionId, enqueue, delivery));
      return countsAsWake(routes.getRoute(eventId, session.id)!) ? "woken" : "refused";
    },
  };
}

/** How long BoToB keeps a wake it has not delivered; after it, a receipt says nothing new. */
const RECEIPT_WITHIN_MS = DAY_MS;

/** Looks up what became of the claimed wakes with no final result, while their comment is untold. Never sends, and never throws: a lookup that fails is made again at the next pass. */
export function reconcileCommentWakes(store: Store, projectDir: string, open: readonly Session[], now: Date, provider: BotobServiceProvider | undefined): void {
  try {
    const scope = provider === undefined ? null : enabledScope(store, projectDir);
    if (provider === undefined || scope === null) return;
    const byId = new Map(open.map((session) => [session.id, session]));
    const pending = store.botobDelivery.comments.pendingReceipts().filter((route) =>
      now.getTime() - Date.parse(route.claimedAt!) < RECEIPT_WITHIN_MS && bindingMatches(store, route, scope, byId) && isUntold(store, route.sessionId, route.eventId));
    const receipts = pending.length === 0 ? undefined : receiptsAt(provider, scope);
    if (receipts === undefined) return;
    for (const [eventKey, routes] of Map.groupBy(pending, (route) => route.eventKey)) {
      lookUpReceipts(receipts, eventKey, routes, ({ eventId, sessionId }, delivery) => void store.botobDelivery.comments.recordReceipt(eventId, sessionId, delivery));
    }
  } catch {
    // The stored evidence stays as it is.
  }
}

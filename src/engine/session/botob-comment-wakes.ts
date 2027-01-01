// A comment's wake through BoToB (docs/architecture/COMMUNICATION.md, "A comment's wake may go through BoToB"): wakeForComments picks the
// session, and this file records the route, claims it, sends it once and reads what became of it. Nothing of the comment is sent.
import { DAY_MS } from "../platform/index.ts";
import type { BotobCommentRoute, BotobDeliveryState, BotobEnqueueState, Session, Store } from "../record/index.ts";
import { readSettings } from "../workspace/index.ts";
import { bindingMatches, isOpenMainPlanner, wakeableBindings, wakeScope } from "./botob.ts";
import { type BotobEnqueueResult, type BotobReceiptResult, type BotobService, type BotobServiceProvider, receiptsAt, serviceAt } from "./botob-service.ts";
import { isRefusedAtEnqueue } from "./botob-wake-states.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";
import { wakeRule } from "./outside-changes.ts";
import { offerTo } from "./routing.ts";

/** Whether the route woke its session, as far as tmb knows: one whose result is missing or not sure did. */
export const countsAsWake = ({ claimedAt, enqueue }: BotobCommentRoute): boolean => claimedAt !== null && (enqueue === null || !isRefusedAtEnqueue(enqueue));

/**
 * What became of a wake: it counts as one; it certainly woke nobody, so another session may be picked; the comment may wake
 * the session no more; or BoToB cannot take it and no route was written, so a later pass may try the session again.
 */
export type CommentWake = "woken" | "refused" | "settled" | "unavailable";

export type CommentWaker = {
  /** Whether BoToB can deliver a wake to this open session now. Reserves the writer at the first session that is bound. */
  reaches(session: Session): boolean;
  /** Wakes the session for the comment, which it is offered when the routing did not give it to the session; the offer is taken back when BoToB certainly took no wake. */
  wake(session: Session, eventId: string): CommentWake;
};

type Claimed = { route: BotobCommentRoute; isOffered: boolean };

const isUntold = (store: Store, sessionId: string, eventId: string): boolean => store.deliveries.untold(sessionId).some((delivery) => delivery.eventId === eventId);

function byRecipient<T extends { recipient: string }>(results: readonly T[]): Map<string, T> {
  const groups = Map.groupBy(results, ({ recipient }) => recipient);
  return new Map([...groups].flatMap(([name, found]) => found.length === 1 ? [[name, found[0]!] as const] : []));
}

/** Submits the claimed route once; a result that is missing or not sure is `unknown`, as an exception after the claim cannot prove the service took nothing. */
function submitOnce(service: BotobService, { eventKey, name, bindingRef }: BotobCommentRoute): { enqueue: BotobEnqueueState; delivery?: BotobDeliveryState } {
  let result: BotobEnqueueResult | undefined;
  try {
    result = byRecipient(service.notify(eventKey, [{ name, bindingRef }])).get(name);
  } catch {
    return { enqueue: "unknown" };
  }
  if (result === undefined) return { enqueue: "unknown" };
  return "delivery" in result ? { enqueue: result.status, delivery: result.delivery } : { enqueue: result.status };
}

/** Looks up the receipts of one event's claimed routes and gives each recorded one to `record`; a lookup that fails tells nothing. */
function lookUpReceipts(
  receipts: Pick<BotobService, "receipt">, eventKey: string, routes: readonly BotobCommentRoute[], record: (route: BotobCommentRoute, delivery: BotobDeliveryState) => void,
): void {
  let results: Map<string, BotobReceiptResult>;
  try {
    results = byRecipient(receipts.receipt(eventKey, routes.map(({ name }) => name)));
  } catch {
    return;
  }
  for (const route of routes) {
    const result = results.get(route.name);
    if (result?.status === "recorded") record(route, result.delivery);
  }
}

/** Delivers the wakes of one pass over the comments. `provider` is one that `withReservedWriter` gives; without it no session is reached. */
export function commentWaker(store: Store, projectDir: string, open: readonly Session[], now: Date, signs: SessionSigns, provider: BotobServiceProvider | undefined): CommentWaker {
  const scope = provider === undefined ? null : wakeScope(store, projectDir);
  if (provider === undefined || scope === null) return { reaches: () => false, wake: () => "unavailable" };

  /** The open sessions whose enrollment could be read; the others get no wake. */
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
  const isBound = ({ id }: Session): boolean => (bound ??= new Set(wakeableBindings(store, enrolled(), scope).map(({ sessionId }) => sessionId))).has(id);

  /** Writes and claims the route, once everything it stands on is read again under the write lock. */
  const claim = (sessionId: string, eventId: string): Claimed | CommentWake =>
    store.transaction(() => {
      const routes = store.botobDelivery.comments;
      const held = routes.getRoute(eventId, sessionId);
      if (held !== null) return countsAsWake(held) ? "woken" : "refused";
      const event = store.eventsById([eventId])[0];
      const given = store.deliveries.ofEvents([eventId]);
      const isGiven = given.some((delivery) => delivery.sessionId === sessionId);
      const isTold = isGiven ? !isUntold(store, sessionId, eventId) : given.some(({ toldAt }) => toldAt !== null);
      if (event === undefined || isTold || !wakeRule(store, readSettings(store), undefined, now)(event)) return "settled";
      const { open: openNow } = plannerSessionsNow(store, null, signs);
      if (!openNow.some(({ id }) => id === sessionId)) return "refused";
      if (wakeScope(store, projectDir) !== scope) return "unavailable";
      const binding = wakeableBindings(store, openNow, scope).find((each) => each.sessionId === sessionId);
      if (binding === undefined || !routes.addRoute(eventId, eventId, binding)) return "unavailable";
      if (!isGiven) offerTo(store, sessionId, eventId);
      return { route: routes.claimDispatch(eventId, sessionId)!, isOffered: !isGiven };
    });

  return {
    reaches: (session) => isBound(session) && serviceAt(provider, scope) !== undefined,
    wake: (session, eventId) => {
      const service = serviceAt(provider, scope);
      if (service === undefined) return "unavailable";
      const claimed = claim(session.id, eventId);
      if (typeof claimed === "string") return claimed;
      const routes = store.botobDelivery.comments;
      const { enqueue, delivery } = submitOnce(service, claimed.route);
      try {
        routes.settleEnqueue(eventId, session.id, enqueue, delivery);
      } catch {
        // The claim stays without a result, which counts as a wake, and its receipt is looked up.
      }
      if (countsAsWake(routes.getRoute(eventId, session.id)!)) return "woken";
      if (claimed.isOffered) store.deliveries.removeUntold(session.id, eventId);
      return "refused";
    },
  };
}

/** How long BoToB keeps a wake it has not delivered; after it, a receipt says nothing new. */
const RECEIPT_WITHIN_MS = DAY_MS;

/**
 * Tells which claimed wakes with no final result still have their receipt looked up: while `scope`, as `wakeScope` gives it, lets
 * wakes go out, the session is open with the binding the wake was sent by and was not told of the comment, and BoToB may hold the wake.
 */
export function receiptLookupRule(store: Store, scope: string | null, open: readonly Session[], now: Date): (route: BotobCommentRoute) => boolean {
  if (scope === null) return () => false;
  const byId = new Map(open.map((session) => [session.id, session]));
  return (route) =>
    route.claimedAt !== null && now.getTime() - Date.parse(route.claimedAt) < RECEIPT_WITHIN_MS
    && bindingMatches(store, route, scope, byId) && isUntold(store, route.sessionId, route.eventId);
}

/** Looks up what became of the claimed wakes with no final result, while their comment is untold. Never sends, and never throws: a lookup that fails is made again at the next pass. */
export function reconcileCommentWakes(store: Store, projectDir: string, open: readonly Session[], now: Date, provider: BotobServiceProvider | undefined): void {
  try {
    const scope = provider === undefined ? null : wakeScope(store, projectDir);
    if (provider === undefined || scope === null) return;
    const pending = store.botobDelivery.comments.pendingReceipts().filter(receiptLookupRule(store, scope, open, now));
    const receipts = pending.length === 0 ? undefined : receiptsAt(provider, scope);
    if (receipts === undefined) return;
    for (const [eventKey, routes] of Map.groupBy(pending, (route) => route.eventKey)) {
      lookUpReceipts(receipts, eventKey, routes, ({ eventId, sessionId }, delivery) => void store.botobDelivery.comments.recordReceipt(eventId, sessionId, delivery));
    }
  } catch {
    // The stored evidence stays as it is.
  }
}

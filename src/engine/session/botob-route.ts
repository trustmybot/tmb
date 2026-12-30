// A request's wake through BoToB (docs/architecture/COMMUNICATION.md, "A request's wake may go through BoToB"): which request takes that
// way, and its one send. The way is kept with the request before the send, so a crash never leads to a second wake.
import type { Session, Store } from "../record/index.ts";
import { botobDeliversRequests, readSettings } from "../workspace/index.ts";
import { botobAddress, type BotobClient, type BotobProcess, type BotobSendOutcome, isEligible, isOpenMainPlanner, standingOf } from "./botob.ts";
import { isUntoldOf } from "./message-news.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";

/** The whole message BoToB carries for a request: nothing of the request itself. */
export const BOTOB_SIGNAL =
  "tmb has a request for you. tmb adds it to this turn; if it did not, read it with session_message list. Claim and answer it there, never in btb. If nothing new waits, end the turn.";

/** What a tool server sends through BoToB with: the client, and what its process says of the session it serves. */
export type BotobSender = BotobProcess & { readonly client: BotobClient };

const isProven = (store: Store, { id }: Session): boolean => standingOf(store, id).state === "proven";

const maySend = (store: Store, session: Session, sender: BotobSender): boolean => botobDeliversRequests(readSettings(store)) && isEligible(store, session, sender) && isProven(store, session);

/** Whether the session's requests may go through BoToB, its name checked just now. Runs the client, so never call it inside a transaction. Never throws. */
export function sendsThroughBotob(store: Store, sessionId: string | null, sender: BotobSender | undefined): boolean {
  try {
    const session = sessionId === null ? null : store.getSession(sessionId);
    return session !== null && sender !== undefined && maySend(store, session, sender) && sender.client.holds(botobAddress(session.id), session.hostSessionId);
  } catch {
    return false;
  }
}

/** Whether a request of session `from` may reach `target` through BoToB, by its last stored proof. Never throws. */
export function hearsThroughBotob(store: Store, target: Session, from: string, signs: SessionSigns): boolean {
  try {
    return target.id !== from && isOpenMainPlanner(store, target) && isProven(store, target) && plannerSessionsNow(store, from, signs).open.some(({ id }) => id === target.id);
  } catch {
    return false;
  }
}

/**
 * Sends the signal for a request whose route is kept, once, and keeps how that ended. What the route was chosen by is read again first,
 * and when it no longer holds nothing is sent. Call it once the request is committed. Never throws.
 */
export function sendThroughBotob(store: Store, requestId: string, sender: BotobSender, signs: SessionSigns): BotobSendOutcome {
  const parties = partiesNow(store, requestId, sender, signs);
  let outcome: BotobSendOutcome = "not_sent";
  if (parties !== null) {
    try {
      outcome = sender.client.send(botobAddress(parties.to.id), parties.from.hostSessionId, BOTOB_SIGNAL);
    } catch {
      outcome = "unknown";
    }
  }
  try {
    store.messageRoutes.settle(requestId, outcome);
  } catch {
    // The row stays at sending, which reads as unknown.
  }
  return outcome;
}

/** The two sessions of a routed request that still waits for its recipient; null when anything the route needs no longer holds. */
function partiesNow(store: Store, requestId: string, sender: BotobSender, signs: SessionSigns): { from: Session; to: Session } | null {
  try {
    const request = store.messages.get(requestId);
    const route = store.messageRoutes.get(requestId);
    if (request === null || route?.outcome !== "sending" || request.state !== "submitted" || request.toSession !== route.sessionId || !isUntoldOf(store, route.sessionId, requestId)) return null;
    const [from, to] = [store.getSession(request.fromSession!), store.getSession(route.sessionId)];
    return from !== null && to !== null && maySend(store, from, sender) && hearsThroughBotob(store, to, from.id, signs) ? { from, to } : null;
  } catch {
    return null;
  }
}

import { realpathSync } from "node:fs";
import path from "node:path";
import { type BotobBinding, type BotobDeliveryState, type BotobEnqueueState, type BotobRoute, type BotobWakeRoute, isFromUser, type Message, type Session, type Store } from "../record/index.ts";
import { botobDeliversRequests, projectDbPath, readSettings } from "../workspace/index.ts";
import type { BotobEnqueueResult, BotobReceiptResult, BotobService } from "./botob-service.ts";
import { isOpenMainPlanner } from "./botob.ts";
import { isUntoldOf } from "./message-news.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";

type ReservedWriter = { service: BotobService; release: () => void };

export type BotobServiceProvider = ((scope: string) => BotobService | undefined) & {
  reserveWriter?: (scope: string) => ReservedWriter | undefined;
  receiptLookup?: (scope: string) => Pick<BotobService, "receipt"> | undefined;
  consumeEnrollment?: (store: Store, session: Session, scope: string) => void;
};
export type BotobDispatchContext = { projectDir: string; provider: BotobServiceProvider };

export type BotobWakeEvidence = {
  sessionId: string;
  transport: "botob";
  dispatchClaimed: boolean;
  enqueue: BotobEnqueueState | null;
  delivery: BotobDeliveryState | null;
};

/** The project's own directory while BoToB may deliver its wakes; null when it may not. */
export function enabledScope(store: Store, projectDir: string): string | null {
  try {
    if (!botobDeliversRequests(readSettings(store))) return null;
    const scope = realpathSync(projectDir);
    return realpathSync(store.folder) === realpathSync(path.dirname(projectDbPath(scope))) ? scope : null;
  } catch {
    return null;
  }
}

export function eligibleBinding(store: Store, session: Session, scope: string): BotobBinding | null {
  if (!isOpenMainPlanner(store, session)) return null;
  const binding = store.botobDelivery.getBinding(session.id);
  return binding?.scope === scope && binding.hostSessionId === session.hostSessionId ? binding : null;
}

export function serviceAt(provider: BotobServiceProvider, scope: string): BotobService | undefined {
  try {
    return provider(scope);
  } catch {
    return undefined;
  }
}

/** Reserve after enrollment is consumed and retain the writer through the message commit and dispatch. */
export function withBotobDispatch<T>(provider: BotobServiceProvider | undefined, action: (provider?: BotobServiceProvider) => T): T {
  const reserve = provider?.reserveWriter;
  if (reserve === undefined) return action(provider);
  let reservation: ReservedWriter | undefined;
  let reservedScope: string | undefined;
  const scoped: BotobServiceProvider = (scope) => {
    if (reservedScope === undefined) {
      reservedScope = scope;
      reservation = reserve(scope);
    }
    return scope === reservedScope ? reservation?.service : undefined;
  };
  scoped.consumeEnrollment = provider?.consumeEnrollment;
  scoped.receiptLookup = provider?.receiptLookup;
  try {
    return action(scoped);
  } finally {
    const held = reservation;
    reservation = undefined;
    try {
      held?.release();
    } catch {
      // The recorded outcome still holds if an interrupted lock needs operator recovery.
    }
  }
}

export function receiptsAt(provider: BotobServiceProvider, scope: string): Pick<BotobService, "receipt"> | undefined {
  try {
    return provider.receiptLookup === undefined ? provider(scope) : provider.receiptLookup(scope);
  } catch {
    return undefined;
  }
}

function senderIsBound(store: Store, sender: string | null, open: readonly Session[], scope: string): boolean {
  if (sender === null) return true;
  const session = open.find(({ id }) => id === sender);
  return session !== undefined && eligibleBinding(store, session, scope) !== null;
}

/** Resolve the service before recording any route. Call outside the message transaction. */
export function availableBotobScope(store: Store, signs: SessionSigns, context: BotobDispatchContext, sender: string | null, recipient?: string): string | null {
  const scope = enabledScope(store, context.projectDir);
  if (scope === null) return null;
  const { open } = plannerSessionsNow(store, sender, signs);
  const { provider } = context;
  const sendingSession = open.find(({ id }) => id === sender);
  if (sendingSession !== undefined && isOpenMainPlanner(store, sendingSession)) {
    provider.consumeEnrollment?.(store, sendingSession, scope);
  }
  if (!senderIsBound(store, sender, open, scope)) return null;
  const targets = open.filter(({ id }) => id !== sender && (recipient === undefined || id === recipient));
  if (provider.consumeEnrollment !== undefined) {
    for (const session of targets) {
      if (isOpenMainPlanner(store, session)) provider.consumeEnrollment(store, session, scope);
    }
  }
  const eligible = targets.some((session) => eligibleBinding(store, session, scope) !== null);
  return eligible && serviceAt(context.provider, scope) !== undefined ? scope : null;
}

/** Called in the same write as the TMB message and its deliveries. */
export function recordBotobWakes(store: Store, message: Message, scope: string, open: readonly Session[], recipients: readonly Session[]): void {
  if (enabledScope(store, scope) !== scope || !senderIsBound(store, message.fromSession, open, scope)) return;
  const openIds = new Set(open.map(({ id }) => id));
  const targets = recipients.filter(({ id }) => openIds.has(id) && id !== message.fromSession);
  for (const binding of namedOnce(store, targets, scope)) store.botobDelivery.addRoute(message.id, message.id, binding);
}

/** The eligible bindings of these sessions, without those that share a name, as the name then tells no one session. */
export function namedOnce(store: Store, sessions: readonly Session[], scope: string): BotobBinding[] {
  const bindings = sessions.flatMap((session) => eligibleBinding(store, session, scope) ?? []);
  return [...Map.groupBy(bindings, ({ name }) => name).values()].flatMap((matches) => (matches.length === 1 ? matches : []));
}

export function botobWakeEvidence(store: Store, messageId: string): BotobWakeEvidence[] {
  return store.botobDelivery.routesForMessage(messageId).map(({ sessionId, claimedAt, enqueue, delivery }) => ({
    sessionId,
    transport: "botob",
    dispatchClaimed: claimedAt !== null,
    enqueue: enqueue ?? (claimedAt === null ? null : "unknown"),
    delivery,
  }));
}

export function bindingMatches(store: Store, route: BotobRoute, scope: string, open: ReadonlyMap<string, Session>): boolean {
  if (route.scope !== scope) return false;
  const session = open.get(route.sessionId);
  if (session === undefined) return false;
  const binding = eligibleBinding(store, session, scope);
  return binding?.name === route.name && binding.bindingRef === route.bindingRef;
}

function wakeStillApplies(store: Store, message: Message, route: BotobWakeRoute): boolean {
  const pending = message.kind === "notice" ? isFromUser(message) && message.state === "active"
    : message.kind === "request" && message.state === "submitted" && message.heldBy === null && message.toSession === route.sessionId
      && store.history(message.id).at(-1)?.type === "created";
  return pending && isUntoldOf(store, route.sessionId, message.id);
}

function dispatchableRoutes(store: Store, messageId: string, scope: string, signs: SessionSigns): BotobWakeRoute[] {
  if (enabledScope(store, scope) !== scope) return [];
  const message = store.messages.get(messageId);
  if (message === null) return [];
  const { open } = plannerSessionsNow(store, message.fromSession, signs);
  if (!senderIsBound(store, message.fromSession, open, scope)) return [];
  const byId = new Map(open.map((session) => [session.id, session]));
  return store.botobDelivery.routesForMessage(messageId).filter((route) => route.claimedAt === null
    && bindingMatches(store, route, scope, byId) && wakeStillApplies(store, message, route));
}

function byRecipient<T extends { recipient: string }>(results: readonly T[]): Map<string, T> {
  const groups = Map.groupBy(results, ({ recipient }) => recipient);
  return new Map([...groups].flatMap(([name, found]) => found.length === 1 ? [[name, found[0]!] as const] : []));
}

/** Submits the claimed routes of one event once, and gives each one's result to `settle`; a result that is missing or not sure is `unknown`. */
export function submitClaimed<Route extends BotobRoute>(
  service: BotobService, eventKey: string, routes: readonly Route[],
  settle: (route: Route, enqueue: BotobEnqueueState, delivery?: BotobDeliveryState) => void,
): void {
  let results = new Map<string, BotobEnqueueResult>();
  try {
    results = byRecipient(service.notify(eventKey, routes.map(({ name, bindingRef }) => ({ name, bindingRef }))));
  } catch {
    // A client exception after a dispatch claim cannot prove the service took nothing.
  }
  for (const route of routes) {
    const result = results.get(route.name);
    const delivery = result && "delivery" in result ? result.delivery : undefined;
    try {
      settle(route, result?.status ?? "unknown", delivery);
    } catch {
      // A failed write leaves the claim intact for receipt reconciliation.
    }
  }
}

/** Dispatch newly recorded routes after commit. A route claimed by any process never gets another submission. */
export function dispatchBotobWakes(store: Store, messageId: string, projectDir: string, signs: SessionSigns, provider: BotobServiceProvider): BotobWakeEvidence[] {
  const scope = enabledScope(store, projectDir);
  if (scope === null || dispatchableRoutes(store, messageId, scope, signs).length === 0) return botobWakeEvidence(store, messageId);
  const service = serviceAt(provider, scope);
  if (service === undefined) return botobWakeEvidence(store, messageId);
  const claimed = store.transaction(() => dispatchableRoutes(store, messageId, scope, signs).flatMap(({ sessionId }) => {
    const claim = store.botobDelivery.claimDispatch(messageId, sessionId);
    return claim === null ? [] : [claim];
  }));
  if (claimed.length !== 0) {
    submitClaimed(service, claimed[0]!.eventKey, claimed, ({ messageId: id, sessionId }, enqueue, delivery) => void store.botobDelivery.settleEnqueue(id, sessionId, enqueue, delivery));
  }
  return botobWakeEvidence(store, messageId);
}

/** Looks up the receipts of one event's claimed routes and gives each recorded one to `record`; a lookup that fails tells nothing. */
export function lookUpReceipts<Route extends BotobRoute>(
  receipts: Pick<BotobService, "receipt">, eventKey: string, routes: readonly Route[], record: (route: Route, delivery: BotobDeliveryState) => void,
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

/** Look up receipts for already claimed routes, without a submission or legacy wake. */
export function reconcileBotobWakes(
  store: Store, projectDir: string, signs: SessionSigns, provider: BotobServiceProvider,
  selection?: { sessionId?: string; messageIds: ReadonlySet<string> },
): void {
  const scope = enabledScope(store, projectDir);
  if (scope === null) return;
  const { open } = plannerSessionsNow(store, null, signs);
  const byId = new Map(open.map((session) => [session.id, session]));
  if (selection?.sessionId !== undefined && !senderIsBound(store, selection.sessionId, open, scope)) return;
  const eligible = store.botobDelivery.pendingReceipts().filter((route) =>
    (selection === undefined || selection.messageIds.has(route.messageId)) && bindingMatches(store, route, scope, byId));
  if (eligible.length === 0) return;
  const receipts = receiptsAt(provider, scope);
  if (receipts === undefined) return;
  for (const [eventKey, routes] of Map.groupBy(eligible, (route) => route.eventKey)) {
    if (enabledScope(store, projectDir) !== scope) return;
    const { open: currentOpen } = plannerSessionsNow(store, null, signs);
    if (selection?.sessionId !== undefined && !senderIsBound(store, selection.sessionId, currentOpen, scope)) return;
    const current = new Map(currentOpen.map((session) => [session.id, session]));
    const matching = routes.filter((route) => bindingMatches(store, route, scope, current));
    if (matching.length === 0) continue;
    lookUpReceipts(receipts, eventKey, matching, ({ messageId, sessionId }, delivery) => void store.botobDelivery.recordReceipt(messageId, sessionId, delivery));
  }
}

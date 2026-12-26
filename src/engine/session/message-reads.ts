// What the record holds of a message between sessions, by the sessions' record ids: who was told of it, each change to it and whether
// its holder is gone. It writes nothing, so message-acts.ts and the dashboard, which has no session of its own, both read through it.
import { type Message, type MessageState, sessionOfActor, type Store } from "../record/index.ts";

/** One act on a message, the first its sending; `by` is null for the user, and `heldBy` and `to` are the sessions the act gave it to. */
export type MessageStep = { event: string; at: string; by: string | null; state?: MessageState; heldBy?: string; to?: string; why?: string };

/** The sessions these name, each once, or those that carry them on after a clear. */
export const sessionsNow = (store: Store, named: readonly { sessionId: string | null }[]): string[] => [
  ...new Set(named.flatMap(({ sessionId }) => (sessionId === null ? [] : [store.sessions.newestOf(sessionId)]))),
];

/** The sessions the message was delivered to: those told of it, with when each first was, and those not told yet. */
export function readersOf(store: Store, messageId: string): { read: string[]; readAt: ReadonlyMap<string, string>; unread: string[] } {
  const deliveries = store.deliveries.ofMessage(messageId);
  const readAt = new Map<string, string>();
  for (const { sessionId, toldAt } of deliveries) {
    if (toldAt === null) continue;
    const session = store.sessions.newestOf(sessionId);
    const held = readAt.get(session);
    if (held === undefined || toldAt < held) readAt.set(session, toldAt);
  }
  return { read: [...readAt.keys()], readAt, unread: sessionsNow(store, deliveries).filter((session) => !readAt.has(session)) };
}

/** Whether the request is claimed by a session that is no longer open. */
export const isHolderGone = ({ state, heldBy }: Message, isOpen: (session: string) => boolean): boolean => state === "working" && !isOpen(heldBy!);

/** Every act on the message, oldest first, from its sending on. */
export const messageSteps = (store: Store, messageId: string): MessageStep[] =>
  store.history(messageId).map(({ id, at, actor, data: { state, held_by, to_session, why } }) => ({
    event: id,
    at,
    by: sessionOfActor(actor),
    ...(typeof state === "string" ? { state: state as MessageState } : {}),
    ...(typeof held_by === "string" ? { heldBy: held_by } : {}),
    ...(typeof to_session === "string" ? { to: to_session } : {}),
    ...(typeof why === "string" ? { why } : {}),
  }));

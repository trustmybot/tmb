// What the record holds of a message between sessions, by the sessions' record ids: who was told of it, each change to it and whether
// its holder is gone. It writes nothing, so message-acts.ts and the dashboard, which has no session of its own, both read through it.
import { type Message, type MessageState, sessionOfActor, type Store } from "../record/index.ts";

/** One act on a message, the first its sending; `by` is null for the user, and `heldBy` and `to` are the sessions the act gave it to, each with its conversation's id, null for a session that has none. */
export type MessageStep = { event: string; at: string; by: string | null; byConversationId: string | null; state?: MessageState; heldBy?: string; heldByConversationId?: string | null; to?: string; toConversationId?: string | null; why?: string };

/** The id of the session's conversation; null for one that has none. */
const conversationIdOf = (store: Store, session: string): string | null => store.getSession(session)?.conversationId ?? null;

/** The current session of each conversation that the sessions these name are in, once. */
export const sessionsNow = (store: Store, named: readonly { sessionId: string | null }[]): string[] => [
  ...new Set(named.flatMap(({ sessionId }) => (sessionId === null ? [] : [store.sessions.newestOf(sessionId)]))),
];

/** The sessions the message was delivered to: those told of it, with when each first was, and those not told yet; `conversationIds` has the conversation of each. */
export function readersOf(store: Store, messageId: string): { read: string[]; readAt: ReadonlyMap<string, string>; unread: string[]; conversationIds: ReadonlyMap<string, string | null> } {
  const deliveries = store.deliveries.ofMessage(messageId);
  const readAt = new Map<string, string>();
  for (const { sessionId, toldAt } of deliveries) {
    if (toldAt === null) continue;
    const session = store.sessions.newestOf(sessionId);
    const held = readAt.get(session);
    if (held === undefined || toldAt < held) readAt.set(session, toldAt);
  }
  const sessions = sessionsNow(store, deliveries);
  return { read: [...readAt.keys()], readAt, unread: sessions.filter((session) => !readAt.has(session)), conversationIds: new Map(sessions.map((session) => [session, conversationIdOf(store, session)])) };
}

/** Whether the request is claimed by a session that is no longer open. */
export const isHolderGone = ({ state, heldBy }: Message, isOpen: (session: string) => boolean): boolean => state === "working" && !isOpen(heldBy!);

/** Every act on the message, oldest first, from its sending on. */
export const messageSteps = (store: Store, messageId: string): MessageStep[] =>
  store.history(messageId).map(({ id, at, actor, data: { state, held_by, to_session, why } }) => {
    const by = sessionOfActor(actor);
    return {
      event: id,
      at,
      by,
      byConversationId: by === null ? null : conversationIdOf(store, by),
      ...(typeof state === "string" ? { state: state as MessageState } : {}),
      ...(typeof held_by === "string" ? { heldBy: held_by, heldByConversationId: conversationIdOf(store, held_by) } : {}),
      ...(typeof to_session === "string" ? { to: to_session, toConversationId: conversationIdOf(store, to_session) } : {}),
      ...(typeof why === "string" ? { why } : {}),
    };
  });

// The user's own notices to every planner session (docs/architecture/COMMUNICATION.md, section 5): sent and ended from the dashboard's
// server alone. No tool an agent has reaches these acts, and an actor that is not the user is refused.
import { HandlerError } from "../platform/index.ts";
import { type Actor, isFromUser, type Message, type Store } from "../record/index.ts";
import { availableBotobScope, recordBotobWakes, type BotobDispatchContext } from "./botob-dispatch.ts";
import { checkedText, deliverNewest, endMessage, isEnded } from "./message-acts.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";

/** What sending or ending one answers. */
export type UserNotice = { id: string; state: Message["state"] };

function requireUser(actor: Actor): void {
  if (actor.kind !== "human") throw new HandlerError("refused", "only the user sends or ends the user's notices, on the dashboard; a session sends its own with session_message");
}

/**
 * Saves the notice and delivers it to every open planner session; one opened while it is active hears of it as of any notice. With
 * `replaces`, the id of an active notice of the user's, that one ends in the same write, so neither happens alone.
 */
export function sendUserNotice(store: Store, actor: Actor, signs: SessionSigns, text: unknown, replaces?: unknown, service?: BotobDispatchContext): UserNotice {
  requireUser(actor);
  if (typeof text !== "string" || text.trim() === "") throw new HandlerError("invalid_input", "a notice needs a text: send what every session is to be told as text");
  if (replaces !== undefined && typeof replaces !== "string") throw new HandlerError("invalid_input", "replaces takes the id of the notice that this one replaces, as text");
  const body = checkedText(text);
  const scope = service === undefined ? null : availableBotobScope(store, signs, service, null);
  return store.transaction(() => {
    if (replaces !== undefined) endUserNotice(store, actor, replaces);
    const { open } = plannerSessionsNow(store, null, signs);
    const message = store.messages.create(actor, { kind: "notice", fromSession: null, body });
    deliverNewest(store, message.id, open.map((session) => session.id));
    if (scope !== null) recordBotobWakes(store, message, scope, open, open);
    return { id: message.id, state: message.state };
  });
}

/** Ends the user's notice, and delivers its end to the sessions that know of it. The Messages page shows a refusal as it is, so none names a record id. */
export function endUserNotice(store: Store, actor: Actor, id: string): UserNotice {
  requireUser(actor);
  return store.transaction(() => {
    const message = store.messages.get(id.toUpperCase());
    if (message === null) throw new HandlerError("not_found", "that message is not in the record, so nothing changed");
    if (!isFromUser(message)) throw new HandlerError("refused", "that message is a bro's, not yours, so only a bro can end it");
    if (isEnded(message)) throw new HandlerError("refused", "that message ended already, so nothing changed");
    endMessage(store, actor, message, "lifted");
    return { id: message.id, state: "lifted" };
  });
}

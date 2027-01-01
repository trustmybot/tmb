// What a planner's session is told of the claims of outside changes (docs/architecture/COMMUNICATION.md, section 5): each act once, to the
// sessions change-claims.ts delivered it to. A record may hold messages that sessions sent each other through an older tmb: they stay
// there, and nobody is told of them.
import { type Message, sessionOfActor, type Store, type StoredEvent } from "../record/index.ts";
import { addressOf } from "./addresses.ts";
import { WHY_MAX } from "./change-claims.ts";
import { textSize, type TextUnit } from "./fit.ts";
import { quoted } from "./post-author.ts";

export const CLAIMS_HEADING = "## Claims of outside changes";
const CLAIM_RULES = "Other planner sessions made these claims, not the user. Leave a change that one claimed or finished to it. Claim one that was given up with change_claim before you act on it.";

/** One read of a session's claim news, fitted to any budget without marking it told yet. */
export type ClaimNewsPlan = {
  /** The section of the first items that fit whole in `budget`, and the events to mark told. */
  fit(budget?: number, unit?: TextUnit): { text: string; told: readonly string[] };
};

/** What the session was not told of yet of the claims: each act's event, with the claim. */
const untoldClaims = (store: Store, session: string): Map<string, Message> =>
  new Map(
    store.deliveries.untold(session).flatMap(({ eventId, messageId }) => {
      const message = messageId === null ? null : store.messages.get(messageId);
      return message === null || message.aboutEvent === null ? [] : [[eventId, message] as const];
    }),
  );

/** One act on a claim as a line for the session `reader`. */
function lineOf(store: Store, reader: string, { type, actor, at, data }: StoredEvent, { aboutEvent }: Message): string {
  const maker = sessionOfActor(actor)!;
  const name = (session: string): string => (store.sessions.newestOf(session) === reader ? "you" : `session ${addressOf(store, session) ?? session}`);
  const act = (): string => {
    const by = name(maker);
    const change = `the change ${aboutEvent}`;
    if (data.state === "completed") return `${by} finished ${change}`;
    if (data.state === "canceled" || data.state === "rejected" || data.state === "failed") {
      return `${by} gave up ${change}${typeof data.why === "string" ? `: ${quoted(data.why, WHY_MAX)}` : ""}. It can be claimed again`;
    }
    if (data.state === "working") return `${by} claimed ${change}`;
    const target = String(data.held_by ?? data.to_session);
    if (type === "updated" && target === maker) return `${by} took over ${change}, as the session that held it is not open`;
    return `${by} handed over ${change} to ${name(target)}`;
  };
  return `- ${act()}, at ${at}.`;
}

/** Reads what the session was not told of the claims, oldest first, without marking it told yet; nothing for a session the record has no id of. */
export function readClaimNews(store: Store, session: string | null): ClaimNewsPlan {
  const untold = session === null ? new Map<string, Message>() : untoldClaims(store, session);
  // Every line is built here, as `fit` can run after the store is closed.
  const items = untold.size === 0 ? [] : store.eventsById([...untold.keys()]).map((event) => ({ id: event.id, line: lineOf(store, session!, event, untold.get(event.id)!) }));
  return {
    fit(budget?: number, unit: TextUnit = "characters") {
      for (let count = items.length; count > 0; count -= 1) {
        const kept = items.slice(0, count);
        const text = `${CLAIMS_HEADING}\n\n${CLAIM_RULES}\n\n${kept.map(({ line }) => line).join("\n")}`;
        if (budget === undefined || textSize(text, unit) <= budget) return { text, told: kept.map(({ id }) => id) };
      }
      return { text: "", told: [] };
    },
  };
}

/** Marks the session as told of these acts. One whose claim ended between the read and this mark has no delivery left: it is told of the end too. */
export function markClaimNewsTold(store: Store, session: string | null, told: readonly string[]): void {
  if (session === null || told.length === 0) return;
  store.transaction(() => {
    const held = new Set(store.deliveries.ofEvents(told).flatMap(({ sessionId, eventId }) => (sessionId === session ? [eventId] : [])));
    store.deliveries.markTold(session, told);
    for (const { recordId } of store.eventsById(told.filter((id) => !held.has(id)))) {
      const last = store.history(recordId).at(-1)!;
      if (sessionOfActor(last.actor) !== session) store.deliveries.add(last.id, [{ sessionId: session, messageId: recordId }]);
    }
  });
}

/** The section of the session's untold claim news, marked told with the read; empty when it has none. */
export function takeClaimNews(store: Store, session: string | null, budget?: number, unit: TextUnit = "characters"): string {
  // Most turns have nothing new, and take no write lock to find that out.
  if (session === null || untoldClaims(store, session).size === 0) return "";
  return store.transaction(() => {
    const { text, told } = readClaimNews(store, session).fit(budget, unit);
    markClaimNewsTold(store, session, told);
    return text;
  });
}

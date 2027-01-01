// The one word each conversation with a planner, and so its current session, is written by (docs/architecture/COMMUNICATION.md, section 3): made once, when it is first needed,
// from the name its host shows, and changed by the user alone. A worker's or a reviewer's session has no conversation, and so none.
import { HandlerError, MINUTE_MS, runningName } from "../platform/index.ts";
import { type Actor, HUMAN, type SessionFacts, type Store, TMB } from "../record/index.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";

/** The most characters of an address. */
export const ADDRESS_MAX = 32;

/** The name each open session of a host shows, by the host's own id for the session; empty for a host that gives none. Never throws. */
export type SessionNames = (host: string) => ReadonlyMap<string, string>;

/** A name in its one-word form, as an address holds it: lower case, each run of characters other than letters and digits as one hyphen, and none at either end. */
export const oneWordName = (name: string): string =>
  name
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");

/** `word` cut to `max` characters, with no hyphen left at its end. */
const cutTo = (word: string, max: number): string => Array.from(word).slice(0, max).join("").replace(/-$/, "");

/** The address of the session's conversation, made now when it has none; null for a session that is no planner's. */
export function addressOf(store: Store, id: string): string | null {
  const held = store.conversations.ofSession(id);
  if (held === null || held.name !== null) return held?.name ?? null;
  return store.transaction(() => {
    const conversation = store.conversations.get(held.id)!;
    if (conversation.name !== null) return conversation.name;
    const fromHost = cutTo(oneWordName(conversation.hostName ?? ""), ADDRESS_MAX);
    const word = fromHost === "" ? cutTo(oneWordName(conversation.host), ADDRESS_MAX) || "session" : fromHost;
    const used = store.sessions.namesEverUsed();
    let address = word;
    for (let n = 2; used.has(address); n += 1) address = `${cutTo(word, ADDRESS_MAX - `-${n}`.length)}-${n}`;
    store.sessions.setName(TMB, id, address, fromHost === "" ? "tmb" : "host");
    return address;
  });
}

/** The session's address as the record holds it, else its id; makes none, unlike `addressOf`. */
export const heldAddress = (store: Store, sessionId: string): string => store.conversations.ofSession(sessionId)?.name ?? sessionId;

/** How long after a clear ended a session the one that the same clear started may come. */
export const CLEAR_WITHIN_MS = MINUTE_MS;

/**
 * Joins the planner session `id`, which a clear started, to the conversation of its host in this project that a clear just ended.
 * Several could each be the one, so it then joins none; nor does a session that shares its conversation already, or whose host names its conversation.
 */
export function continueCleared(store: Store, id: string): void {
  store.transaction(() => {
    const own = store.conversations.ofSession(id);
    if (own === null || own.sessionIds.length > 1 || own.hostConversationId !== null) return;
    const since = new Date(Date.now() - CLEAR_WITHIN_MS).toISOString();
    const cleared = store.sessions.clearedLast().filter(({ host, endedAt, conversationId }) => host === own.host && endedAt! >= since && conversationId !== null && conversationId !== own.id);
    const [from] = cleared;
    if (from === undefined || cleared.length > 1) return;
    store.conversations.join(TMB, id, from.conversationId!);
  });
}

/** Keeps the name the host shows for a planner's session now; nothing for any other session or a blank name. */
export function keepHostName(store: Store, session: SessionFacts | null, shown: string): void {
  const name = shown.trim();
  if (session === null || name === "" || session.hostName === name || session.conversationId === null) return;
  store.sessions.setHostName(TMB, session.id, name);
}

/** Reads the names these hosts show now, and brings the record's up to date. A host that cannot say leaves them as they are. */
export function readHostNames(store: Store, names: SessionNames | undefined, hosts: Iterable<string>): void {
  if (names === undefined) return;
  // Read before any write lock is held, as a host may take a while to answer.
  const shown = [...new Set(hosts)].flatMap((host) => [...names(host)].map(([hostSessionId, name]) => ({ host, hostSessionId, name })));
  for (const { host, hostSessionId, name } of shown) keepHostName(store, store.sessions.factsOf(host, hostSessionId), name);
}

export type ListedSession = { address: string; shown_name: string | null; host: string; state: "at_work" | "idle"; you?: true };

/** The current session of each open conversation, with its address, made now for one that has none. */
export function listSessions(store: Store, asking: string | null, signs: SessionSigns): ListedSession[] {
  const { open, isAtWork } = plannerSessionsNow(store, asking, signs);
  const own = asking === null ? null : store.sessions.newestOf(asking);
  return open.map((session) => ({
    address: addressOf(store, session.id)!,
    shown_name: session.hostName,
    host: session.host,
    state: isAtWork(session) ? "at_work" : "idle",
    ...(session.id === own ? { you: true as const } : {}),
  }));
}

/** Gives the conversation at `address` a new one, which the user chose; returns it in its one-word form. Refused when another conversation, open or closed, has it. */
export function renameSession(store: Store, address: string, wanted: string): string {
  const next = oneWordName(wanted);
  if (next === "" || Array.from(next).length > ADDRESS_MAX) throw new HandlerError("invalid_input", `an address is one word of letters and digits, at most ${ADDRESS_MAX} characters, got ${JSON.stringify(wanted)}`);
  return store.transaction(() => {
    const session = store.sessions.currentPlannerSessions().find(({ name }) => name !== null && oneWordName(name) === oneWordName(address));
    if (session === undefined) throw new HandlerError("not_found", `no session has the address ${JSON.stringify(address)}; \`${runningName()} session list\` lists the open ones`);
    const other = store.conversations.addresses().find(({ conversationId, name }) => conversationId !== session.conversationId && oneWordName(name) === next);
    if (other !== undefined) throw new HandlerError("refused", `${next} is the address of another session${other.hostName === null ? "" : `, shown as ${JSON.stringify(other.hostName)}`} on ${other.host}, started ${other.startedAt}; pick another address, or rename that one first`);
    store.sessions.setName(HUMAN, session.id, next, "user");
    return next;
  });
}

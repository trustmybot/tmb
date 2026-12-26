// The one word each planner session is written by (docs/architecture/COMMUNICATION.md, section 3): made once, when it is first needed,
// from the name its host shows, and changed by the user alone. A worker's or a reviewer's session has none.
import { HandlerError, MINUTE_MS, runningName } from "../platform/index.ts";
import { type Actor, HUMAN, type Session, type Store } from "../record/index.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";

/** The most characters of an address. */
export const ADDRESS_MAX = 32;

/** The name each open session of a host shows, by the host's own id for the session; empty for a host that gives none. Never throws. */
export type SessionNames = (host: string) => ReadonlyMap<string, string>;

/** An address tmb makes, and a host's name it keeps, are no act of the session they are of. */
const TMB: Actor = { kind: "tmb", source: "lifecycle" };

/** A name in its one-word form, as an address holds it: lower case, each run of characters other than letters and digits as one hyphen, and none at either end. */
export const oneWordName = (name: string): string =>
  name
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "");

/** `word` cut to `max` characters, with no hyphen left at its end. */
const cutTo = (word: string, max: number): string => Array.from(word).slice(0, max).join("").replace(/-$/, "");

/** The address of the session, or of the one that carries it on after a clear, made now when it has none; null for a session that is no planner's. */
export function addressOf(store: Store, id: string): string | null {
  const sessionId = store.sessions.newestOf(id);
  const held = store.getSession(sessionId);
  if (held === null || held.name !== null) return held?.name ?? null;
  return store.transaction(() => {
    const session = store.getSession(sessionId)!;
    if (session.name !== null) return session.name;
    if (!store.sessions.isPlannerSession(sessionId)) return null;
    const fromHost = cutTo(oneWordName(session.hostName ?? ""), ADDRESS_MAX);
    const word = fromHost === "" ? cutTo(oneWordName(session.host), ADDRESS_MAX) || "session" : fromHost;
    const used = store.sessions.namesEverUsed();
    let address = word;
    for (let n = 2; used.has(address); n += 1) address = `${cutTo(word, ADDRESS_MAX - `-${n}`.length)}-${n}`;
    store.sessions.setName(TMB, sessionId, address, fromHost === "" ? "tmb" : "host");
    return address;
  });
}

/** How long after a clear ended a session the one that the same clear started may come. */
export const CLEAR_WITHIN_MS = MINUTE_MS;

/**
 * Has the planner session `id`, which a clear started, carry on the one of its host in this project that a clear just ended: it takes over the address, the shown
 * name, the labels and what is still to be told, and the claims and the work follow the link. Several such sessions could each be the one, so it carries on none.
 */
export function continueCleared(store: Store, id: string): void {
  store.transaction(() => {
    const session = store.getSession(id);
    if (session === null || session.continuesId !== null || !store.sessions.isPlannerSession(id)) return;
    const since = new Date(Date.now() - CLEAR_WITHIN_MS).toISOString();
    const cleared = store.sessions.endedByClear().filter((ended) => ended.host === session.host && ended.endedAt! >= since && store.sessions.newestOf(ended.id) === ended.id && store.sessions.isPlannerSession(ended.id));
    const [from] = cleared;
    if (from === undefined || cleared.length > 1) return;
    if (from.name !== null) store.sessions.moveName(TMB, from.id, id);
    if (from.hostName !== null) store.sessions.setHostName(TMB, id, from.hostName);
    store.setSessionAreas(TMB, id, from.areas);
    store.setSessionAreas(TMB, from.id, []);
    store.deliveries.moveUntold(from.id, id);
    store.sessions.setContinues(TMB, id, from.id);
  });
}

/** Keeps the name the host shows for a planner's session now; nothing for any other session or a blank name. */
export function keepHostName(store: Store, session: Session | null, shown: string): void {
  const name = shown.trim();
  if (session === null || name === "" || session.hostName === name || !store.sessions.isPlannerSession(session.id)) return;
  store.sessions.setHostName(TMB, session.id, name);
}

/** Reads the names these hosts show now, and brings the record's up to date. A host that cannot say leaves them as they are. */
export function readHostNames(store: Store, names: SessionNames | undefined, hosts: Iterable<string>): void {
  if (names === undefined) return;
  // Read before any write lock is held, as a host may take a while to answer.
  const shown = [...new Set(hosts)].flatMap((host) => [...names(host)].map(([hostSessionId, name]) => ({ host, hostSessionId, name })));
  for (const { host, hostSessionId, name } of shown) keepHostName(store, store.sessionOf(host, hostSessionId), name);
}

export type ListedSession = { address: string; shown_name: string | null; host: string; state: "at_work" | "idle"; you?: true };

/** The open planner sessions, each with its address, made now for one that has none. */
export function listSessions(store: Store, asking: string | null, signs: SessionSigns): ListedSession[] {
  const { open, isAtWork } = plannerSessionsNow(store, asking, signs);
  return open.map((session) => ({
    address: addressOf(store, session.id)!,
    shown_name: session.hostName,
    host: session.host,
    state: isAtWork(session) ? "at_work" : "idle",
    ...(session.id === asking ? { you: true as const } : {}),
  }));
}

/** Gives the planner session at `address` a new one, which the user chose; returns it in its one-word form. Refused when another session, open or closed, has it. */
export function renameSession(store: Store, address: string, wanted: string): string {
  const next = oneWordName(wanted);
  if (next === "" || Array.from(next).length > ADDRESS_MAX) throw new HandlerError("invalid_input", `an address is one word of letters and digits, at most ${ADDRESS_MAX} characters, got ${JSON.stringify(wanted)}`);
  return store.transaction(() => {
    const sessions = store.sessions.plannerSessions();
    const session = sessions.find(({ name }) => name !== null && oneWordName(name) === oneWordName(address));
    if (session === undefined) throw new HandlerError("not_found", `no session has the address ${JSON.stringify(address)}; \`${runningName()} session list\` lists the open ones`);
    const other = store.sessions.namedSessions().find(({ id, name }) => id !== session.id && name !== null && oneWordName(name) === next);
    if (other !== undefined) throw new HandlerError("refused", `${next} is the address of another session${other.hostName === null ? "" : `, shown as ${JSON.stringify(other.hostName)}`} on ${other.host}, started ${other.startedAt}; pick another address, or rename that one first`);
    store.sessions.setName(HUMAN, session.id, next, "user");
    return next;
  });
}

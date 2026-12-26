// Waking an idle planner session (docs/architecture/COMMUNICATION.md, section 7): its host watches one file of its own under .tmb/wake,
// which tmb writes, or has a command that starts a turn. Nothing runs while the session waits. Only a session whose host watches the file has the folder.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";
import type { Session, Store } from "../record/index.ts";
import { hearsAtTurns, readSettings } from "../workspace/index.ts";
import { isUntoldOf, wokenBy } from "./message-news.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";
import { wakeRule } from "./outside-changes.ts";
import { routeUnasked } from "./routing.ts";

/** The name of every session's wake file, which the host's hook matches. */
export const WAKE_FILE = "tmb-wake";

const wakeRoot = (projectDir: string): string => path.resolve(projectDir, PROJECT_DIR_NAME, "wake");

/** The session's own folder; null when the host's id for it is no plain name, which could lead out of the root. */
function wakeFolder(projectDir: string, hostSessionId: string): string | null {
  return /^[\w-][\w.-]*$/.test(hostSessionId) && !hostSessionId.includes("..") ? path.join(wakeRoot(projectDir), hostSessionId) : null;
}

/** Makes the folder of the session's wake file and returns the file's path; null when its id makes no path. Removes the folders the host's ended sessions left. */
export function openWakeFile(store: Store, projectDir: string, { host, hostSessionId }: Session): string | null {
  const folder = wakeFolder(projectDir, hostSessionId);
  if (folder === null) return null;
  mkdirSync(folder, { recursive: true });
  for (const left of readdirSync(wakeRoot(projectDir))) {
    if (left !== hostSessionId && (store.sessionOf(host, left)?.endedAt ?? null) !== null) endWakeFile(projectDir, left);
  }
  return path.join(folder, WAKE_FILE);
}

/** Removes the session's wake folder. Never throws: a later session start removes what stays. */
export function endWakeFile(projectDir: string, hostSessionId: string): void {
  const folder = wakeFolder(projectDir, hostSessionId);
  try {
    if (folder !== null) rmSync(folder, { recursive: true, force: true });
  } catch {
    // Left for a later session start.
  }
}

/** Starts a turn in the session with the host's own id given. Never waits and never throws. */
export type SessionWaker = (hostSessionId: string) => void;
/** A host's way to wake its sessions by a command; undefined for a host with none. */
export type SessionWakers = (host: string) => SessionWaker | undefined;

/**
 * Wakes the open session that message `id` is for now, by its host's way: its wake file, or the host's own command. That is the
 * session a request is with, or a request's sender once it is completed, declined or given up. A request to all wakes
 * one, at work or idle: of the open sessions other than the caller that can be woken, the one active last. Call it once the
 * act is committed. Never throws: a message that wakes nobody waits for the next turn.
 */
export function wakeFor(store: Store, projectDir: string, id: string, caller: string | null, signs: SessionSigns, wakers?: SessionWakers): void {
  try {
    const target = wokenBy(store, store.messages.get(id)!);
    if (target === null || target === "every") return;
    const { open, lastEventAt } = plannerSessionsNow(store, caller, signs);
    const [picked] = open
      .filter((session) => session.id !== caller && (target === "one" || session.id === target))
      .sort((a, b) => lastEventAt(b).localeCompare(lastEventAt(a)))
      .flatMap((session) => {
        const wake = wayToWake(projectDir, session, wakers);
        return wake === null ? [] : [{ session, wake }];
      });
    if (picked !== undefined && isUntoldOf(store, picked.session.id, id)) picked.wake();
  } catch {
    // The message is in the record, and is told at the session's next turn.
  }
}

/**
 * Wakes every open planner session that was not told of message `id` and can be woken, at work or idle. Only the user's own
 * message does that: for a session's it wakes nobody, whoever calls. Call it once the message is committed.
 * Never waits and never throws: one session that cannot be woken leaves the others to be, and hears at its next turn.
 */
export function wakeAllFor(store: Store, projectDir: string, id: string, signs: SessionSigns, wakers?: SessionWakers): void {
  try {
    const message = store.messages.get(id);
    if (message === null || wokenBy(store, message) !== "every") return;
    for (const session of plannerSessionsNow(store, null, signs).open) {
      try {
        if (isUntoldOf(store, session.id, id)) wayToWake(projectDir, session, wakers)?.();
      } catch {
        // The others are still to be woken.
      }
    }
  } catch {
    // The message is in the record, and is told at each session's next turn.
  }
}

/** The comments each session was last woken for, by the ids of session and event. The caller keeps it for as long as it runs. */
export type WokenFor = Map<string, ReadonlySet<string>>;

/**
 * Wakes the open planner sessions that comments on the remote are for, by `wakeRule`, once what nobody routed yet is routed. A comment
 * wakes each open session it names or that is doing its work. With none of those, and while no session was told of it, it wakes one: of the open
 * ones it was delivered to that can be woken, the one active last. A session in `woken` is left alone until it was told of what it was
 * woken for. Nothing of a comment reaches the wake. Does nothing while `wake_from` is empty. Throws when the record cannot be read.
 */
export function wakeForComments(store: Store, projectDir: string, woken: WokenFor, signs: SessionSigns, wakers?: SessionWakers): void {
  const settings = readSettings(store);
  if ((settings.wake_from ?? []).length === 0) return;
  routeUnasked(store, signs);
  const untold = new Map(store.sessions.plannerSessions().map(({ id }) => [id, new Set(store.deliveries.untold(id).flatMap(({ eventId, messageId }) => (messageId === null ? [eventId] : [])))]));
  const comments = store.eventsById([...new Set([...untold.values()].flatMap((ids) => [...ids]))]).filter(wakeRule(store, settings));
  // Which sessions are open is read only here, as it is the slow part.
  if (comments.length === 0) return;
  const { open, lastEventAt } = plannerSessionsNow(store, null, signs);
  const isUntold = ({ id }: Session, comment: string): boolean => untold.get(id)?.has(comment) === true;
  const isStillToRead = (session: Session): boolean => [...(woken.get(session.id) ?? [])].some((comment) => isUntold(session, comment));
  const lastActiveFirst = open.toSorted((a, b) => lastEventAt(b).localeCompare(lastEventAt(a)));

  const chosen = new Map<Session, string[]>();
  for (const { id } of comments) {
    const given = store.deliveries.ofEvents([id]);
    const concerned = open.filter((session) => given.some(({ sessionId, rule }) => sessionId === session.id && (rule === "named" || rule === "doing")));
    let targets = concerned.filter((session) => isUntold(session, id));
    if (concerned.length === 0 && given.every(({ toldAt }) => toldAt === null)) {
      const holding = lastActiveFirst.filter((session) => isUntold(session, id));
      // One already woken reads this comment too, so another session is not woken for it.
      const one = holding.some(isStillToRead) ? undefined : holding.find((session) => wayToWake(projectDir, session, wakers) !== null);
      targets = one === undefined ? [] : [one];
    }
    for (const session of targets) chosen.set(session, [...(chosen.get(session) ?? []), id]);
  }
  for (const [session, ids] of chosen) {
    const wake = isStillToRead(session) ? null : wayToWake(projectDir, session, wakers);
    if (wake === null) continue;
    woken.set(session.id, new Set(ids));
    try {
      wake();
    } catch {
      // The comment is in the record, and is told at the session's next turn.
    }
  }
}

/** How a session hears of a message: tmb can wake it, it is told at its next turn, or only at its start or when it lists its messages. */
export type Hearing = "woken" | "next_turn" | "start_or_list";

/** How the open session hears of a message that wakes it where its host has a way. */
export function hearingOf(projectDir: string, session: Session, wakers?: SessionWakers): Hearing {
  if (wayToWake(projectDir, session, wakers) !== null) return "woken";
  return hearsAtTurns(session.host) ? "next_turn" : "start_or_list";
}

/** How to wake the session; null when nothing can. */
function wayToWake(projectDir: string, { host, hostSessionId }: Session, wakers: SessionWakers | undefined): (() => void) | null {
  const folder = wakeFolder(projectDir, hostSessionId);
  if (folder === null) return null;
  if (existsSync(folder)) return () => writeFileSync(path.join(folder, WAKE_FILE), new Date().toISOString());
  const waker = wakers?.(host);
  // A command would read an id that starts with "-" as an option.
  return waker === undefined || hostSessionId.startsWith("-") ? null : () => waker(hostSessionId);
}

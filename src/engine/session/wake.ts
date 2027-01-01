// Waking an idle planner session (docs/architecture/COMMUNICATION.md, section 7): its host watches one file of its own under .tmb/wake,
// which tmb writes, or has a command that starts a turn. Nothing runs while the session waits. Only a session whose host watches the file has the folder.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";
import type { Session, SessionFacts, Store, StoredEvent } from "../record/index.ts";
import { hearsAtTurns, readSettings } from "../workspace/index.ts";
import { type CommentWake, commentWaker, countsAsWake, reconcileCommentWakes } from "./botob-comment-wakes.ts";
import { type BotobServiceProvider, withBotobDispatch } from "./botob-dispatch.ts";
import { isUntoldOf, wokenBy } from "./message-news.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";
import { wakeRule } from "./outside-changes.ts";
import { offerTo, routeUnasked } from "./routing.ts";

/** The name of every session's wake file, which the host's hook matches. */
export const WAKE_FILE = "tmb-wake";

const wakeRoot = (projectDir: string): string => path.resolve(projectDir, PROJECT_DIR_NAME, "wake");

/** The session's own folder; null when the host's id for it is no plain name, which could lead out of the root. */
function wakeFolder(projectDir: string, hostSessionId: string): string | null {
  return /^[\w-][\w.-]*$/.test(hostSessionId) && !hostSessionId.includes("..") ? path.join(wakeRoot(projectDir), hostSessionId) : null;
}

/** Makes the folder of the session's wake file and returns the file's path; null when its id makes no path. Removes the folders the host's ended sessions left. */
export function openWakeFile(store: Store, projectDir: string, { host, hostSessionId }: SessionFacts): string | null {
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
    const routes = store.botobDelivery.routesForMessage(id);
    // A handover is a new action even when it returns a request to its original recipient.
    const originalWake = routes.length !== 0 && store.history(id).at(-1)?.type === "created";
    const selected = new Set(originalWake ? routes.map(({ sessionId }) => sessionId) : []);
    const [picked] = open
      .filter((session) => session.id !== caller && !selected.has(session.id) && (target === "one" || session.id === target))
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
    const selected = new Set(store.botobDelivery.routesForMessage(id).map(({ sessionId }) => sessionId));
    for (const session of plannerSessionsNow(store, null, signs).open) {
      try {
        if (!selected.has(session.id) && isUntoldOf(store, session.id, id)) wayToWake(projectDir, session, wakers)?.();
      } catch {
        // The others are still to be woken.
      }
    }
  } catch {
    // The message is in the record, and is told at each session's next turn.
  }
}

/**
 * By the id of each session a comment woke: the comments it was woken for, by their events, the last one last; when that was; and the newest
 * comment there was then. The caller keeps it for as long as it runs.
 */
export type WokenFor = Map<string, { comments: readonly string[]; at: number; newest: string }>;

/** How long a woken session may leave the comment untold before the comment wakes another one, and before a later comment may wake that session again. */
export const WAKE_NEXT_AFTER_MS = 10 * 60_000;

/**
 * Wakes the open planner sessions that comments on the remote are for, by `wakeRule`, once what nobody routed yet is routed. A comment
 * wakes each open session it names or that is doing its work. When none of those is left to wake, and while no session was told of it, one
 * other reads it: a session woken in the last WAKE_NEXT_AFTER_MS that still holds the comment it was woken for, else, woken now, of the open ones
 * the comment may wake, the one active last. A session holds that comment until it is told of it or the comment may wake nobody any more, as once
 * it is claimed. While it does, only a comment that came after its wake wakes it again, once WAKE_NEXT_AFTER_MS passed; and none wakes it twice.
 * So however many comments come, one session more is woken at a time.
 * A session bound in BoToB is woken through `botob` while that is on and available, and by its host's way else; once a comment has a route to
 * a session there, neither way wakes that session for it again. A wake BoToB certainly refused counts as none.
 * Nothing of a comment reaches the wake. Does nothing while `wake_from` is empty. Throws when the record cannot be read.
 */
export function wakeForComments(store: Store, projectDir: string, woken: WokenFor, now: Date, signs: SessionSigns, wakers?: SessionWakers, botob?: BotobServiceProvider): void {
  withBotobDispatch(botob, (provider) => wakePicked(store, projectDir, woken, now, signs, wakers, provider));
}

function wakePicked(store: Store, projectDir: string, woken: WokenFor, now: Date, signs: SessionSigns, wakers: SessionWakers | undefined, botob: BotobServiceProvider | undefined): void {
  const settings = readSettings(store);
  if ((settings.wake_from ?? []).length === 0) return;
  routeUnasked(store, signs);
  const untold = new Map(store.sessions.plannerSessions().map(({ id }) => [id, new Set(store.deliveries.untold(id).flatMap(({ eventId, messageId }) => (messageId === null ? [eventId] : [])))]));
  const comments = store.eventsById([...new Set([...untold.values()].flatMap((ids) => [...ids]))].toSorted()).filter(wakeRule(store, settings, undefined, now));
  // Which sessions are open is read only here, as it is the slow part.
  if (comments.length === 0) return;
  const { open, lastEventAt } = plannerSessionsNow(store, null, signs);
  reconcileCommentWakes(store, projectDir, open, now, botob);
  recallRoutes(store, woken, open, comments);
  const service = commentWaker(store, projectDir, open, now, signs, botob);
  const isUntold = ({ id }: Session, comment: string): boolean => untold.get(id)?.has(comment) === true;
  const mayWake = new Set(comments.map(({ id }) => id));
  const isHolding = (session: Session): boolean => {
    const last = woken.get(session.id)?.comments.at(-1);
    return last !== undefined && mayWake.has(last) && isUntold(session, last);
  };
  const isWokenOfLate = (session: Session): boolean => isHolding(session) && now.getTime() - woken.get(session.id)!.at < WAKE_NEXT_AFTER_MS;
  /** How to wake the session for the comment, which says what came of it; null when nothing may or can. */
  const wayFor = (session: Session, comment: string): (() => CommentWake) | null => {
    const last = woken.get(session.id);
    if (last !== undefined && (last.comments.includes(comment) || isWokenOfLate(session) || (isHolding(session) && comment <= last.newest))) return null;
    if (hasRoute(store, session, comment)) return null;
    const own = wayToWake(projectDir, session, wakers);
    const ownWay = (): CommentWake => {
      if (own === null) return "refused";
      if (hasRoute(store, session, comment)) return "settled";
      try {
        own();
      } catch {
        // The comment is in the record, and is told at the session's next turn.
      }
      return "woken";
    };
    if (!service.reaches(session)) return own === null ? null : ownWay;
    return () => {
      const came = service.wake(session, comment);
      return came === "unavailable" ? ownWay() : came;
    };
  };
  /** Whether the comment needs no other session now: this one was woken, or the comment is settled meanwhile. */
  const wake = (session: Session, comment: string, way: () => CommentWake): boolean => {
    const came = way();
    if (came === "woken") woken.set(session.id, { comments: [...(woken.get(session.id)?.comments ?? []), comment], at: now.getTime(), newest: comments.at(-1)!.id });
    return came !== "refused";
  };

  // Those that a comment names or that do its work come first, as each of them reads the other comments too.
  const left = comments.filter(({ id }) => {
    const given = store.deliveries.ofEvents([id]);
    const concerned = open.filter((session) => isUntold(session, id) && given.some(({ sessionId, rule }) => sessionId === session.id && (rule === "named" || rule === "doing")));
    const isWoken = concerned
      .map((session) => {
        const way = wayFor(session, id);
        return way !== null && wake(session, id, way);
      })
      .includes(true);
    return !isWoken && given.every(({ toldAt }) => toldAt === null);
  });
  const lastActiveFirst = open.toSorted((a, b) => lastEventAt(b).localeCompare(lastEventAt(a)));
  for (const { id } of left) {
    const toRead = lastActiveFirst.filter(isWokenOfLate);
    const offered = (reader: Session): void => {
      if (!isUntold(reader, id)) offerTo(store, reader.id, id);
      untold.get(reader.id)!.add(id);
    };
    const holder = toRead.find((session) => isUntold(session, id)) ?? toRead[0];
    if (holder !== undefined) {
      offered(holder);
      continue;
    }
    for (const session of lastActiveFirst) {
      const way = wayFor(session, id);
      if (way === null) continue;
      offered(session);
      if (wake(session, id, way)) break;
    }
  }
}

const hasRoute = (store: Store, { id }: Session, comment: string): boolean => store.botobDelivery.comments.getRoute(comment, id) !== null;

/** Adds to `woken` the wakes through BoToB that the record holds and it does not, as after a restart of its keeper or from another process. */
function recallRoutes(store: Store, woken: WokenFor, open: readonly Session[], comments: readonly StoredEvent[]): void {
  for (const { id } of open) {
    const routes = store.botobDelivery.comments.routesForSession(id).filter(countsAsWake).toSorted((a, b) => a.claimedAt!.localeCompare(b.claimedAt!));
    for (const { eventId, claimedAt } of routes) {
      const known = woken.get(id);
      if (known?.comments.includes(eventId)) continue;
      const at = Date.parse(claimedAt!);
      if (known !== undefined && known.at > at) {
        woken.set(id, { ...known, comments: [eventId, ...known.comments] });
        continue;
      }
      const newest = comments.findLast((comment) => comment.at <= claimedAt!)?.id ?? eventId;
      woken.set(id, { comments: [...(known?.comments ?? []), eventId], at, newest: newest > eventId ? newest : eventId });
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

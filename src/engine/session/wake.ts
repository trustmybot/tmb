// Waking an idle planner session (docs/architecture/COMMUNICATION.md, section 7): its host watches one file of its own under .tmb/wake,
// which tmb writes, or has a command that starts a turn. Nothing runs while the session waits. Only a session whose host watches the file has the folder.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";
import { isFromUser, type Session, type Store } from "../record/index.ts";
import { hearsAtTurns } from "../workspace/index.ts";
import { isUntoldOf } from "./message-news.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";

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
    const target = sessionToWake(store, id, caller);
    if (target === null) return;
    const { open, lastEventAt } = plannerSessionsNow(store, caller, signs);
    const [picked] = open
      .filter((session) => session.id !== caller && (target === "all" || session.id === target))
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
    if (message === null || !isFromUser(message)) return;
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

/** How a session hears of a message: tmb can wake it, it is told at its next turn, or only at its start or when it lists its messages. */
export type Hearing = "woken" | "next_turn" | "start_or_list";

/** How the open session hears of a message that wakes it where its host has a way. */
export function hearingOf(projectDir: string, session: Session, wakers?: SessionWakers): Hearing {
  if (wayToWake(projectDir, session, wakers) !== null) return "woken";
  return hearsAtTurns(session.host) ? "next_turn" : "start_or_list";
}

/** The session the newest act on the message is for, "all" for a request to every session, null when the act wakes nobody. */
function sessionToWake(store: Store, id: string, caller: string | null): string | null {
  const message = store.messages.get(id)!;
  if (message.kind === "answer") {
    const request = store.messages.get(message.threadId)!;
    // The answer that completed the request comes just before the request's last event, and a later one after it.
    const completed = request.state === "completed" && request.heldBy === caller && store.history(request.id).at(-1)!.id > store.history(id)[0]!.id;
    return completed ? request.fromSession : null;
  }
  if (message.kind !== "request") return null;
  if (message.state === "rejected" || message.state === "failed") return message.fromSession;
  if (message.state === "submitted" || message.state === "working") return message.heldBy ?? message.toSession ?? "all";
  return null;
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

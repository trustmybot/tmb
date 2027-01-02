// One chat is an open planner in one project at a time: the one where its own start or prompt was last seen
// (docs/architecture/COMMUNICATION.md, section 2). The other projects are those this program remembers on this machine, read through what
// the command line registers, as only it knows the program's state folder.
import { Database } from "bun:sqlite";
import { existsSync, realpathSync } from "node:fs";
import { SCHEMA_VERSION, Store } from "../record/index.ts";
import { projectDbPath } from "../workspace/index.ts";
import type { ProjectConnections } from "./liveness.ts";

/** The project folders this program remembers, and the reader of their running tool servers. */
export type RememberedProjects = { folders(): readonly string[]; connections?: ProjectConnections };

/** A chat as its host names it. */
type Chat = { host: string; hostSessionId: string };

let remembered: RememberedProjects | null = null;

/** Records how the remembered projects are read; a later call replaces it, and null leaves none. Without it no other project is looked at. */
export function registerRememberedProjects(projects: RememberedProjects | null): void {
  remembered = projects;
}

/**
 * The record at `file` for one short look and write; null for one of another shape, which is never upgraded here. It waits for no lock,
 * unlike openProjectStore, as a host's hook waits for this. Throws when the record cannot be read.
 */
function openWithoutWait(file: string): Store | null {
  const db = new Database(file, { create: false, readwrite: true, strict: true });
  let isCurrent = false;
  try {
    db.run("PRAGMA busy_timeout = 0");
    isCurrent = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version === SCHEMA_VERSION;
    if (isCurrent) db.run("PRAGMA foreign_keys = ON");
    return isCurrent ? new Store(db) : null;
  } finally {
    if (!isCurrent) db.close();
  }
}

/** Whether the chat is an open planner in the record: its session has no end, or has one that a host writes after each turn while its tool server stays connected. */
function holds(store: Store, projectDir: string, { host, hostSessionId }: Chat): boolean {
  const session = store.sessions.factsOf(host, hostSessionId);
  if (session === null || !store.sessions.isPlannerSession(session.id)) return false;
  if (session.endedAt === null) return true;
  if (store.sessions.isOver(session.id)) return false;
  return remembered?.connections?.(projectDir)?.sessions.some((named) => named.host === host && named.hostSessionId === hostSessionId) ?? false;
}

/** Calls `visit` with the record of each other remembered project in which the chat is an open planner, until it returns false. A record that is missing, of another shape, locked or unreadable is passed over. Never throws. */
function visitHolders(projectDir: string, chat: Chat, visit: (store: Store) => boolean): void {
  try {
    const own = realpathSync(projectDbPath(projectDir));
    for (const folder of remembered?.folders() ?? []) {
      let store: Store | null = null;
      try {
        const file = projectDbPath(folder);
        // Real paths, as one project may be remembered under two.
        if (!existsSync(file) || realpathSync(file) === own) continue;
        store = openWithoutWait(file);
        if (store !== null && holds(store, folder, chat) && !visit(store)) return;
      } catch {
        // The chat's next move looks again.
      } finally {
        store?.close();
      }
    }
  } catch {
    // With no list of projects there is nothing to look in.
  }
}

/**
 * Call it before a start or a prompt may open the chat's session, and what it returns after: when the session was not open before and is
 * an open planner's now, the chat's open session in every other project ends. A session open already costs one read of this record. Neither throws.
 */
export function watchArrival(store: Store, projectDir: string, host: string | undefined, hostSessionId: string | undefined): () => void {
  if (host === undefined || hostSessionId === undefined) return () => {};
  const openPlanner = (): boolean => {
    const session = store.sessions.factsOf(host, hostSessionId);
    return session !== null && session.endedAt === null && store.sessions.isPlannerSession(session.id);
  };
  try {
    if (openPlanner()) return () => {};
  } catch {
    return () => {};
  }
  return () => {
    try {
      if (!openPlanner()) return;
    } catch {
      return;
    }
    visitHolders(projectDir, { host, hostSessionId }, (other) => {
      other.sessions.endSession(host, hostSessionId, null, "moved");
      return true;
    });
  };
}

/** Whether the chat is an open planner in another remembered project. Never throws. */
export function isHeldElsewhere(projectDir: string, host: string, hostSessionId: string): boolean {
  let isHeld = false;
  visitHolders(projectDir, { host, hostSessionId }, () => !(isHeld = true));
  return isHeld;
}

/** Ends the planner's session `id`, which an event that is no start or prompt opened or found ended, when the chat is an open planner in another project. Never throws. */
export function endIfHeldElsewhere(store: Store, projectDir: string, id: string): void {
  try {
    const session = store.sessions.getFacts(id);
    // One a clear ended goes on under another id, which is the one in use.
    if (session === null || !store.sessions.isPlannerSession(id) || store.sessions.newestOf(id) !== id) return;
    const { host, hostSessionId } = session;
    if (isHeldElsewhere(projectDir, host, hostSessionId)) store.sessions.endSession(host, hostSessionId, null, "moved");
  } catch {
    // The session stays as it is, as with no other project.
  }
}

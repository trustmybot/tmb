// One planner's session that asks for what changed outside its chat, as its hooks do: the changes are routed, then told.
import { routeOutsideChanges, type Store, takeOutsideChanges as takeFor, type TextUnit } from "../../src/engine/index.ts";

/** The planner's session, as a host's hook names it. */
export const PLANNER_SESSION = { host: "claude-code", hostSessionId: "planner-session" } as const;

/** The record's id of that session, opened at its first ask. */
export function plannerSession(store: Store): string {
  return store.sessionOf(PLANNER_SESSION.host, PLANNER_SESSION.hostSessionId)?.id ?? store.openSession({ ...PLANNER_SESSION, role: "planner" });
}

/** Routes what is new, as a session's ask does, that session's unless another is given, and gives the asking session's id. */
export function routed(store: Store, session: string = plannerSession(store)): string {
  routeOutsideChanges(store, session);
  return session;
}

export const takeOutsideChanges = (store: Store, max?: number, budget?: number, unit?: TextUnit, shorten?: boolean): string => takeFor(store, routed(store), max, budget, unit, shorten);

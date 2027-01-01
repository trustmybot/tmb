import { realpathSync } from "node:fs";
import path from "node:path";
import { type BotobBinding, type BotobCommentRoute, PLANNER_ROLE, type Session, type Store } from "../record/index.ts";
import { botobOnIn, botobWakesPlanners, hostRole, projectDbPath, readSettings } from "../workspace/index.ts";
import type { ListedSession } from "./addresses.ts";

export const isOpenMainPlanner = (store: Store, session: Session): boolean =>
  hostRole(store, session.host) === PLANNER_ROLE && session.endedAt === null && session.parentId === null && store.sessions.isPlannerSession(session.id);

/** The project's own directory while the syncer may wake its planners through BoToB; null when it may not. */
export function wakeScope(store: Store, projectDir: string): string | null {
  try {
    if (!botobWakesPlanners(readSettings(store))) return null;
    const scope = realpathSync(projectDir);
    return realpathSync(store.folder) === realpathSync(path.dirname(projectDbPath(scope))) ? scope : null;
  } catch {
    return null;
  }
}

function eligibleBinding(store: Store, session: Session, scope: string): BotobBinding | null {
  if (!isOpenMainPlanner(store, session)) return null;
  const binding = store.botobDelivery.getBinding(session.id);
  return binding?.scope === scope && binding.hostSessionId === session.hostSessionId ? binding : null;
}

/** The bindings in `scope` by which BoToB can wake these sessions, without those that share a name, as the name then tells no one session. */
export function wakeableBindings(store: Store, sessions: readonly Session[], scope: string): BotobBinding[] {
  const bindings = sessions.flatMap((session) => eligibleBinding(store, session, scope) ?? []);
  return [...Map.groupBy(bindings, ({ name }) => name).values()].flatMap((matches) => (matches.length === 1 ? matches : []));
}

/** How many of the open sessions BoToB can wake for a comment: each has a binding of this project, and the project lets the syncer wake through BoToB. */
export function countWakeable(store: Store, projectDir: string, open: readonly Session[]): number {
  const scope = wakeScope(store, projectDir);
  return scope === null ? 0 : wakeableBindings(store, open, scope).length;
}

/** Whether the route's session is open and still has the binding the route was written with. */
export function bindingMatches(store: Store, route: BotobCommentRoute, scope: string, open: ReadonlyMap<string, Session>): boolean {
  if (route.scope !== scope) return false;
  const session = open.get(route.sessionId);
  if (session === undefined) return false;
  const binding = eligibleBinding(store, session, scope);
  return binding?.name === route.name && binding.bindingRef === route.bindingRef;
}

export type BotobStanding = { state: "verified"; verified_at: string };

export function withBotob(store: Store, projectDir: string, listed: readonly ListedSession[]): (ListedSession & { botob?: BotobStanding })[] {
  try {
    if (!botobOnIn(store)) return [...listed];
    const scope = realpathSync(projectDir);
    if (realpathSync(store.folder) !== realpathSync(path.dirname(projectDbPath(scope)))) return [...listed];
    const sessions = new Map(store.sessions.currentPlannerSessions().map(session => [session.name, session]));
    return listed.map(session => {
      const current = sessions.get(session.address);
      if (!current) return session;
      const binding = store.botobDelivery.getBinding(current.id);
      if (!binding || binding.scope !== scope || binding.hostSessionId !== current.hostSessionId || !isOpenMainPlanner(store, current)) return session;
      return { ...session, botob: { state: "verified", verified_at: binding.verifiedAt } };
    });
  } catch {
    return [...listed];
  }
}

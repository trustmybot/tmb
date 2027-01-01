import { realpathSync } from "node:fs";
import path from "node:path";
import { type BotobBinding, type BotobCommentRoute, PLANNER_ROLE, type Session, type Store } from "../record/index.ts";
import { botobOnIn, botobWakesPlanners, hostRole, projectDbPath, readSettings } from "../workspace/index.ts";
import type { ListedSession } from "./addresses.ts";

export const isOpenMainPlanner = (store: Store, session: Session): boolean =>
  hostRole(store, session.host) === PLANNER_ROLE && session.endedAt === null && session.parentId === null && store.sessions.isPlannerSession(session.id);

/** The project's own directory, resolved, while `isOn` holds and the store is this project's; else null. */
function scopeWhile(isOn: (store: Store) => boolean, store: Store, projectDir: string): string | null {
  try {
    if (!isOn(store)) return null;
    const scope = realpathSync(projectDir);
    return realpathSync(store.folder) === realpathSync(path.dirname(projectDbPath(scope))) ? scope : null;
  } catch {
    return null;
  }
}

/** The project's own directory while the syncer may wake its planners through BoToB; null when it may not. */
export const wakeScope = (store: Store, projectDir: string): string | null => scopeWhile((each) => botobWakesPlanners(readSettings(each)), store, projectDir);

/** The same while BoToB is on for the project, whether or not it may wake anybody. */
const nameScope = (store: Store, projectDir: string): string | null => scopeWhile(botobOnIn, store, projectDir);

/** Why BoToB cannot wake an open session: what the record lacks of it, which does not show what BoToB itself knows. */
export type WakeObstacle = "not_planner" | "no_binding" | "other_folder" | "shared_name";

function bindingOrObstacle(store: Store, session: Session, scope: string): BotobBinding | WakeObstacle {
  if (!isOpenMainPlanner(store, session)) return "not_planner";
  const binding = store.botobDelivery.getBinding(session.id);
  if (binding === null || binding.hostSessionId !== session.hostSessionId) return "no_binding";
  return binding.scope === scope ? binding : "other_folder";
}

function eligibleBinding(store: Store, session: Session, scope: string): BotobBinding | null {
  const found = bindingOrObstacle(store, session, scope);
  return typeof found === "string" ? null : found;
}

/** The bindings in `scope` by which BoToB can wake these sessions, without those that share a name, as the name then tells no one session. */
export function wakeableBindings(store: Store, sessions: readonly Session[], scope: string): BotobBinding[] {
  const bindings = sessions.flatMap((session) => eligibleBinding(store, session, scope) ?? []);
  return [...Map.groupBy(bindings, ({ name }) => name).values()].flatMap((matches) => (matches.length === 1 ? matches : []));
}

/** Why BoToB cannot wake each of the open sessions it cannot wake for a comment, by session id; null while the project does not let the syncer wake through BoToB. */
export function wakeObstacles(store: Store, projectDir: string, open: readonly Session[]): Map<string, WakeObstacle> | null {
  const scope = wakeScope(store, projectDir);
  if (scope === null) return null;
  const wakeable = new Set(wakeableBindings(store, open, scope).map(({ sessionId }) => sessionId));
  return new Map(open.filter(({ id }) => !wakeable.has(id)).map((session) => {
    const found = bindingOrObstacle(store, session, scope);
    return [session.id, typeof found === "string" ? found : "shared_name"];
  }));
}

/** Whether the route's session is open and still has the binding the route was written with. */
export function bindingMatches(store: Store, route: BotobCommentRoute, scope: string, open: ReadonlyMap<string, Session>): boolean {
  if (route.scope !== scope) return false;
  const session = open.get(route.sessionId);
  if (session === undefined) return false;
  const binding = eligibleBinding(store, session, scope);
  return binding?.name === route.name && binding.bindingRef === route.bindingRef;
}

export type BotobStanding = { state: "verified"; name: string; verified_at: string };

/** The session's own name in BoToB by its verified binding of this project; null when the record holds none. */
export function botobNameOf(store: Store, projectDir: string, session: Session): string | null {
  const scope = nameScope(store, projectDir);
  return scope === null ? null : (eligibleBinding(store, session, scope)?.name ?? null);
}

/** The names by which the open sessions can be written to in BoToB, by session id, without those that share one. */
export function botobNames(store: Store, open: readonly Session[]): ReadonlyMap<string, string> {
  const scope = nameScope(store, path.dirname(store.folder));
  return new Map(scope === null ? [] : wakeableBindings(store, open, scope).map(({ sessionId, name }) => [sessionId, name]));
}

export function withBotob(store: Store, projectDir: string, listed: readonly ListedSession[]): (ListedSession & { botob?: BotobStanding })[] {
  const scope = nameScope(store, projectDir);
  if (scope === null) return [...listed];
  const sessions = new Map(store.sessions.currentPlannerSessions().map((session) => [session.name, session]));
  return listed.map((session) => {
    const current = sessions.get(session.address);
    const binding = current === undefined ? null : eligibleBinding(store, current, scope);
    return binding === null ? session : { ...session, botob: { state: "verified", name: binding.name, verified_at: binding.verifiedAt } };
  });
}

import { realpathSync } from "node:fs";
import path from "node:path";
import { PLANNER_ROLE, type Session, type Store } from "../record/index.ts";
import { botobOn, hostRole, projectDbPath, readSettings } from "../workspace/index.ts";
import type { ListedSession } from "./addresses.ts";

export const isOpenMainPlanner = (store: Store, session: Session): boolean =>
  hostRole(store, session.host) === PLANNER_ROLE && session.endedAt === null && session.parentId === null && store.sessions.isPlannerSession(session.id);

export type BotobStanding = { state: "verified"; verified_at: string };

export function withBotob(store: Store, projectDir: string, listed: readonly ListedSession[]): (ListedSession & { botob?: BotobStanding })[] {
  try {
    if (!botobOn(readSettings(store))) return [...listed];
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

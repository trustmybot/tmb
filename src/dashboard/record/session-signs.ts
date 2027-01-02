// The signs of life of a conversation or of an agent's own session, read from its sessions by one rule for every page that shows them.
import type { sessionLiveness, Store } from "../../engine/index.ts";
import type { LiveConversation, Row } from "../answers/index.ts";

/** Puts a conversation's current session first. */
export const CURRENT_SESSION_FIRST = "ORDER BY ended_at IS NULL DESC, started_at DESC, id DESC";

export type SessionSignsReader = (sessions: readonly Row[]) => Pick<LiveConversation, "last_event_at" | "live" | "live_by">;

/** Reads what the sessions of one card, of those in `rows`, say together, the current one first: the first of them with a sign of life gives the card's. */
export function sessionSignsReader(store: Store, rows: readonly Row[], liveBy: ReturnType<typeof sessionLiveness>): SessionSignsReader {
  const lastEvents = store.sessions.lastEventsAt(rows.map((s) => String(s.id)));
  const lastEventOf = (s: Row) => lastEvents.get(String(s.id)) ?? String(s.started_at);
  return (sessions) => {
    let liveness: ReturnType<typeof liveBy> = null;
    for (const s of sessions) liveness ??= liveBy({ id: String(s.id), host: String(s.host), last_event_at: lastEventOf(s) });
    return {
      last_event_at: [...sessions.map(lastEventOf), ...(liveness?.activeAt ? [liveness.activeAt] : [])].reduce((a, b) => (a > b ? a : b)),
      live: liveness !== null,
      live_by: liveness?.by ?? null,
    };
  };
}

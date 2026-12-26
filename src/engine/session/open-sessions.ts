// The project's planner sessions as they are now, open and closed: what the routing of news and the messages between sessions both read.
import type { Session, Store } from "../record/index.ts";
import { type ConnectionReader, openRuns, type ProjectConnections, sessionLiveness } from "./liveness.ts";
import type { ActivityProbe, ActivitySource } from "./stalled-runs.ts";

/** What tells which sessions are open; with none of it, a recent event in the record does. */
export type SessionSigns = { activity?: ActivitySource; connections?: ConnectionReader };

/** The signs of a project's open sessions, from what the entry point gave. */
export function signsOf(projectDir: string, { activity, connections }: { activity?: ActivityProbe; connections?: ProjectConnections }): SessionSigns {
  return {
    ...(activity === undefined ? {} : { activity: { projectDir, probe: activity } }),
    ...(connections === undefined ? {} : { connections: () => connections(projectDir) }),
  };
}

export type PlannerSessions = {
  open: readonly Session[];
  closed: readonly Session[];
  lastEventAt(session: Session): string;
  /** Whether an open session did something of late, as `sessionLiveness` counts it with no connection to read; one only connected is idle. */
  isAtWork(session: Session): boolean;
};

/** The planner sessions now; the session `asking`, when there is one, is open. */
export function plannerSessionsNow(store: Store, asking: string | null, signs: SessionSigns): PlannerSessions {
  const sessions = store.sessions.plannerSessions();
  const now = new Date();
  const lastEvents = store.sessions.lastEventsAt(sessions.map(({ id }) => id));
  const lastEventAt = (session: Session): string => lastEvents.get(session.id) ?? session.startedAt;
  const seen = (session: Session) => ({ id: session.id, host: session.host, last_event_at: lastEventAt(session) });
  const runs = openRuns(store, now, signs.activity);
  const liveBy = sessionLiveness(store, runs, now, signs.activity, connectionsNow(signs.connections));
  const activeBy = sessionLiveness(store, runs, now, signs.activity);
  const { open = [], closed = [] } = Object.groupBy(sessions, (session) => (session.id === asking || liveBy(seen(session)) !== null ? "open" : "closed"));
  return { open, closed, lastEventAt, isAtWork: (session) => session.id === asking || activeBy(seen(session)) !== null };
}

/** The connections as they are now; null when they cannot be read, so recent activity tells which session is open. */
function connectionsNow(read: ConnectionReader | undefined): ReturnType<ConnectionReader> {
  try {
    return read?.() ?? null;
  } catch {
    return null;
  }
}

// The project's conversations as they are now, open and closed, each by its current session: what the routing of news and the claims of changes both read.
import type { SessionFacts, Store } from "../record/index.ts";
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
  open: readonly SessionFacts[];
  closed: readonly SessionFacts[];
  lastEventAt(session: SessionFacts): string;
  /** Whether an open session did something of late, as `sessionLiveness` counts it with no connection to read; one only connected is idle. */
  isAtWork(session: SessionFacts): boolean;
};

/** The current session of each conversation that the sessions these name are in, once. */
export const sessionsNow = (store: Store, named: readonly { sessionId: string | null }[]): string[] => [
  ...new Set(named.flatMap(({ sessionId }) => (sessionId === null ? [] : [store.sessions.newestOf(sessionId)]))),
];

/** The current session of each conversation, open while any session of the conversation is; the one `asking` is in, when there is one, is open, unless its chat is open in another project and only called a tool here. */
export function plannerSessionsNow(store: Store, asking: string | null, signs: SessionSigns): PlannerSessions {
  const sessions = store.sessions.plannerSessions();
  const asked = asking === null ? null : store.sessions.newestOf(asking);
  const own = asked === null || store.sessions.isOver(asked) ? null : asked;
  const now = new Date();
  const lastEvents = store.sessions.lastEventsAt(sessions.map(({ id }) => id));
  const lastEventAt = (session: SessionFacts): string => lastEvents.get(session.id) ?? session.startedAt;
  const seen = (session: SessionFacts) => ({ id: session.id, host: session.host, last_event_at: lastEventAt(session) });
  const runs = openRuns(store, now, signs.activity);
  const liveBy = sessionLiveness(store, runs, now, signs.activity, connectionsNow(signs.connections));
  const activeBy = sessionLiveness(store, runs, now, signs.activity);
  const together = Map.groupBy(sessions, ({ conversationId }) => conversationId);
  const isLive = (session: SessionFacts, judge: typeof liveBy): boolean => session.id === own || together.get(session.conversationId)!.some((each) => judge(seen(each)) !== null);
  const { open = [], closed = [] } = Object.groupBy(store.sessions.currentPlannerSessions(), (session) => (isLive(session, liveBy) ? "open" : "closed"));
  return { open, closed, lastEventAt, isAtWork: (session) => isLive(session, activeBy) };
}

/** The connections as they are now; null when they cannot be read, so recent activity tells which session is open. */
function connectionsNow(read: ConnectionReader | undefined): ReturnType<ConnectionReader> {
  try {
    return read?.() ?? null;
  } catch {
    return null;
  }
}

// Whether a session is open: its host's tool server is connected to tmb, or, where no connection can tell, it was active a short time ago.
// The one rule, which the dashboard's Live page and the routing of news both read; the end in the record alone never says it.
import type { Store } from "../record/index.ts";
import { type ActivitySource, lastActive, QUIET_AFTER_MS, stalledRuns } from "./stalled-runs.ts";

/** What made a session live: its tool server's connection to tmb open on this machine, or, where no lease can tell, a recent event in the record or recent activity its host shows. */
export type LiveSignal = "connection" | "recent_event";

type Liveness = { by: LiveSignal; activeAt: string | null };

type NamedByLease = readonly { host: string; hostSessionId: string }[];

/**
 * The tool servers running on this machine for the project: the `sessions` their leases name, whether one is `unnamed`
 * (an older build's, one before its first tool call, or one whose host gave no id), and the hosts whose servers name their session.
 * `elsewhere` are the sessions that only tool servers of other projects name; left out, none is known.
 */
export type Connections = { sessions: NamedByLease; unnamed: boolean; namingHosts: readonly string[]; elsewhere?: NamedByLease };

/** Reads the connections now; null when this tmb keeps no lease for a session. */
export type ConnectionReader = () => Connections | null;

/** Reads a project's connections, given its folder. */
export type ProjectConnections = (projectDir: string) => Connections | null;

/** An open run's signs of life: `stalled` by the engine's rule now, else `stalled_at`, when it will be if the record gains nothing more on it. */
export type RunSigns = { stalled: boolean; stalled_at: string | null; last_event_at: string };

/** The signs of an open run, with the session that started it. */
export type SessionRun = RunSigns & { session_id: string | null };

/** The judge of open runs: each id stalled now, by the engine's rule, and the signs of any run from its last event in the record. */
export function runSigns(store: Store, now: Date, source?: ActivitySource): (id: string, lastEventAt: string) => RunSigns {
  const stalled = new Map(stalledRuns(store, now, source).map((run) => [run.run.id, run]));
  const open = new Map(store.unendedRuns().map((run) => [run.id, run]));
  return (id, lastEventAt) => {
    const held = stalled.get(id);
    const seen = held?.lastActiveAt != null && held.lastActiveAt > lastEventAt ? held.lastActiveAt : lastEventAt;
    if (held !== undefined && held.judgment !== "slow") return { stalled: true, stalled_at: null, last_event_at: seen };
    const run = open.get(id);
    if (run === undefined) return { stalled: false, stalled_at: null, last_event_at: seen };
    const usualEnd = Date.parse(store.runOpenSince(run)) + store.usualDuration(run.role, now).thresholdMs;
    return { stalled: false, stalled_at: new Date(Math.max(usualEnd, Date.parse(seen) + QUIET_AFTER_MS)).toISOString(), last_event_at: seen };
  };
}

const isRunning = (run: RunSigns, now: number): boolean => !run.stalled && (run.stalled_at === null || now < Date.parse(run.stalled_at));

/**
 * The judge of sessions. One a running tool server's lease names is live by its connection, whatever its last event. One no
 * lease names is live by the record only where a lease could not have named it: its host's servers name none, a running
 * server of the project names none, or `connections` is not given. That rule: a run still running under it, an event of its
 * own or of one of its runs in the last QUIET_AFTER_MS, the engine's one window for a session still in use, or its host
 * showing it active in that window, which says nothing of a session that only another project's running server names, as
 * activity does not tell the project. A run counts for the current session of the conversation it was started in. A lease of
 * the project stands for the session that carries on the one it names, another project's only for the one it names. A session
 * that a clear ended is not live, as its host goes on under another id, and neither is one whose chat is open in another project, though
 * a tool server of this one may stay connected to it.
 */
export function sessionLiveness(store: Store, runs: readonly SessionRun[], now: Date, source?: ActivitySource, connections?: Connections | null): (session: { id: string; host: string; last_event_at: string }) => Liveness | null {
  const under = Map.groupBy(runs, (run) => (run.session_id === null ? null : store.sessions.newestOf(run.session_id)));
  const isRecent = (at: string) => now.getTime() - Date.parse(at) < QUIET_AFTER_MS;
  const idsOf = (named: NamedByLease = []) => named.flatMap(({ host, hostSessionId }) => store.sessions.factsOf(host, hostSessionId)?.id ?? []);
  const connected = new Set(idsOf(connections?.sessions).map((id) => store.sessions.newestOf(id)));
  const elsewhere = new Set(idsOf(connections?.elsewhere));
  const over = new Set(store.sessions.endedForGood().map(({ id }) => id));
  const leaseTells = (host: string) => connections != null && !connections.unnamed && connections.namingHosts.includes(host);
  return (session) => {
    if (over.has(session.id)) return null;
    if (connected.has(session.id)) return { by: "connection", activeAt: null };
    if (leaseTells(session.host)) return null;
    const own = under.get(session.id) ?? [];
    if (isRecent(session.last_event_at) || own.some((run) => isRunning(run, now.getTime()) || isRecent(run.last_event_at))) return { by: "recent_event", activeAt: null };
    if (elsewhere.has(session.id)) return null;
    const activeAt = lastActive(source, store.sessions.getFacts(session.id), null)?.toISOString() ?? null;
    return activeAt !== null && isRecent(activeAt) ? { by: "recent_event", activeAt } : null;
  };
}

/** Every run with no end in the record, with its signs of life. */
export function openRuns(store: Store, now: Date, source?: ActivitySource): SessionRun[] {
  const signsOf = runSigns(store, now, source);
  return store.unendedRuns().map((run) => ({ session_id: run.sessionId, ...signsOf(run.id, store.runs.lastEventAt(run.id)) }));
}

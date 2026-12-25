// The Live page's read as its parts: each open run judged by the engine's one rule for a run that may have
// stalled, and the shapes the page shows.
import { type ActivitySource, type ModelUsage, QUIET_AFTER_MS, runCostOf, sessionActive, stalledRuns, type Store } from "../../engine/index.ts";
import type { BoundPullRequest } from "./pull-request-reads.ts";

/** An open run's signs of life: `stalled` by the engine's rule now, else `stalled_at`, when it will be if the record gains nothing more on it. */
export type RunSigns = { stalled: boolean; stalled_at: string | null; last_event_at: string };

/** A run with no end in the record; `session_id` is null when the record names no session for it. */
export type LiveRun = RunSigns & {
  id: string;
  session_id: string | null;
  role: string;
  host: string | null;
  model: string | null;
  requested_model: string | null;
  effort: string | null;
  task_id: string | null;
  task_title: string | null;
  issue_id: string | null;
  issue_title: string | null;
  started_at: string;
};

/** What made a session live: its tool server's connection to tmb open on this machine, or, where no lease can tell, a recent event in the record. */
export type LiveSignal = "connection" | "recent_event";

/**
 * The tool servers running on this machine for the project: the `sessions` their leases name, whether one is `unnamed`
 * (an older build's, one before its first tool call, or one whose host gave no id), and the hosts whose servers name their session.
 */
export type Connections = { sessions: readonly { host: string; hostSessionId: string }[]; unnamed: boolean; namingHosts: readonly string[] };

/** Reads the connections now; null when this tmb keeps no lease for a session. */
export type ConnectionReader = () => Connections | null;

/**
 * An open host session, or an ended one that a run without an end still names; `repos` are those of its tasks and runs, none in a
 * project of one repo. `launch_folder` is the folder it was launched in, relative to the project root, `.` for the root,
 * null when the record has none. `live_by` is the signal that made it live, null for one that is not; `live` says the same as a flag.
 */
export type LiveSession = { id: string; host: string; role: string; model: string | null; repos: string[]; launch_folder: string | null; started_at: string; ended_at: string | null; last_event_at: string; live: boolean; live_by: LiveSignal | null };

/** A task in progress or in review with its latest run; `run_open` tells whether that run is among the live ones. */
export type LiveTask = {
  id: string;
  title: string;
  state: string;
  issue_id: string;
  issue_title: string;
  pull_request: BoundPullRequest | null;
  repo: string | null;
  run_id: string | null;
  run_role: string | null;
  run_host: string | null;
  run_outcome: string | null;
  run_ended_at: string | null;
};

/** GET /api/live. */
export type LiveWork = {
  project: string;
  frozen: { reason: string; at: string } | null;
  /** The tasks bound to no pull request, the abandoned left out. */
  tasks_in_no_pull_request: number;
  sessions: LiveSession[];
  runs: LiveRun[];
  tasks: LiveTask[];
  last_run_at: string | null;
};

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
 * showing it active in that window.
 */
export function sessionLiveness(store: Store, runs: readonly LiveRun[], now: Date, source?: ActivitySource, connections?: Connections | null): (session: Pick<LiveSession, "id" | "host" | "last_event_at">) => LiveSignal | null {
  const under = Map.groupBy(runs, (run) => run.session_id);
  const isRecent = (at: string) => now.getTime() - Date.parse(at) < QUIET_AFTER_MS;
  const connected = new Set((connections?.sessions ?? []).flatMap(({ host, hostSessionId }) => store.sessionOf(host, hostSessionId)?.id ?? []));
  const leaseTells = (host: string) => connections != null && !connections.unnamed && connections.namingHosts.includes(host);
  return (session) => {
    if (connected.has(session.id)) return "connection";
    if (leaseTells(session.host)) return null;
    const own = under.get(session.id) ?? [];
    if (isRecent(session.last_event_at) || own.some((run) => isRunning(run, now.getTime()) || isRecent(run.last_event_at))) return "recent_event";
    const held = store.getSession(session.id);
    return held !== null && sessionActive(held, now, source) ? "recent_event" : null;
  };
}

/** The model a session's main agent used last, as its usage names it; null until usage is read. */
export function latestModel(cost: unknown): string | null {
  const used = runCostOf(cost);
  if (!Array.isArray(used)) return null;
  const latest = (used as ModelUsage[]).reduce<ModelUsage | null>((held, usage) => (held === null || (usage.lastUsedAt ?? "") > (held.lastUsedAt ?? "") ? usage : held), null);
  return latest?.model ?? null;
}

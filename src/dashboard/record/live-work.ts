// The Live page's read as its parts: each open run judged by the engine's one rule for a run that may have
// stalled, and the shapes the page shows.
import { type ActivitySource, type ModelUsage, QUIET_AFTER_MS, runCostOf, sessionActive, stalledRuns, type Store } from "../../engine/index.ts";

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
  feature_id: string | null;
  feature_name: string | null;
  started_at: string;
};

/**
 * An open host session, or an ended one that a run without an end still names; `repos` are those of its tasks and runs, none in a
 * project of one repo. `live` is false for one with no end in the record and no recent event: its host never reported its end.
 */
export type LiveSession = { id: string; host: string; role: string; model: string | null; repos: string[]; started_at: string; ended_at: string | null; last_event_at: string; live: boolean };

/** A task in progress or in review with its latest run; `run_open` tells whether that run is among the live ones. */
export type LiveTask = {
  id: string;
  title: string;
  state: string;
  issue_id: string;
  issue_title: string;
  feature_id: string | null;
  feature_name: string | null;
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
  open_features: number;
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
 * The judge of sessions: live with a run still running under it, with an event of its own or of one of its runs in the last
 * QUIET_AFTER_MS, the engine's one window for a session still in use, or when its host shows it active in that window.
 */
export function sessionLiveness(store: Store, runs: readonly LiveRun[], now: Date, source?: ActivitySource): (session: Pick<LiveSession, "id" | "last_event_at">) => boolean {
  const under = Map.groupBy(runs, (run) => run.session_id);
  const isRecent = (at: string) => now.getTime() - Date.parse(at) < QUIET_AFTER_MS;
  return (session) => {
    const own = under.get(session.id) ?? [];
    if (isRecent(session.last_event_at) || own.some((run) => isRunning(run, now.getTime()) || isRecent(run.last_event_at))) return true;
    const held = store.getSession(session.id);
    return held !== null && sessionActive(held, now, source);
  };
}

/** The model a session's main agent used last, as its usage names it; null until usage is read. */
export function latestModel(cost: unknown): string | null {
  const used = runCostOf(cost);
  if (!Array.isArray(used)) return null;
  const latest = (used as ModelUsage[]).reduce<ModelUsage | null>((held, usage) => (held === null || (usage.lastUsedAt ?? "") > (held.lastUsedAt ?? "") ? usage : held), null);
  return latest?.model ?? null;
}

// The shapes of the Live page's read. The engine judges which run may have stalled and which session is live.
import { type LiveSignal, type ModelUsage, runCostOf, type RunSigns } from "../../engine/index.ts";
import type { BoundPullRequest } from "./pull-request-reads.ts";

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

/** The model a session's main agent used last, as its usage names it; null until usage is read. */
export function latestModel(cost: unknown): string | null {
  const used = runCostOf(cost);
  if (!Array.isArray(used)) return null;
  const latest = (used as ModelUsage[]).reduce<ModelUsage | null>((held, usage) => (held === null || (usage.lastUsedAt ?? "") > (held.lastUsedAt ?? "") ? usage : held), null);
  return latest?.model ?? null;
}

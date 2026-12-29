// The Live page: the sessions, the runs with no end and the tasks under way.
import type { BoundPullRequest, WorkDelivery } from "./pull-requests.ts";
import type { NamedSession, RanOn, RunRanOn } from "./work.ts";

/** A run with no end in the record; `stalled_at` is when the engine's stale rule would hold it if the record gains nothing more on it, and `session_id` is null when the record names no session for it. */
export type LiveRun = RunRanOn & {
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
  stalled: boolean;
  stalled_at: string | null;
  last_event_at: string;
  /** The session of a planner's own run; null for any other role's. */
  author_session: NamedSession | null;
  /** What a review of a whole feature branch judges; any other run has none. */
  delivery?: WorkDelivery;
};

/**
 * An open host session, or an ended one that a run without an end still names; `repos` are those of its tasks and runs, none in a
 * project of one repo. `launch_folder` is the folder it was launched in, relative to the project root, `.` for the root,
 * null when the record has none. `live_by` is the signal that made it live, null for one that is not; `live` says the same as a flag.
 * `ran_on` is what the run claimed by a session of another role than the planner ran on; null for a planner's.
 */
export type LiveSession = NamedSession & { ran_on: RanOn | null; id: string; role: string; repos: string[]; launch_folder: string | null; started_at: string; ended_at: string | null; last_event_at: string; live: boolean; live_by: "connection" | "recent_event" | null };

/** A task in progress or in review with its latest run. */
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
  /** What the latest run ran on; null with no run. */
  run_ran_on: RanOn | null;
  /** The session of a latest run that is a planner's own. */
  run_session: NamedSession | null;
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

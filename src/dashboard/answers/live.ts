// The Live page: the conversations, the agents in a session of their own, the runs with no end and the tasks under way.
import type { BoundPullRequest, WorkDelivery } from "./pull-requests.ts";
import type { NamedSession, RanOn, RunRanOn } from "./work.ts";

/** A run with no end in the record; `stalled_at` is when the engine's stale rule would hold it if the record gains nothing more on it, `session_id` is null when the record names no session for it. */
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
 * What a card says of a conversation or of an agent's own session. `repos` are those of its tasks and runs, none in a project of one
 * repo. `launch_folder` is the folder it was launched in, relative to the project root, `.` for the root, null when the record
 * has none. `last_event_at` is the record's last event of it, or its host's last activity where that made it live and is later.
 * `live_by` is the signal that made it live, null for one that is not; `live` says the same as a flag.
 */
type LiveSigns = { repos: string[]; launch_folder: string | null; ended_at: string | null; last_event_at: string; live: boolean; live_by: "connection" | "recent_event" | null };

/**
 * A conversation with an open session, or with a run without an end in any of its sessions, by its own `id`. `session_ids` are
 * those of all its sessions, whose runs its card holds, `launch_folder` is its current session's, and
 * `ended_at` is null while one of its sessions is open.
 */
export type LiveConversation = NamedSession & LiveSigns & { id: string; session_ids: string[] };

/** An agent's own session, of no conversation: an open one, or an ended one that a run without an end still names. `ran_on` is what the run it claimed ran on; null for one with the planner's role. */
export type LiveSession = NamedSession & LiveSigns & { id: string; role: string; ran_on: RanOn | null };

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
  conversations: LiveConversation[];
  /** The sessions of no conversation: a worker's or a reviewer's own. */
  sessions: LiveSession[];
  runs: LiveRun[];
  tasks: LiveTask[];
  last_run_at: string | null;
};

// The Overview: its counts, what needs attention and the latest activity.
import type { WorkDelivery } from "./pull-requests.ts";
import type { Row } from "./rows.ts";

/** GET /api/summary. */
export type Summary = {
  issues: { open: number; closed: number };
  tasks_by_state: Array<{ state: string; count: number }>;
  /** The tasks bound to no pull request, the abandoned left out. */
  tasks_in_no_pull_request: number;
  open_runs: number;
  recent_runs: Row[];
};

/** The work a Needs attention entry is on, which names the page it links to; `feature` is told by its delivery. */
export type AttentionWorkKind = "task" | "feature" | "issue";

/** What an entry is about: only work on a feature branch has a delivery. */
export type AttentionWork = { work_kind: "feature"; delivery: WorkDelivery } | { work_kind: Exclude<AttentionWorkKind, "feature">; delivery: null };

/** One of GET /api/needs-attention: the exceptions the engine's needs-attention derivation holds, in its order, then the open issues whose decision waits for the user, newest first. */
export type AttentionEntry = AttentionWork & {
  work_id: string;
  work_name: string;
  cause: "task_failed" | "review_failed" | "review_stale" | "outcomes_unmet" | "outcomes_missing" | "close_missed" | "text_edited" | "ticks_unconfirmed" | "decision_waits";
  /** The commit sha or event id the condition rests on; the label, for a decision that waits. */
  revision: string;
  /** What resolves it: a tool, or an edit of the work. */
  resolved_by: string;
  /** When the condition arose: the time of the event it rests on, else when its work last changed; null when the record cannot say. */
  at: string | null;
};

/** One of GET /api/live-activity: a run as /api/runs answers it, marked running while the record has no end for it. */
export type ActivityRun = Row & { running: boolean };

// The record's work by project: what each project has under way, blocked, planned and finished, and which projects changed together.
import type { NamedSession } from "./work.ts";

/** Why an issue is under way: its newest task in progress or in review, its branch's open pull request, its open branch, or work that merged while the issue stays open. */
export type NowReason =
  | { reason: "task"; detail: { task_id: string; title: string } }
  | { reason: "pull_request"; detail: { pull_request_id: string; title: string | null } }
  | { reason: "branch"; detail: { feature_id: string; name: string } }
  /** How many of its required outcomes are ticked; one struck out counts in neither. */
  | { reason: "outcomes"; detail: { ticked: number; total: number } };

/** What an issue waits for: the user's decision, another open issue, or the fix of its branch's failed review. */
export type BlockedReason =
  | { reason: "decision"; detail: null }
  | { reason: "issue"; detail: { issue_id: string; title: string } }
  | { reason: "review"; detail: { feature_id: string; name: string } };

export type PlannedReason = { reason: null; detail: null };

/** An open issue, with why it is in its group. */
export type LiveItem<Reason = NowReason | BlockedReason | PlannedReason> = { issue_id: string; title: string; priority: string | null; milestone: string | null } & Reason;

/** A merged pull request with the issues it serves. */
export type FinishedItem = { pull_request_id: string; title: string | null; merged_at: string; issues: { id: string; title: string }[] };

/** The conversation that works on a project, by its own `id`; `live` and `last_event_at` are as a LiveConversation's. */
export type ProjectConversation = NamedSession & { id: string; live: boolean; last_event_at: string };

/**
 * A project: an area, by its whole label, or a repo, for the work with no area label. `why` is the label's description,
 * null for a repo. `counts` are the whole project's, whatever a search leaves in the lists; `needs_you` counts what waits for the user's
 * decision and `waiting` the rest of what is blocked.
 */
export type LiveProject = {
  name: string;
  why: string | null;
  kind: "area" | "repo";
  conversation: ProjectConversation | null;
  counts: { now: number; needs_you: number; waiting: number; planned: number; finished: number };
  now: LiveItem<NowReason>[];
  blocked: LiveItem<BlockedReason>[];
  planned: LiveItem<PlannedReason>[];
  finished: FinishedItem[];
};

/** GET /api/live-projects. `days` is how far back `finished` and `links` go; a link joins two areas by how many merged pull requests are in both. */
export type LiveProjects = { days: number; projects: LiveProject[]; links: { a: string; b: string; count: number }[] };

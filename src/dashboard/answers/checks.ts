// The checks of a task's work: those tmb runs at a close, and those the remote runs that failed.
import type { LinkedTask, ShownEnding } from "./work.ts";

/** One command of a check run, as the record holds it: one refused before any command ran has only its command, status and reason, and an older one may lack its output. */
export type CheckCommand = {
  command: string;
  status: "passed" | "failed" | "not_run";
  /** Null when it never ran, or was stopped by a signal or the time limit. */
  exitCode?: number | null;
  startedAt?: string | null;
  endedAt?: string | null;
  outputTail?: string | null;
  reason?: string;
};

/** A pull request as a failed check names it; `head_commit` is its commit the failure is judged by, null when the record names none. */
export type PullRequestRef = { id: string; url: string; head_commit: string | null };

/** A failed attempt of a check on the remote, on a pull request, a merge queue or a base branch. */
export type FailedRemoteCheck = {
  id: string;
  name: string;
  /** Its page on the remote; null when the remote gives none. */
  url: string | null;
  ran_on: "pull_request" | "merge_queue" | "base_branch";
  /** The base branch it ran on, or that its merge queue merges into; null for one on a pull request. */
  branch: string | null;
  /** The pull request it ran on; both null for one on a base branch or a merge queue. */
  pull_request_id: string | null;
  pull_request_url: string | null;
  /** The pull request it ran on, or those tied to it, the last merged first. */
  pull_requests: PullRequestRef[];
  /** The commit it ran on. */
  head_commit: string;
  /** That commit's page on the remote; null for one on a pull request, whose own page shows it. */
  commit_url: string | null;
  /** The remote's word for its result, such as `failure` or `timed_out`. */
  conclusion: string;
  /** When it ended; null when the remote names no time. */
  ended_at: string | null;
  recorded_at: string;
  /** How it ended; null while that is not known. */
  ending: Exclude<ShownEnding, "gone">;
  /** Our own review had passed the failing commit, or that of a pull request tied to it, before the check failed, as the engine reads it. */
  escaped_review: boolean;
  /** The pull requests whose commit such a review had passed, and when. */
  passed_reviews: Array<{ pull_request_id: string; at: string }>;
  /** The tasks it may come from: candidates, never the cause. */
  may_come_from: LinkedTask[];
  /** The tasks started or reopened to fix it. */
  fixed_by: LinkedTask[];
};

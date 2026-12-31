// The pull requests and what is bound to them: the tasks, and the issues they close or serve.
import type { FailedRemoteCheck } from "./checks.ts";
import type { ShownRemoteEdit } from "./remote-changes.ts";
import type { PullRequestTask, TasksUsage } from "./tasks.ts";
import type { Actor, NamedSession, RanOn, TitledState, WorkPlanner } from "./work.ts";

/** What a pull request is tied to: its task or feature branch, else only the issues it closes, `unread` while those have not been read, else nothing. */
export type PullRequestLink = "task" | "feature" | "unread" | "issue" | "nothing";

/** Who made the record's row of a pull request, the session when that was a planner, and what any other agent ran on. */
export type PullRequestOpener = { created_by: Actor | null; author_session: NamedSession | null; author_ran_on: RanOn | null };

/** A pull request as the syncer mirrors it. */
export type PullRequestRow = PullRequestOpener & {
  id: string;
  url: string;
  /** Null until the syncer reads it, as are its branches. */
  title: string | null;
  head_branch: string | null;
  base_branch: string | null;
  state: string;
  draft: boolean;
  /** The remote account that opened it; null when the record names none. */
  author: string | null;
  /** The remote's own word for its checks; null when not recorded. */
  checks: string | null;
  /** How many failed checks the record holds on any of its commits, or on a merge queue's commit it was dropped with, those that passed later included. */
  failed_checks: number;
  linked_to: PullRequestLink;
  /** How it was linked to its task or feature branch, `tmb`, `commit` or `branch_name`; null when it is linked to neither. */
  link_source: string | null;
  task_id: string | null;
  task_title: string | null;
  feature_id: string | null;
  feature_name: string | null;
  milestone: string | null;
  review_decision: string | null;
  /** The merge method it merges by itself with once it may; null when auto-merge is off or not recorded. */
  auto_merge: string | null;
  head_commit: string | null;
  /** Null while the syncer has not read them, as is `closes`, the numbers of the issues it closes. */
  labels: string[] | null;
  closes: number[] | null;
  opened_at: string;
  /** When it merged on the remote; null when it did not, or no time is recorded. */
  merged_at: string | null;
  updated_at: string;
  /** When the remote no longer had it; null while it does. */
  remote_gone_at: string | null;
};

/** What only a pull request's own page reads; the list leaves it out. Each is null while not stored. */
export type DescriptionAndSize = { body: string | null; additions: number | null; deletions: number | null; changed_files: number | null; commit_count: number | null };

/** An issue a pull request is linked to; one the record does not hold is known by its number and its page on the remote. */
export type IssueOfPullRequest = { id: string; title: string } | { id: null; number: number; url: string };

/** A pull request as the tasks bound to it name it; `number` is null when its url ends in none. */
export type BoundPullRequest = { id: string; number: number | null; title: string | null; state: string; url: string; draft: boolean; merged: boolean; opened_at: string; merged_at: string | null };

/** What the work on a feature branch delivers or decides: the pull request its tasks are in, null while one is in none, then the issues of those, and how many tasks it is. */
export type WorkDelivery = { pull_request: BoundPullRequest | null; issues: Array<{ id: string; title: string }>; tasks: number };

/** An issue a pull request's own page lists, with what its status circle draws. */
export type PullRequestIssue = TitledState & { status: string | null; status_category: string | null; priority: string | null };

/** How an issue's tasks, the abandoned left out, are shared out: `here` in this pull request, the rest in `elsewhere`, oldest pull request first, or in none yet. */
export type IssueTaskShare = { issue: PullRequestIssue; here: number; total: number; elsewhere: Array<BoundPullRequest & { tasks: number }>; in_no_pull_request: number };

/** An issue's tasks bound to one pull request that cites it, oldest first, none when it only closes the issue; `pull_request` is null for those bound to none, and `closes_issue` says that it closes the issue. */
export type TaskGroup = { pull_request: BoundPullRequest | null; closes_issue: boolean; tasks: PullRequestTask[] };

/** GET /api/pull-requests/:id. */
export type PullRequestDetail = {
  pull_request: PullRequestRow & DescriptionAndSize & { planners: WorkPlanner[] };
  failed_checks: FailedRemoteCheck[];
  /** The issues it closes, each by its number, with the record's own issue when it holds one. */
  issues: Array<{ number: number; url: string; issue: PullRequestIssue | null }>;
  /** The tasks bound to it, of its feature branch or its own: each task is bound to at most one pull request. */
  tasks: PullRequestTask[];
  tasks_usage: TasksUsage;
  /** One entry for each issue it closes that the record holds and each issue of its tasks, oldest issue first. */
  issue_tasks: IssueTaskShare[];
  /** The edits somebody else made on the remote of the user's comments on it that wait for an answer, or whose answer is not there yet. */
  remote_edits: ShownRemoteEdit[];
};

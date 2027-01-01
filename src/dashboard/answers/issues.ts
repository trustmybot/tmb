// An issue's own page, and what a new issue can name.
import type { BoundPullRequest, PullRequestIssue, TaskGroup } from "./pull-requests.ts";
import type { PendingChange, ShownRemoteEdit, ShownTicks } from "./remote-changes.ts";
import type { Row } from "./rows.ts";
import type { TasksUsage } from "./tasks.ts";

/** How one issue links to another: the other is its parent, blocks it, or is the issue it duplicates. */
export type IssueLinkKind = "parent" | "blocked_by" | "duplicate_of";

/** The issue at the other end of a live link; `stage` is what a blocked_by link blocks, null when not recorded. */
export type LinkedIssue = { kind: IssueLinkKind; stage: string | null; id: string; title: string; state: string; status: string | null; status_category: string | null; priority: string | null; updated_at: string };

/** A pull request of an issue; `checks` is the remote's own word for its checks, null when not recorded. */
export type IssuePullRequest = Pick<BoundPullRequest, "id" | "url" | "title" | "state" | "draft"> & { checks: string | null };

/** GET /api/issues/:id. */
export type IssueDetail = {
  issue: Row;
  /** The repo's path in the project, `.` for the project folder; null when the issue names none. */
  repo: string | null;
  /** `links` are the issue's own; `linked` are those other issues hold to it, such as a sub-issue's parent link. */
  relationships: { links: LinkedIssue[]; linked: LinkedIssue[] };
  /** Null for an issue that has none or is itself one. */
  intent: PullRequestIssue | null;
  pull_requests: IssuePullRequest[];
  /** A decision's `link_status` is what its live links say of it, null when none does. */
  comments: Row[];
  decision_in_force: string | null;
  /** Its tasks grouped by the pull request each is bound to, oldest pull request first; a last group, `pull_request` null, holds those bound to none. */
  task_groups: TaskGroup[];
  tasks_usage: TasksUsage;
  milestones: string[];
  /** The user's changes GitHub did not take yet; the issue shows GitHub's value until it does. */
  pending: PendingChange[];
  /** The edits somebody else made on GitHub of its texts, those left out that a change in `pending` waits on. */
  remote_edits: ShownRemoteEdit[];
  ticks_to_confirm: ShownTicks[];
  /** The sidebar's fields the engine refuses to change here, as the issue is mirrored; none for a local issue. */
  changed_on_remote: string[];
};

/** One field of an issue form, as the engine's issue_form_list gives it. */
export type IssueFormField = {
  id: string;
  type: string;
  label: string;
  description: string | null;
  required: boolean;
  /** A dropdown's options as text; a checkboxes field's boxes. */
  options: Array<string | { label: string; required: boolean }>;
  render: string | null;
  multiple: boolean;
};

/** An issue form of the repo, or one that does not parse, with the reason and no fields. */
export type IssueForm = {
  file: string;
  error?: string;
  name: string | null;
  description: string | null;
  title: string | null;
  labels: string[];
  type: string | null;
  fields: IssueFormField[];
};

export type LabelGroupOptions = { name: string; at_most: number | null; labels: Array<{ name: string; description: string }> };

/** GET /api/issues/new: what an issue in the repo can name. */
export type IssueOptions = {
  forms: IssueForm[];
  /** Why the repo's forms could not be read, or null. */
  forms_problem: string | null;
  /** Each open, closed or gone from the remote; `on_remote` marks those the repo's remote has, the only ones a mirrored issue takes. */
  milestones: Array<{ title: string; state: string; on_remote: boolean }>;
  types: string[];
  /** The names the repo's issues are assigned to, and the project's `account`. */
  assignees: string[];
  label_groups: LabelGroupOptions[];
  /** The group that holds the engine's triage mark, or null when the project's labels have none. */
  triage_group: string | null;
};

// The lists of values the record's columns take. The schema checks only shape, so these lists are
// checked by the engine on each write, and a new kind, role or state is a code change, never a
// reshaped table (trustmybot/tmb#404). docs/contributing/ENUMS.md lists every one.

/** Open and closed: an issue's, a milestone's and a pull request's states, and a feature branch's (trustmybot/tmb#131). */
export const OPEN = "open";
export const CLOSED = "closed";
export const MERGED = "merged";
/** A task being worked on: its worktree is cut and a worker may run on it. */
export const IN_PROGRESS = "in_progress";
export const IN_REVIEW = "in_review";
/** A task whose work is done: folded into its feature branch, or merged. */
export const DONE = "done";
/** A task or a feature branch whose review passed in a repo with no remote; the Human merges it locally (trustmybot/tmb#183). */
export const APPROVED = "approved";
/** A task or a feature branch ended without its work, with the reason (trustmybot/tmb#170). */
export const ABANDONED = "abandoned";
/** The states a task takes. The engine names each where it moves a task (src/engine/tools/handlers/common.ts). */
export const TASK_STATES = [IN_PROGRESS, IN_REVIEW, APPROVED, DONE, "failed", ABANDONED] as const;
/** The states a feature branch takes; its closed is GitHub's, closed without a merge. */
export const FEATURE_STATES = [OPEN, APPROVED, "pr_open", MERGED, CLOSED, ABANDONED] as const;
/** The feature branch states not yet merged, closed or abandoned. */
export const OPEN_FEATURE_STATES = [OPEN, APPROVED, "pr_open"] as const;
/**
 * The states an event written before schema version 31 sets, and the one each now reads as. The
 * record keeps those events as they are; reading one maps its state, so a rebuild gives the rows
 * the step to version 31 left. No event written since sets an old value, so the map is never ambiguous.
 */
export const RENAMED_STATES: Readonly<Record<"task" | "feature", Readonly<Record<string, string>>>> = {
  task: { open: IN_PROGRESS, closed: DONE, ready: APPROVED, dropped: ABANDONED },
  feature: { ready: APPROVED, dropped: ABANDONED },
};
/**
 * The values an event written before a schema step sets, by record kind and column, and the one each
 * now reads as: a task's or a feature branch's state before version 31, and a gate decision's
 * `asked` before version 33, a run's stop cause `out_of_turns` or `killed` before version 34, a
 * task move's cause `dropped`, written by task_abandon before the cause took the name `abandoned` (no
 * column stores that cause, so it took no schema step), and a role change's permission `task.drop` or
 * `feature.drop` before version 35. A column is named as it is now: the value maps after RENAMED_COLUMNS
 * renames it. Those events stay as they were written.
 */
export const RENAMED_VALUES: Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, string>>>>>> = {
  task: { state: RENAMED_STATES.task, cause: { dropped: ABANDONED } },
  feature: { state: RENAMED_STATES.feature },
  gate_decision: { decision: { asked: "pending" } },
  run: { stop_cause: { out_of_turns: "max_turns", killed: "canceled" } },
  role_change: { permission: { "task.drop": "task.abandon", "feature.drop": "feature.abandon" } },
};
/**
 * The columns an event written before a schema step sets, by record kind, and the name each has now:
 * an abandoned task's or feature branch's reason before version 31, and the permission a role change
 * grants or revokes, its `action`, before version 33.
 */
export const RENAMED_COLUMNS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  task: { drop_reason: "abandon_reason" },
  feature: { drop_reason: "abandon_reason" },
  role_change: { action: "permission" },
};
/**
 * The record kinds an event written before schema version 32 names, and the one each now reads as: a
 * discussion is a comment and a guard decision a gate decision. Those events stay as they were written.
 */
export const RENAMED_RECORD_KINDS: Readonly<Record<string, string>> = { discussion: "comment", guard_decision: "gate_decision" };

export const ISSUE_STATES = ["open", "closed"] as const;
/**
 * An issue's priority, most pressing first (trustmybot/tmb#402). It binds tmb's own writes; a value
 * outside it that the syncer mirrors from the remote is kept as it is, and ordered after `low`.
 */
export const ISSUE_PRIORITIES = ["urgent", "high", "medium", "low"] as const;
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number];
/** GitHub's issue field a mirrored issue's priority follows, by its name there. */
export const PRIORITY_FIELD = "Priority";
/** The priority an issue's fields give, by field name: tmb's word for one of its four in any letter case, any other value as the remote gives it; null when they hold none. */
export function priorityIn(fields: Readonly<Record<string, unknown>>): string | null {
  const value = fields[PRIORITY_FIELD];
  if (typeof value !== "string" || value.trim() === "") return null;
  const word = value.trim().toLowerCase();
  return (ISSUE_PRIORITIES as readonly string[]).includes(word) ? word : value;
}
/** An issue's status in GitHub's words, lower case with `_` for a space: the open ones, then the closed ones. */
export const OPEN_ISSUE_STATUSES = ["draft", "backlog", "todo", "in_progress", "in_review"] as const;
export const CLOSED_ISSUE_STATUSES = ["done", "not_planned", "duplicate"] as const;
export const ISSUE_STATUSES = [...OPEN_ISSUE_STATUSES, ...CLOSED_ISSUE_STATUSES] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];
/** The category of an issue whose work is under way: an open issue in it is active. */
export const STARTED = "started";
/** The category GitHub puts each issue status in, by its key: the open ones, then the closed ones. */
export const ISSUE_STATUS_CATEGORIES = ["backlog", "planned", STARTED, "completed", "not_planned", "duplicate"] as const;
export type IssueStatusCategory = (typeof ISSUE_STATUS_CATEGORIES)[number];
/**
 * The category of each status on tmb's list, as GitHub answered it on 2026-12-22 (organization.planningStatuses).
 * It is for the statuses tmb sets itself, and for a remote that names no category; else the remote's own is kept.
 */
export const CATEGORY_OF_STATUS: Readonly<Record<IssueStatus, IssueStatusCategory>> = {
  draft: "backlog",
  backlog: "backlog",
  todo: "planned",
  in_progress: STARTED,
  in_review: STARTED,
  done: "completed",
  not_planned: "not_planned",
  duplicate: "duplicate",
};
/** How an issue links to another (trustmybot/tmb#402): the other is its parent, blocks it, or is the issue it duplicates. */
export const ISSUE_LINK_KINDS = ["parent", "blocked_by", "duplicate_of"] as const;
export type IssueLinkKind = (typeof ISSUE_LINK_KINDS)[number];
/**
 * What a blocked_by link blocks in the blocked issue (IP-13): starting its work, accepting it, or
 * merging it. A blocked_by link with none set is of uncertain stage, which never permits a merge.
 */
export const ISSUE_LINK_STAGES = ["implementation", "validation", "integration"] as const;
export type IssueLinkStage = (typeof ISSUE_LINK_STAGES)[number];
/** How a blocked_by link with no stage set reads. */
export const UNCERTAIN_STAGE = "uncertain";
/** How a decision or a note links to what it concerns: it replaces, narrows or contradicts another entry, waits on an issue, or applies to a piece of work. */
export const DECISION_LINK_KINDS = ["replaces", "narrows", "conflicts_with", "waits_on", "applies_to"] as const;
export type DecisionLinkKind = (typeof DECISION_LINK_KINDS)[number];
/** What a decision link points at, by its record kind; a `comment` is a decision or a note. */
export const DECISION_LINK_TARGETS = ["comment", "issue", "task", "pull_request"] as const;
export type DecisionLinkTarget = (typeof DECISION_LINK_TARGETS)[number];
/** What a decision with no status from a link reads: a missing link is no proof that it still applies. */
export const NO_LATER_LINK = "no later link recorded";
/** What the live links say of a decision, the one that matters most first; worked out when it is read and never stored. */
export const DECISION_STATUSES = ["replaced", "in conflict", "waiting", "due another look", "narrowed", NO_LATER_LINK] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];
/** A design document is current, or retired and kept (trustmybot/tmb#302). */
export const DOC_STATES = ["current", "retired"] as const;
export type DocState = (typeof DOC_STATES)[number];
/** What a project adds to its team (trustmybot/tmb#468): a created agent, a project skill, a tool server or a host plugin. */
export const EXTENSION_KINDS = ["agent", "skill", "tool_server", "host_plugin"] as const;
export type ExtensionKind = (typeof EXTENSION_KINDS)[number];
/** An extension is installed, broken when its wiring failed, or removed and kept, since its runs still name it (trustmybot/tmb#468). */
export const EXTENSION_STATES = ["installed", "broken", "removed"] as const;
export type ExtensionState = (typeof EXTENSION_STATES)[number];
/** An account's role in a repo on the remote, in GitHub's words. One off the list is kept as the remote gives it. */
export const ACCOUNT_ROLES = ["OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "FIRST_TIMER", "NONE"] as const;
/** A note and a decision are local; a comment is mirrored from the remote. */
export const COMMENT_KINDS = ["note", "decision", "comment"] as const;
/** A milestone on the remote is open or closed. */
export const MILESTONE_STATES = ["open", "closed"] as const;
/** Where a failed check ran: on a commit of a pull request, on the combined commit of a merge queue, or on a base branch after a merge. */
export const FAILED_CHECK_PLACES = ["pull_request", "merge_queue", "base_branch"] as const;
export type FailedCheckPlace = (typeof FAILED_CHECK_PLACES)[number];
/** How a failed check ended: the same check passed on another commit, or on the same one, or its pull request ended without a pass, or neither yet. */
export const FAILED_CHECK_ENDINGS = ["fixed", "rerun", "merged_red", "closed", "open"] as const;
export type FailedCheckEnding = (typeof FAILED_CHECK_ENDINGS)[number];
/** A pull request on the remote: open, merged, or closed without a merge. */
export const PULL_REQUEST_STATES = ["open", "merged", "closed"] as const;
export type PullRequestState = (typeof PULL_REQUEST_STATES)[number];
/** How a pull request's link to its feature branch or task was made: by tmb, as the pull request that delivers the work, or by the evidence of its head commit or its head branch's name. */
export const PULL_REQUEST_LINK_SOURCES = ["tmb", "commit", "branch_name"] as const;
export type PullRequestLinkSource = (typeof PULL_REQUEST_LINK_SOURCES)[number];
/** How a pull request's link to each of its tasks was made: by tmb, as the pull request that delivers the task, or because it holds a commit of the task. */
export const PULL_REQUEST_TASK_LINK_SOURCES = ["tmb", "commit"] as const satisfies readonly PullRequestLinkSource[];
export type PullRequestTaskLinkSource = (typeof PULL_REQUEST_TASK_LINK_SOURCES)[number];
/**
 * A gate decision is written with its answer: `deny`, or `allow` for a call the gate did not judge or whose start line's claim it turned down. One that a tmb before schema version 82
 * wrote may be any `allow`, or `pending` until it is answered once (trustmybot/tmb#445).
 */
export const GATE_DECISIONS = ["pending", "allow", "deny"] as const;
export const CHECK_PASSED = "passed";
export const VERDICT_PASS = "pass";
export const VERDICT_FAIL = "fail";
/** What a review mark is for, and what the remote is told (trustmybot/tmb#408). */
export const MARK_KINDS = ["pass", "fail", "waiver"] as const;
export const MARK_STATES = ["success", "failure"] as const;
/**
 * Why a run stopped, when tmb knows (trustmybot/tmb#256): it failed, hit its turn limit (`max_turns`, the
 * Agent SDK's word), was canceled from outside (its task abandoned), was escalated, got stuck, never started (its host's start failed), reached the most
 * it may spend (`max_budget`), or asked the planner a question and waits for its answer (`input_required`). Only a stopped
 * run has one; a finished run never does.
 */
export const STOP_CAUSES = ["failed", "max_turns", "canceled", "escalated", "stuck", "not_started", "max_budget", "input_required"] as const;
export type StopCause = (typeof STOP_CAUSES)[number];
/**
 * Why a task is rework (trustmybot/tmb#864), as task_start's caller names it: a failed check, a comment on
 * its pull request, or the Human's feedback.
 */
export const REWORK_CAUSES = ["failed_check", "review_comment", "human_feedback"] as const;
/**
 * Why a task moved to its new state (trustmybot/tmb#438). Each move names one, and the id of the
 * record it rests on, in the task event's data as `cause` and `cause_ref`; a move by hand adds `note`.
 * `pull_request_fix` is only on events written before REWORK_CAUSES told its three reasons apart.
 */
export const TASK_MOVE_CAUSES = [
  "started",
  "folded",
  "checks_passed",
  "review_failed",
  "rebase_conflict",
  "rebase_checks_failed",
  "pull_request_fix",
  ...REWORK_CAUSES,
  "passed_no_remote",
  "merged",
  "merged_unreviewed",
  "merged_locally",
  "base_holds_change",
  "environment_broken",
  "spec_contradictory",
  "reopened",
  "abandoned",
] as const;
export type TaskMoveCause = (typeof TASK_MOVE_CAUSES)[number];
/** The causes of a move by hand, or a worker's stop, which carry a note saying why. */
export const NOTED_MOVE_CAUSES: readonly TaskMoveCause[] = ["environment_broken", "spec_contradictory", "pull_request_fix", "reopened", "abandoned"];
/** How a run or a session was billed, as its host's own session file says, else as the Human answered for the host (trustmybot/tmb#838). One with none is unknown. */
export const BILLINGS = ["subscription", "api"] as const;
export type Billing = (typeof BILLINGS)[number];
/** A pending change whose field is still to be sent or answered: on its way in the call that asks for it, waiting for the remote, or in conflict and waiting for the Human. */
export const LIVE_PENDING_CHANGE_STATES = ["sending", "waiting", "conflict"] as const;
/** The states of the Human's change to a mirrored issue: the live ones, then how it was settled. */
export const PENDING_CHANGE_STATES = [...LIVE_PENDING_CHANGE_STATES, "applied", "applied_in_part", "refused", "superseded", "discarded"] as const;
export type PendingChangeState = (typeof PENDING_CHANGE_STATES)[number];
/** Where the name tmb shows and routes by came from. */
export const SESSION_NAME_SOURCES = ["host", "tmb", "user"] as const;
export type SessionNameSource = (typeof SESSION_NAME_SOURCES)[number];
/** What a message between sessions is. */
export const MESSAGE_KINDS = ["notice", "request", "answer"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];
/** The states of a message: a notice's two, then a request's, by A2A's names; an answer has none. The schema checks that a state fits its kind. */
export const MESSAGE_STATES = ["active", "lifted", "submitted", "working", "completed", "canceled", "failed", "rejected"] as const;
export type MessageState = (typeof MESSAGE_STATES)[number];
/** Why news was delivered to a session. */
export const DELIVERY_RULES = ["only_open", "named", "doing", "worked", "label", "all", "handed_over", "waits_for_other", "counted"] as const;
export type DeliveryRule = (typeof DELIVERY_RULES)[number];
/** The program that the wake of a request went through in an older tmb. */
export const MESSAGE_TRANSPORTS = ["botob"] as const;
/** How the send of such a wake stood when last kept. */
export const MESSAGE_ROUTE_OUTCOMES = ["sending", "accepted", "not_sent", "unknown"] as const;
export const BOTOB_EVENT_KEY = /^[A-Za-z0-9._:-]{1,128}$/;
export const BOTOB_ENQUEUE_STATES = ["queued", "duplicate", "target_changed", "not_enrolled", "unauthorized", "unknown", "not_sent"] as const;
export type BotobEnqueueState = (typeof BOTOB_ENQUEUE_STATES)[number];
export const BOTOB_WAITING_STATES = ["waiting_for_idle", "waiting_for_permission", "waiting_for_host"] as const;
export const BOTOB_DELIVERY_STATES = ["queued", ...BOTOB_WAITING_STATES, "dispatching", "host_accepted", "host_written", "unsupported_host", "expired", "revoked", "target_changed", "host_refused", "ambiguous"] as const;
export type BotobDeliveryState = (typeof BOTOB_DELIVERY_STATES)[number];
/** A local issue or comment still to be posted: waiting for the next sync, on its way, or refused by the remote until it is edited. */
export const LIVE_PENDING_POST_STATES = ["waiting", "sending", "refused"] as const;
/** The states of a post: the live ones, then how it was settled. */
export const PENDING_POST_STATES = [...LIVE_PENDING_POST_STATES, "sent", "dropped"] as const;
export type PendingPostState = (typeof PENDING_POST_STATES)[number];
/** An edit on the remote of a text of the user's that still stands there: who made it is being asked, it waits for the user's answer, or they kept their own text. */
export const LIVE_REMOTE_EDIT_STATES = ["checking", "open", "kept"] as const;
/** The states of such an edit: the live ones, then how it ended. A `ticked` one is taken too, and ticked a required outcome nobody confirmed. */
export const REMOTE_EDIT_STATES = [...LIVE_REMOTE_EDIT_STATES, "ticked", "taken", "gone"] as const;
export type RemoteEditState = (typeof REMOTE_EDIT_STATES)[number];
/** Whose figure an amount of money is (trustmybot/tmb#949). Worked out when it is read and never stored. */
export const AMOUNT_SOURCES = ["computed", "estimate", "vendor_reported"] as const;
export type AmountSource = (typeof AMOUNT_SOURCES)[number];
/** Where a run's tokens came from (trustmybot/tmb#256): the host's transcript, the host's own report, or nowhere. */
export const USAGE_SOURCES = ["transcript", "host_report", "not_measured"] as const;
export type UsageSource = (typeof USAGE_SOURCES)[number];
/** Where a run's effort came from: its start's request, its host's transcript, or tmb's own later fill of a run that had none. */
export const EFFORT_SOURCES = ["asked", "transcript", "backfilled"] as const;
export type EffortSource = (typeof EFFORT_SOURCES)[number];
/** Who gave the answer to a role's question. */
export const ANSWERED_BY = ["planner", "user"] as const;
export type AnsweredBy = (typeof ANSWERED_BY)[number];
/** What a project did to one of a role's permissions. */
export const ROLE_CHANGE_KINDS = ["grant", "revoke"] as const;
/** Whether a role the project created is in use or was deleted. */
export const ROLE_STATES = ["active", "deleted"] as const;

/** How a change is reviewed, as the planner picks it, in order of strictness: a later one wins over an earlier. */
export const REVIEW_STRATEGIES = ["standard", "deep"] as const;
export type ReviewStrategy = (typeof REVIEW_STRATEGIES)[number];

/** Whether `text` is a real calendar day written YYYY-MM-DD. */
export function isDay(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const ms = Date.parse(`${text}T00:00:00.000Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

export class ValueError extends Error {
  override name = "ValueError";
}

/** Refuses a value that is not on its list; `what` names the column for the message. */
export function assertOneOf(what: string, list: readonly string[], value: unknown): void {
  if (typeof value !== "string" || !list.includes(value)) throw new ValueError(`${what} must be one of ${list.join(", ")}, got ${JSON.stringify(value)}`);
}

/** The stored verdict of a panel review's report, and of an answer to the others' reports: one reviewer's findings, which never settle a branch as a pass or a fail does. */
export const PANEL_REPORT = "panel";

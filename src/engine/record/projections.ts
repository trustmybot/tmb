// Current state is a fold over the events. The live write path and the rebuild both call
// applyEvent, so a rebuilt projection matches the live one by construction.
import type { Database, SQLQueryBindings } from "bun:sqlite";
import type { Actor } from "./actor.ts";
import type { ProjectionTable } from "./schema.ts";
import { ACCOUNT_ROLES, ANSWERED_BY, BILLINGS, COMMENT_KINDS, DOC_STATES, EXTENSION_KINDS, EXTENSION_STATES, FAILED_CHECK_PLACES, GATE_DECISIONS, ISSUE_LINK_KINDS, ISSUE_PRIORITIES, ISSUE_STATES, ISSUE_STATUSES, MARK_KINDS, MARK_STATES, MESSAGE_KINDS, MESSAGE_STATES, MILESTONE_STATES, PENDING_CHANGE_STATES, PENDING_POST_STATES, PULL_REQUEST_LINK_SOURCES, PULL_REQUEST_STATES, REMOTE_EDIT_STATES, REVIEW_STRATEGIES, ROLE_CHANGE_KINDS, ROLE_STATES, SESSION_NAME_SOURCES, STOP_CAUSES, RENAMED_COLUMNS, RENAMED_RECORD_KINDS, RENAMED_VALUES, USAGE_SOURCES, EFFORT_SOURCES, ValueError, assertOneOf } from "./values.ts";

export const RECORD_KINDS = [
  "issue",
  "comment",
  "task",
  "run",
  "check_run",
  "review",
  "gate_decision",
  "feature",
  "waiver",
  "review_mark",
  "setting_change",
  "freeze",
  "feedback_report",
  "import",
  "role_change",
  "role",
  "repo",
  "remote",
  "milestone",
  "pull_request",
  "session",
  "conversation",
  "issue_link",
  "doc",
  "extension",
  "failed_check",
  "pull_request_review",
  "label",
  "release",
  "passed_check",
  "account",
  "pending_change",
  "message",
  "question",
  "pending_post",
  "remote_edit",
] as const;
export type RecordKind = (typeof RECORD_KINDS)[number];

/** `accounts_named` changes no row: it names the remote accounts of earlier events of its record, which are never rewritten (event-log.ts). */
export type EventType = "created" | "updated" | "accounts_named";

export type StoredEvent = {
  id: string;
  recordKind: RecordKind;
  recordId: string;
  type: EventType;
  data: Record<string, unknown>;
  actor: Actor;
  at: string;
};

type RecordShape = {
  table: ProjectionTable;
  /** Columns a created event fills from its data; read from this list, never from the data's keys. */
  columns: readonly string[];
  /** Columns an updated event may change; empty when the record has no update yet. */
  updatable: readonly string[];
  /**
   * Columns an older event may set that the table no longer has. The fold skips them, and the
   * schema step that dropped each wrote an event carrying its replacement.
   */
  retired?: readonly string[];
  /** Keys an updated event may set alone whose values are rows of another table. */
  ownTable?: readonly string[];
  /** Keys an updated event may set alone that no table holds: the fold changes no row for them, and a read takes them from the events. */
  eventOnly?: readonly string[];
  /** Fixed values a new row starts with. */
  initial?: Record<string, SQLQueryBindings>;
  /**
   * What a created event leaves empty in a column that later became NOT NULL: an older tmb's event
   * did, and the schema step that made the column NOT NULL wrote the event that sets its value.
   */
  emptyAs?: Record<string, SQLQueryBindings>;
  /** False for a table that names nobody who made a row: its created event does. */
  hasCreatedBy?: false;
  hasUpdatedAt: boolean;
  searchable: boolean;
  /** Columns that take a value from a fixed list, checked on each write (trustmybot/tmb#404). */
  lists?: Record<string, readonly string[]>;
  /**
   * Columns whose list binds tmb's own writes, NULL aside, while a mirror write by the syncer keeps
   * the remote's value as it is (trustmybot/tmb#402).
   */
  mirroredLists?: Record<string, readonly string[]>;
  /** Columns of `lists` a later event may empty again. */
  clearable?: readonly string[];
};

/** The columns every mirrored row keeps of its item on the remote (trustmybot/tmb#70); `remote` holds its `remotes.id` (trustmybot/tmb#467). */
const REMOTE_COLUMNS = ["remote", "remote_id", "remote_updated_at", "remote_gone_at"] as const;
/** Whose decision a post or an entry carries, by its attribution line or, on an entry with none, by who wrote it (attribution.ts). */
const ATTRIBUTION_COLUMNS = ["decided_by", "agent_family"] as const;
/** Whether the syncer found the project's account mentioned in a post's text (trustmybot/tmb#952), and which teams the account is in, by their slugs (trustmybot/tmb#1042); once set, each stays. */
const MENTION_COLUMNS = ["mentioned", "mentioned_teams"] as const;
/** What the syncer sets on an issue mirrored from the remote; a local issue leaves them empty, but for milestone_id, which the record sets from a milestone's title, and `status` with its `status_category` and `state` with its `state_reason`, which the record sets with them. */
const MIRRORED_ISSUE_COLUMNS = ["state", "state_reason", "status", "status_category", "milestone_id", "type", "labels", "assignees", "fields", "remote_url", "remote_created_at", "remote_author", "author_association", "remote_closed_at", "locked", "lock_reason", "reactions", "sub_issues", "pinned_comment", "pinned", "linked_branches", ...REMOTE_COLUMNS] as const;

/** What the syncer keeps of a pull request beside its state: each follows the remote. */
const PULL_REQUEST_FIELDS = ["title", "body", "base_branch", "head_branch", "author_association", "requested_reviewers", "requested_teams", "remote_closed_at", "remote_merged_at", "merge_commit", "auto_merge", "locked", "lock_reason", "commit_count", "additions", "deletions", "changed_files", "mergeable", "merge_state", "in_merge_queue", "merge_queue_position", "reactions", "reviews_cut", "review_threads_cut", "commits_cut"] as const;
/** What the syncer keeps of a comment beside its text; the ones from `path` to `subject_type`, and its thread's, are a review comment's. */
const COMMENT_FIELDS = ["url", "review_comment", "path", "line", "start_line", "side", "start_side", "reply_to", "remote_review_id", "commit_sha", "original_commit_sha", "diff_hunk", "subject_type", "reactions", "pinned", "minimized", "minimized_reason", "thread_resolved", "thread_resolved_by", "thread_outdated"] as const;
/** What the syncer keeps of a review of a pull request beside its id and its pull request. */
const REVIEW_FIELDS = ["state", "body", "remote_author", "author_association", "commit_sha", "submitted_at", "url", "remote_gone_at"] as const;
/** What the syncer keeps of a milestone beside its text and state; a local one has none. */
const MILESTONE_FIELDS = ["number", "url", "open_issues", "closed_issues", "remote_closed_at", "remote_created_at"] as const;

/** What the syncer keeps of a release; a tag with none has only its name and commit. */
const RELEASE_FIELDS = ["tag_name", "name", "commit_sha", "target_branch", "draft", "prerelease", "remote_created_at", "published_at", "url", "remote_author", ...REMOTE_COLUMNS] as const;

/** What an event may set of a pending change; `value`, `base` and `theirs` are JSON text, so a text, a list and none each read back as they were. */
const PENDING_CHANGE_FIELDS = ["value", "base", "base_updated_at", "asked_at", "state", "why", "theirs", "theirs_changed_at", "theirs_changed_by", "token", "sending_until"] as const;

/** What an event may set of a post; `sent` is JSON text. */
const PENDING_POST_FIELDS = ["state", "why", "sending_until", "sent"] as const;

/** What an event may set of an edit on the remote; `editors` is JSON text. */
const REMOTE_EDIT_FIELDS = ["theirs", ...ATTRIBUTION_COLUMNS, "editors", "sure", "token", "state", "why", "refused", "sending_until", "remote_updated_at"] as const;

/** What an event may set of a conversation; its host never changes. */
const CONVERSATION_COLUMNS = ["host", "host_conversation_id", "name", "name_source", "host_name", "areas"] as const;

/** The columns of `local_runs` beside its run, as the keys of a run event's `local_run` name them. */
const LOCAL_RUN_COLUMNS = ["build_id", "server", "server_version", "server_engine", "server_address", "context_window", "sampling", "gpu_share", "chip", "memory_bytes", "os", "read_tokens_per_second", "write_tokens_per_second", "load_ms", "server_answer"] as const;

/** What an event of a run or a session said of its tokens before version 81, which holds the requests they are sums of; the fold never reads it. */
const RETIRED_USAGE = ["cost", "amount", "usage_delta"] as const;

const RECORDS: Record<RecordKind, RecordShape> = {
  issue: {
    table: "issues",
    // Its priority and repo are set in the record (trustmybot/tmb#402), as are its type, labels and assignees.
    columns: ["title", "body", "priority", "repo_id", ...MIRRORED_ISSUE_COLUMNS, ...ATTRIBUTION_COLUMNS, ...MENTION_COLUMNS],
    updatable: ["title", "body", "state", "priority", "repo_id", ...MIRRORED_ISSUE_COLUMNS, ...ATTRIBUTION_COLUMNS, ...MENTION_COLUMNS],
    // Before version 37 a local issue kept its milestone's title in `milestone`; the upgrade's events set milestone_id.
    retired: ["milestone"],
    initial: { state: "open" },
    hasUpdatedAt: true,
    searchable: true,
    lists: { state: ISSUE_STATES },
    // status_category is on neither list: tmb's own record of a remote write keeps the category the remote gave.
    mirroredLists: { priority: ISSUE_PRIORITIES, status: ISSUE_STATUSES },
  },
  // A link from one issue to another (trustmybot/tmb#402): removing it sets removed_at, and adding it again clears it.
  // A blocked_by link's stage (IP-13) is checked by the store, as NULL means uncertain.
  issue_link: {
    table: "issue_links",
    columns: ["issue_id", "kind", "target_id", "stage"],
    updatable: ["removed_at", "stage"],
    hasUpdatedAt: false,
    searchable: false,
    lists: { kind: ISSUE_LINK_KINDS },
  },
  comment: {
    table: "comments",
    // It belongs to an issue or, in its place, to a pull request (trustmybot/tmb#411).
    columns: ["issue_id", "pull_request_id", "kind", "body", "remote_author", "author_association", "remote_created_at", "updated_at", ...COMMENT_FIELDS, ...REMOTE_COLUMNS, ...ATTRIBUTION_COLUMNS, ...MENTION_COLUMNS],
    // Only a comment mirrored from the remote changes; the store refuses it for a note or a decision.
    updatable: ["body", "author_association", "updated_at", "remote_created_at", ...COMMENT_FIELDS, ...REMOTE_COLUMNS, ...ATTRIBUTION_COLUMNS, ...MENTION_COLUMNS],
    hasUpdatedAt: false,
    searchable: true,
    lists: { kind: COMMENT_KINDS },
  },
  task: {
    table: "tasks",
    // The doc it implements is named when it is made (trustmybot/tmb#302).
    columns: ["issue_id", "title", "spec", "state", "branch", "commit_sha", "worktree", "base_commit", "feature_id", "kind", "main_snapshot", "repo_id", "replaces", "session_id", "doc_id"],
    // A reopen amends its title and spec (trustmybot/tmb#438), and a close keeps the checklist's marks in the spec.
    updatable: ["state", "title", "spec", "commit_sha", "review_mode", "push_result", "push_detail", "base_commit", "feature_id", "worktree", "abandon_reason", "repo_id"],
    // Before version 18 a task named its repo by path; an update that set only that changes nothing now.
    // Before version 21 it kept its pull request's address, now a pull_requests row (trustmybot/tmb#405).
    retired: ["repo", "pr_url"],
    eventOnly: ["spawn_alias"],
    hasUpdatedAt: true,
    // Its title and spec are searched (trustmybot/tmb#406).
    searchable: true,
  },
  run: {
    table: "runs",
    // The configured agent that ran it (trustmybot/tmb#411), and the model its start asked for; an older run's start event set `model` too (trustmybot/tmb#834).
    columns: ["task_id", "role", "started_at", "ended_at", "outcome", "feature_id", "session_id", "tmb_version", "resumed_from", "host", "effort", "effort_source", "model", "requested_model", "runner", "billing"],
    // A stop's cause and its usage are set when the run ends, or when a late stop brings its usage (trustmybot/tmb#256);
    // the model it ran on is read from the stop's transcript (trustmybot/tmb#834), and so is its effort, which replaces the one the start asked for.
    // The model asked for and the runner are set at the start; later only by the upgrade to version 48, on runs that held the model in
    // `model`, and by the claim of a run its reviewer host had opened at the session's start.
    // The billing at the start is what `startBilling` in src/engine/team/start-billing.ts gives; what the host then says of it replaces it, and the provider is set once the host names one (trustmybot/tmb#838).
    // The cost the host itself names is set once its process ends, by the tmb that started it (trustmybot/tmb#802).
    updatable: ["ended_at", "outcome", "feature_id", "stop_cause", "stop_detail", "usage_source", "tool_calls", "tools", "model", "requested_model", "runner", "effort", "effort_source", "host_report", "provider", "billing", "missing_requests"],
    // Before version 81 a start named the installed agent extension its runner was, which nothing read.
    retired: ["extension_id", ...RETIRED_USAGE],
    // What is known of a run a local server served, in `local_runs`.
    ownTable: ["local_run"],
    hasUpdatedAt: false,
    searchable: false,
    // A run its host resumes loses the cause its stop had.
    clearable: ["stop_cause"],
    // A run's role may name a role the project created, so RunRepository.appendRun checks it against the record (trustmybot/tmb#437).
    lists: { stop_cause: STOP_CAUSES, usage_source: USAGE_SOURCES, effort_source: EFFORT_SOURCES, billing: BILLINGS },
  },
  check_run: {
    table: "check_runs",
    columns: ["task_id", "commit_sha", "started_at", "ended_at", "result", "commands"],
    updatable: ["ended_at", "result", "commands"],
    hasUpdatedAt: false,
    searchable: false,
  },
  review: {
    table: "reviews",
    columns: ["task_id", "feature_id", "commit_sha", "verdict", "findings", "run_id", "carried_from"],
    // A review never changes: only the upgrade to version 24 linked each to its task and commit (trustmybot/tmb#406).
    updatable: ["task_id", "commit_sha"],
    retired: ["target_kind", "target"],
    emptyAs: { commit_sha: "" },
    hasUpdatedAt: false,
    searchable: false,
  },
  gate_decision: {
    table: "gate_decisions",
    columns: ["event", "decision", "reason", "session_id", "run_id"],
    // A refusal, a call allowed without judging it, or an allow that turned down the claim of a start line, written whole. Before schema version 82 each call was written `pending` and then answered once, allowed ones too
    // (trustmybot/tmb#445, trustmybot/tmb#406): a rebuild reads those, and one still `pending` can be answered.
    updatable: ["event", "decision", "reason", "run_id"],
    hasUpdatedAt: true,
    searchable: false,
    lists: { decision: GATE_DECISIONS },
  },
  feature: {
    table: "features",
    columns: ["name", "base_branch", "base_commit", "repo_id", "area"],
    // A reopen's updated event names the area of a branch that had none (decision 01M8ZM09EFGR7EFPDXQRCV1MXR).
    updatable: ["state", "abandon_reason", "base_merged_commit", "repo_id", "base_commit", "area", "panel", "opened_review"],
    // Before version 21 a feature kept its pull request's address, now a pull_requests row (trustmybot/tmb#405).
    retired: ["pr_url"],
    // One start, or one end, of a review's suite on the branch (features.ts).
    eventOnly: ["suite_run", "spawn_alias"],
    initial: { state: "open" },
    hasUpdatedAt: true,
    searchable: false,
    lists: { opened_review: REVIEW_STRATEGIES },
  },
  // What `audit` held, each kind in its own table (trustmybot/tmb#408).
  waiver: { table: "waivers", columns: ["task_id", "feature_id", "carried_from", "commit_sha", "reason"], updatable: [], hasUpdatedAt: false, searchable: false },
  review_mark: {
    table: "review_marks",
    columns: ["task_id", "feature_id", "commit_sha", "kind", "state", "sent_at"],
    updatable: ["sent_at"],
    hasUpdatedAt: false,
    searchable: false,
    lists: { kind: MARK_KINDS, state: MARK_STATES },
  },
  // Before version 19 a setting change and an import named their repo by name; the upgrade's update sets repo_id.
  setting_change: { table: "setting_changes", columns: ["key", "repo_id", "old_value", "new_value", "how"], updatable: ["repo_id"], retired: ["repo"], hasUpdatedAt: false, searchable: false },
  // A session_id no session row matched was cleared by the upgrade to version 23 (trustmybot/tmb#63).
  freeze: { table: "freezes", columns: ["reason", "session_id"], updatable: ["lifted_by", "lifted_at", "session_id"], hasUpdatedAt: false, searchable: false },
  feedback_report: { table: "feedback_reports", columns: ["route", "url", "issue_id"], updatable: [], hasUpdatedAt: false, searchable: false },
  import: { table: "imports", columns: ["source", "repo_id", "detail"], updatable: ["repo_id"], retired: ["repo"], hasUpdatedAt: false, searchable: false },
  role_change: { table: "role_changes", columns: ["role", "permission", "change"], updatable: [], hasUpdatedAt: false, searchable: false, lists: { change: ROLE_CHANGE_KINDS } },
  // A renamed repo folder keeps its row: its path follows the new name, found by its root commit (schema version 40).
  repo: { table: "repos", columns: ["path", "root_commit"], updatable: ["path", "root_commit"], hasUpdatedAt: false, searchable: false },
  // A remote first made for the project folder moves to the repo the syncer polls it for (trustmybot/tmb#467).
  remote: { table: "remotes", columns: ["repo_id", "url", "remote_id"], updatable: ["repo_id"], hasUpdatedAt: true, searchable: false },
  milestone: {
    table: "milestones",
    columns: ["title", "description", "due_on", "state", "repo_id", ...MILESTONE_FIELDS, ...REMOTE_COLUMNS],
    updatable: ["title", "description", "due_on", "state", ...MILESTONE_FIELDS, ...REMOTE_COLUMNS],
    hasUpdatedAt: true,
    searchable: false,
    lists: { state: MILESTONE_STATES },
  },
  pull_request: {
    table: "pull_requests",
    columns: ["url", "repo_id", "feature_id", "task_id", "link_source", "author", "head_remote", "state", "draft", "head_commit", "closes", "closes_read", "review_decision", "checks", "labels", "assignees", "milestone_id", "remote_created_at", ...PULL_REQUEST_FIELDS, ...REMOTE_COLUMNS, ...ATTRIBUTION_COLUMNS, ...MENTION_COLUMNS],
    updatable: ["url", "feature_id", "task_id", "link_source", "author", "state", "draft", "head_commit", "head_remote", "closes", "closes_read", "review_decision", "checks", "labels", "assignees", "milestone_id", "remote_created_at", ...PULL_REQUEST_FIELDS, ...REMOTE_COLUMNS, ...ATTRIBUTION_COLUMNS, ...MENTION_COLUMNS],
    hasUpdatedAt: true,
    searchable: false,
    lists: { state: PULL_REQUEST_STATES, link_source: PULL_REQUEST_LINK_SOURCES },
    ownTable: ["linked_tasks"],
  },
  // One failed attempt of a check (trustmybot/tmb#864). One on a pull request names no place and no repo in its event: the fold gives it both
  // (withPlace). It changes to the pull request, of two that hold its commit, that ties it to local work, to the passes of the same check that say how it ended, and to the names of what failed inside it.
  failed_check: {
    table: "failed_checks",
    columns: ["ran_on", "pull_request_id", "repo_id", "remote", "branch", "remote_id", "name", "head_commit", "conclusion", "ended_at", "url", "next_pass_commit", "next_pass_at", "last_pass_commit", "last_pass_at", "commit_place", "next_pass_place", "last_pass_place", "no_pass", "failures", "workflow"],
    updatable: ["pull_request_id", "repo_id", "next_pass_commit", "next_pass_at", "last_pass_commit", "last_pass_at", "next_pass_place", "last_pass_place", "no_pass", "failures"],
    hasUpdatedAt: false,
    searchable: false,
    lists: { ran_on: FAILED_CHECK_PLACES },
    ownTable: ["pull_requests"],
  },
  // One check that passed on a pull request linked to local work (trustmybot/tmb#1005). It never changes.
  passed_check: {
    table: "passed_checks",
    columns: ["pull_request_id", "remote_id", "name", "workflow", "head_commit", "conclusion", "suite_attempt", "started_at", "ended_at", "url"],
    updatable: [],
    hasUpdatedAt: false,
    searchable: false,
  },
  // One review of a pull request on the remote, which follows it; `review` is tmb's own reviewer's verdict.
  pull_request_review: {
    table: "pull_request_reviews",
    columns: ["pull_request_id", "remote_id", ...REVIEW_FIELDS],
    updatable: REVIEW_FIELDS,
    hasUpdatedAt: true,
    // Its body is searched; the search finds its pull request's issue when it reads.
    searchable: true,
  },
  // One label of a repo, by the name items hold it by; it follows the remote.
  label: {
    table: "labels",
    columns: ["repo_id", "name", "color", "description", ...REMOTE_COLUMNS],
    updatable: ["color", "description", ...REMOTE_COLUMNS],
    hasUpdatedAt: true,
    searchable: false,
  },
  // One release of a repo on the remote, or one tag no release is made for, which follows it.
  release: { table: "releases", columns: ["repo_id", ...RELEASE_FIELDS], updatable: RELEASE_FIELDS, hasUpdatedAt: true, searchable: false },
  // One account on the remote, by its login in a repo.
  account: {
    table: "accounts",
    columns: ["repo_id", "login", "login_key", "role", "own", "first_seen_at", "last_seen_at"],
    updatable: ["login", "role", "own", "first_seen_at", "last_seen_at"],
    hasUpdatedAt: true,
    searchable: false,
    mirroredLists: { role: ACCOUNT_ROLES },
  },
  // One field of a mirrored issue the Human changed and the remote did not take yet. A newer edit of the field replaces its value and
  // base while it is live; once settled it stays as it was.
  pending_change: {
    table: "pending_changes",
    columns: ["issue_id", "field", ...PENDING_CHANGE_FIELDS],
    updatable: PENDING_CHANGE_FIELDS,
    hasUpdatedAt: true,
    searchable: false,
    lists: { state: PENDING_CHANGE_STATES },
  },
  // A question a role asked in the middle of its run (trustmybot/tmb#1167); it changes once, to its answer.
  question: {
    table: "questions",
    columns: ["run_id", "question", "options", "recommended", "asked_at"],
    updatable: ["answer", "answered_by", "answered_at"],
    hasUpdatedAt: true,
    searchable: false,
    lists: { answered_by: ANSWERED_BY },
  },
  // One local issue or comment to be posted on the remote; a settled row stays as it was.
  pending_post: {
    table: "pending_posts",
    columns: ["issue_id", "comment_id", "asked_at", ...PENDING_POST_FIELDS],
    updatable: PENDING_POST_FIELDS,
    hasUpdatedAt: true,
    searchable: false,
    lists: { state: PENDING_POST_STATES },
  },
  // One edit on the remote of a text of the user's; one that ended stays as it was.
  remote_edit: {
    table: "remote_edits",
    columns: ["issue_id", "comment_id", "field", ...REMOTE_EDIT_FIELDS],
    updatable: REMOTE_EDIT_FIELDS,
    hasUpdatedAt: true,
    searchable: false,
    lists: { state: REMOTE_EDIT_STATES },
  },
  // One host session (trustmybot/tmb#63): it ends when the host says so, and a resume clears its end; its role changes once, when it claims a
  // run, and it leaves its conversation then.
  session: {
    table: "sessions",
    columns: ["host", "host_session_id", "role", "parent_id", "started_at", "ended_at", "tmb_version", "launch_folder", "billing", "conversation_id"],
    updatable: ["ended_at", "role", "provider", "billing", "conversation_id", "apart"],
    // Before version 79 a session held them itself; the upgrade's events make its conversation.
    retired: ["areas", "name", "name_source", "host_name", "continues_id", ...RETIRED_USAGE],
    hasCreatedBy: false,
    hasUpdatedAt: false,
    searchable: false,
    lists: { billing: BILLINGS },
  },
  // One conversation with a planner, above the sessions its host keeps of it.
  conversation: {
    table: "conversations",
    columns: CONVERSATION_COLUMNS,
    updatable: CONVERSATION_COLUMNS.filter((column) => column !== "host"),
    hasUpdatedAt: true,
    searchable: false,
    lists: { name_source: SESSION_NAME_SOURCES },
    // An address that moves to another conversation leaves this one with none.
    clearable: ["name_source"],
  },
  // One message between planner sessions (trustmybot/tmb#1146): what it says and who wrote it never change.
  message: {
    table: "messages",
    columns: ["thread_id", "kind", "from_session", "to_session", "body", "about_event", "issue_id", "state", "held_by"],
    updatable: ["state", "held_by", "to_session"],
    hasUpdatedAt: true,
    searchable: false,
    lists: { kind: MESSAGE_KINDS, state: MESSAGE_STATES },
  },
  // One design document of a repo (trustmybot/tmb#302): retiring it sets its state and keeps its row.
  doc: {
    table: "docs",
    columns: ["repo_id", "location", "body", "title", "purpose"],
    updatable: ["location", "body", "title", "purpose", "state"],
    initial: { state: "current" },
    hasUpdatedAt: true,
    // Its title, purpose and body are searched.
    searchable: true,
    lists: { state: DOC_STATES },
  },
  // One thing a project adds to its team (trustmybot/tmb#468): an uninstall sets its state to removed and keeps its row.
  extension: {
    table: "extensions",
    columns: ["kind", "name", "source", "state", "attachments"],
    updatable: ["state", "attachments"],
    hasUpdatedAt: true,
    searchable: false,
    lists: { kind: EXTENSION_KINDS, state: EXTENSION_STATES },
  },
  role: {
    table: "roles",
    columns: ["name", "purpose", "prompt"],
    updatable: ["state"],
    initial: { state: "active" },
    hasUpdatedAt: true,
    searchable: false,
    lists: { state: ROLE_STATES },
  },
};

/**
 * An event's record kind as it reads today: one written before schema version 32 names a
 * discussion or a guard decision, and reads as a comment or a gate decision. The stored event stays.
 */
export function currentRecordKind(recordKind: string): string {
  return RENAMED_RECORD_KINDS[recordKind] ?? recordKind;
}

/** The record kinds stored events may name for `kinds`: each, and the older name it had, if any. */
export function storedRecordKinds(kinds: readonly string[]): string[] {
  const older = Object.entries(RENAMED_RECORD_KINDS).filter(([, now]) => kinds.includes(now)).map(([old]) => old);
  return [...kinds, ...older];
}

/**
 * An event's data as it reads today: an event written before a schema step that renamed a value or a
 * column (a task's or a feature branch's state and `drop_reason` before version 31, a gate decision's
 * `asked` and a role change's `action` before version 33, a run's stop cause before version 34, a role
 * change's `task.drop` or `feature.drop` before version 35) reads with the new names. Columns are renamed
 * first, so a value maps under its column's current name: a pre-v33 `action: "task.drop"` reads as
 * `permission: "task.abandon"`. The stored event stays as it was written.
 */
export function currentEventData(recordKind: string, data: Record<string, unknown>): Record<string, unknown> {
  const values = RENAMED_VALUES[recordKind] ?? {};
  const columns = RENAMED_COLUMNS[recordKind] ?? {};
  const oldColumns = Object.keys(columns).filter((column) => column in data);
  const renamed = { ...data };
  for (const column of oldColumns) {
    renamed[columns[column]!] = renamed[column];
    delete renamed[column];
  }
  const renamedValues = Object.entries(values).filter(([column, map]) => typeof renamed[column] === "string" && Object.hasOwn(map, renamed[column] as string));
  if (renamedValues.length === 0 && oldColumns.length === 0) return data;
  for (const [column, map] of renamedValues) renamed[column] = map[renamed[column] as string];
  return renamed;
}

/** The record kind `audit` had before version 13: its old events stay, and the fold skips them (trustmybot/tmb#408). */
export const RETIRED_RECORD_KINDS: readonly string[] = ["audit"];

/** The names the record's schema defines: every record kind, its table and the columns its events fill or change. */
export function recordSchemaNames(): Set<string> {
  return new Set([...RECORD_KINDS.flatMap((kind) => [kind, RECORDS[kind].table, ...RECORDS[kind].columns, ...RECORDS[kind].updatable]), "pull_request_commits", "position", "pull_request_tasks", "failed_check_pull_requests", "failed_check_id", "local_run", "local_runs", ...LOCAL_RUN_COLUMNS]);
}

export function tableOf(kind: RecordKind): ProjectionTable {
  return RECORDS[kind].table;
}

/**
 * Refuses a new event whose record kind, or a value it sets, is not on its list. Checked when an
 * event is written, never when one is replayed: a value an older tmb wrote stays in the record.
 * A mirrored list binds every writer but the syncer, whose value is the remote's own.
 */
export function assertValues(recordKind: string, data: Record<string, unknown>, actor: Actor): void {
  assertOneOf("record kind", RECORD_KINDS, recordKind);
  const shape = RECORDS[recordKind as RecordKind];
  for (const [column, list] of Object.entries(shape.lists ?? {})) {
    const cleared = data[column] === null && shape.clearable?.includes(column) === true;
    if (column in data && !cleared) assertOneOf(`a ${recordKind}'s ${column}`, list, data[column]);
  }
  const mirrored = actor.kind === "tmb" && actor.source === "syncer";
  for (const [column, list] of Object.entries(shape.mirroredLists ?? {})) {
    if (column in data && data[column] !== null && !mirrored) assertOneOf(`a ${recordKind}'s ${column}`, list, data[column]);
  }
}

export { ValueError };

/** A JSON object or array in event data is stored in its column as JSON text. */
function toColumnValue(value: unknown): SQLQueryBindings {
  if (value === undefined || value === null) return null;
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  throw new Error(`cannot store a ${typeof value} in a column`);
}

// Table and column names in these statements come from RECORDS, never from event data;
// the values are bound.
function insertRow(db: Database, table: ProjectionTable, row: Record<string, SQLQueryBindings>): void {
  const columns = Object.keys(row);
  db.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(
    ...columns.map((column) => row[column]!),
  );
}

function applyCreated(db: Database, shape: RecordShape, event: StoredEvent): void {
  const row: Record<string, SQLQueryBindings> = {
    id: event.recordId,
    ...shape.initial,
    created_at: event.at,
  };
  if (shape.hasCreatedBy !== false) row.created_by = JSON.stringify(event.actor);
  if (shape.hasUpdatedAt) row.updated_at = event.at;
  for (const column of shape.columns) {
    if (column in event.data) row[column] = toColumnValue(event.data[column]);
  }
  for (const [column, empty] of Object.entries(shape.emptyAs ?? {})) row[column] ??= empty;
  insertRow(db, shape.table, row);
}

function applyUpdated(db: Database, shape: RecordShape, event: StoredEvent): void {
  const changed = shape.updatable.filter((column) => column in event.data);
  if (changed.length === 0 && [...(shape.retired ?? []), ...(shape.ownTable ?? []), ...(shape.eventOnly ?? [])].some((column) => column in event.data)) return;
  if (changed.length === 0) throw new Error(`a ${event.recordKind} update must change one of: ${shape.updatable.join(", ")}`);
  const assignments = changed.map((column) => `${column} = ?`);
  const values = changed.map((column) => toColumnValue(event.data[column]));
  // A remote time that moved alone is the syncer's bookkeeping, not a change to the row: updated_at stays, so a
  // dashboard save holding the old updated_at is not refused as stale and lists keep their order.
  const remoteTimeOnly = changed.length === 1 && changed[0] === "remote_updated_at";
  if (shape.hasUpdatedAt && !remoteTimeOnly) {
    assignments.push("updated_at = ?");
    values.push(event.at);
  }
  const result = db.query(`UPDATE ${shape.table} SET ${assignments.join(", ")} WHERE id = ?`).run(...values, event.recordId);
  if (result.changes !== 1) throw new Error(`no ${event.recordKind} ${event.recordId}`);
}

/** Puts the commit ids a pull request's event carries in `commits` in the place of the rows held; an event without them changes none. */
function replaceCommits(db: Database, event: StoredEvent): void {
  const { commits } = event.data;
  if (!Array.isArray(commits)) return;
  db.query("DELETE FROM pull_request_commits WHERE pull_request_id = ?").run(event.recordId);
  const insert = db.query("INSERT INTO pull_request_commits (pull_request_id, position, commit_sha) VALUES (?, ?, ?)");
  commits.forEach((commit, index) => insert.run(event.recordId, index + 1, commit as string));
}

/** Puts the task links a pull request's event carries in `linked_tasks` in the place of the rows held; an event without them changes none. */
function replaceLinkedTasks(db: Database, event: StoredEvent): void {
  const links = event.data.linked_tasks;
  if (!Array.isArray(links)) return;
  db.query("DELETE FROM pull_request_tasks WHERE pull_request_id = ?").run(event.recordId);
  const insert = db.query("INSERT INTO pull_request_tasks (pull_request_id, task_id, link_source) VALUES (?, ?, ?)");
  for (const { task_id, link_source } of links as { task_id: string; link_source: string }[]) insert.run(event.recordId, task_id, link_source);
}

/** Puts the pull requests a failed check's event carries in `pull_requests` in the place of the rows held; an event without them changes none. */
function replaceTiedPullRequests(db: Database, event: StoredEvent): void {
  const { pull_requests: tied } = event.data;
  if (!Array.isArray(tied)) return;
  db.query("DELETE FROM failed_check_pull_requests WHERE failed_check_id = ?").run(event.recordId);
  const insert = db.query("INSERT INTO failed_check_pull_requests (failed_check_id, pull_request_id) VALUES (?, ?)");
  for (const pullRequestId of tied as string[]) insert.run(event.recordId, pullRequestId);
}

/** Writes the values a run's event knows in `local_run` over those held, and leaves the others; an event without it changes none. */
function mergeLocalRun(db: Database, event: StoredEvent): void {
  const details = event.data.local_run as Record<string, unknown> | undefined;
  if (details === undefined) return;
  const kept = LOCAL_RUN_COLUMNS.map((column) => `${column} = coalesce(excluded.${column}, ${column})`);
  db.query(`INSERT INTO local_runs (run_id, ${LOCAL_RUN_COLUMNS.join(", ")}) VALUES (?, ${LOCAL_RUN_COLUMNS.map(() => "?").join(", ")}) ON CONFLICT (run_id) DO UPDATE SET ${kept.join(", ")}`).run(
    event.recordId,
    ...LOCAL_RUN_COLUMNS.map((column) => toColumnValue(details[column])),
  );
}

/** A failed check's event that names its pull request, with the place and the repo that follow from it: one written before version 75 holds neither, and none since repeats them. */
function withPlace(db: Database, event: StoredEvent): StoredEvent {
  const { pull_request_id: pullRequestId } = event.data;
  if (typeof pullRequestId !== "string") return event;
  const pullRequest = db.query("SELECT repo_id FROM pull_requests WHERE id = ?").get(pullRequestId) as { repo_id: string } | null;
  return { ...event, data: { ...event.data, ran_on: "pull_request", repo_id: pullRequest?.repo_id } };
}

/** A run's event with the only part of its host's report the record keeps, the cost: one written before version 81 holds the whole report. */
function withVendorCostAlone(event: StoredEvent): StoredEvent {
  const report = event.data.host_report as { vendorReportedCost?: unknown } | null | undefined;
  if (report === undefined || report === null) return event;
  const { vendorReportedCost = null } = report;
  return { ...event, data: { ...event.data, host_report: vendorReportedCost === null ? null : { vendorReportedCost } } };
}

/** Keeps the full-text index in step with the issue, comment, task, doc or pull request review the event changed. */
function syncSearch(db: Database, event: StoredEvent): void {
  if (event.recordKind === "pull_request_review") {
    // A review names its pull request, not an issue: which issue that pull request is on can change after the review is written, so the search reads it.
    if (event.type !== "created" && !("body" in event.data) && !("remote_gone_at" in event.data)) return;
    const review = db.query("SELECT body, remote_gone_at FROM pull_request_reviews WHERE id = ?").get(event.recordId) as { body: string | null; remote_gone_at: string | null };
    // One gone from the remote has no row until it returns.
    if (review.remote_gone_at !== null) {
      if (event.type !== "created") db.query("DELETE FROM search WHERE record_kind = 'pull_request_review' AND record_id = ?").run(event.recordId);
      return;
    }
    const indexed = event.type !== "created" && db.query("SELECT 1 FROM search WHERE record_kind = 'pull_request_review' AND record_id = ?").get(event.recordId) !== null;
    if (indexed) {
      db.query("UPDATE search SET body = ? WHERE record_kind = 'pull_request_review' AND record_id = ?").run(review.body ?? "", event.recordId);
    } else {
      db.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('pull_request_review', ?, NULL, '', ?)").run(event.recordId, review.body ?? "");
    }
    return;
  }
  if (event.recordKind === "doc") {
    // A doc names no issue; its purpose and body are searched as one text.
    const doc = db.query("SELECT title, purpose, body FROM docs WHERE id = ?").get(event.recordId) as { title: string; purpose: string; body: string | null };
    const body = doc.body === null ? doc.purpose : `${doc.purpose}\n\n${doc.body}`;
    if (event.type === "created") {
      db.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('doc', ?, NULL, ?, ?)").run(event.recordId, doc.title, body);
    } else {
      db.query("UPDATE search SET title = ?, body = ? WHERE record_kind = 'doc' AND record_id = ?").run(doc.title, body, event.recordId);
    }
    return;
  }
  if (event.recordKind === "task") {
    // A task's title and spec are set when it is made. A reopen amends them, and a close keeps the checklist's marks in the spec.
    if (event.type !== "created" && !("title" in event.data) && !("spec" in event.data)) return;
    const task = db.query("SELECT issue_id, title, spec FROM tasks WHERE id = ?").get(event.recordId) as { issue_id: string; title: string; spec: string };
    if (event.type === "created") {
      db.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('task', ?, ?, ?, ?)").run(event.recordId, task.issue_id, task.title, task.spec);
    } else {
      db.query("UPDATE search SET title = ?, body = ? WHERE record_kind = 'task' AND record_id = ?").run(task.title, task.spec, event.recordId);
    }
    return;
  }
  if (event.recordKind === "issue") {
    const issue = db.query("SELECT title, body FROM issues WHERE id = ?").get(event.recordId) as { title: string; body: string };
    if (event.type === "created") {
      db.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('issue', ?, ?, ?, ?)").run(
        event.recordId,
        event.recordId,
        issue.title,
        issue.body,
      );
    } else {
      db.query("UPDATE search SET title = ?, body = ? WHERE record_kind = 'issue' AND record_id = ?").run(
        issue.title,
        issue.body,
        event.recordId,
      );
    }
    return;
  }
  // A pull request's comment names no issue (trustmybot/tmb#411).
  const comment = db.query("SELECT issue_id, body FROM comments WHERE id = ?").get(event.recordId) as {
    issue_id: string | null;
    body: string;
  };
  if (event.type === "updated") {
    db.query("UPDATE search SET body = ? WHERE record_kind = 'comment' AND record_id = ?").run(comment.body, event.recordId);
    return;
  }
  db.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('comment', ?, ?, '', ?)").run(
    event.recordId,
    comment.issue_id,
    comment.body,
  );
}

export function applyEvent(db: Database, event: StoredEvent): void {
  if (RETIRED_RECORD_KINDS.includes(event.recordKind)) return;
  const shape = RECORDS[event.recordKind];
  if (!shape) throw new Error(`unknown record kind ${JSON.stringify(event.recordKind)}`);
  if (event.type === "accounts_named") return;
  const folded = event.recordKind === "failed_check" ? withPlace(db, event) : event.recordKind === "run" ? withVendorCostAlone(event) : event;
  if (event.type === "created") applyCreated(db, shape, folded);
  else if (event.type === "updated" && shape.updatable.length > 0) applyUpdated(db, shape, folded);
  else throw new Error(`a ${event.recordKind} has no ${JSON.stringify(event.type)} event`);
  if (event.recordKind === "pull_request") {
    replaceCommits(db, event);
    replaceLinkedTasks(db, event);
  }
  if (event.recordKind === "run") mergeLocalRun(db, event);
  if (event.recordKind === "failed_check") replaceTiedPullRequests(db, event);
  if (shape.searchable) syncSearch(db, event);
}

// The task operations' input schemas and the results they return: task_start, task_brief,
// task_list, task_close and task_abandon.
import { DONE, ABANDONED, FAILED, FAILURE_CAUSES, IN_REVIEW, IN_PROGRESS, APPROVED, REVIEW_STRATEGIES } from "./common.ts";
import { REWORK_CAUSES } from "../../record/index.ts";
import { type InputSchema, ISSUE_REF, NOT_BLANK, RECORD_ID } from "../input.ts";
import { scopeEvidenceSchema } from "./graph-evidence.ts";
import type { SharedFile, TaskBrief } from "./task-brief.ts";
import { SPAWN_ALIAS_FIELD } from "./spawn-name.ts";
import type { CriterionMark } from "./task-checklist.ts";

/** Who writes a task: a worker writes code, the planner writes docs. The planner names it at start. */
export const TASK_KINDS = ["code", "docs"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export type TaskSummary = {
  id: string;
  issueId: string;
  state: string;
  title: string;
  feature: string | null;
  /** The repo the task was cut in; null in a single-repo project. */
  repo: string | null;
  kind: string | null;
  branch: string | null;
  worktree: string | null;
  /** The commit the task closed at; null while it is open. */
  commitSha: string | null;
  files: string[];
  /** The pull request an old task with a branch of its own opened; null for any other. */
  prUrl: string | null;
  /** Why the task was abandoned; null unless it is. */
  abandonReason: string | null;
  /** The abandoned task this one replaces; null when it replaces none. */
  replaces: string | null;
};

// --- task_start ---------------------------------------------------------------------------

/** Why a task is rework, as task_start names it. */
export type ReworkCause = (typeof REWORK_CAUSES)[number];

const TEXT_ITEM = { type: "string", pattern: NOT_BLANK } as const;

export const taskStartSchema: InputSchema = {
  type: "object",
  properties: {
    issue_id: { type: "string", description: "Open issue id, or owner/repo#N.", pattern: ISSUE_REF },
    kind: {
      type: "string",
      description: "code: a worker writes it; docs: no behaviour, you write it.",
      enum: TASK_KINDS,
    },
    feature: {
      type: "string",
      description: "Omit if one is open.",
      pattern: NOT_BLANK,
    },
    repo: {
      type: "string",
      description: "In a workspace; the feature branch's.",
      pattern: NOT_BLANK,
    },
    title: { type: "string", description: "A verb and one change, 3 to 7 words; left out, intent's first line.", pattern: NOT_BLANK },
    intent: { type: "string", description: "What and why, in full.", pattern: NOT_BLANK },
    files: {
      type: "array",
      description: "Paths it may touch.",
      items: TEXT_ITEM,
      minItems: 1,
    },
    criteria: { type: "array", description: "The worker's checklist: one item each, naming the issue's item it serves.", items: TEXT_ITEM, minItems: 1 },
    checks: {
      type: "array",
      description: "Added to the project's checks.",
      items: TEXT_ITEM,
    },
    review: { type: "string", description: "The review you picked.", enum: REVIEW_STRATEGIES },
    review_reason: { type: "string", description: "Why that review.", pattern: NOT_BLANK },
    replaces: {
      type: "string",
      description: "An abandoned task it redoes.",
      pattern: RECORD_ID,
    },
    reopen: {
      type: "string",
      description: "A task in review, failed or in progress to reopen; title and spec fields replace its own. Needs note; no issue_id, kind, feature, repo, replaces, doc.",
      pattern: RECORD_ID,
    },
    note: { type: "string", description: "Why.", pattern: NOT_BLANK },
    cause: { type: "string", description: "Only for rework: what asked for it.", enum: REWORK_CAUSES },
    cause_ref: { type: "string", description: "With cause: the id of the failed check, the pull request comment, or, for human_feedback, the pull request or issue comment.", pattern: RECORD_ID },
    doc: { type: "string", description: "The current design doc it implements.", pattern: RECORD_ID },
    scope_evidence: { ...scopeEvidenceSchema, description: "Optional revision-linked scope observations. Keep anchors and gaps to one line each (160 characters).", additionalProperties: {} },
  },
  // issue_id, kind, intent, files and criteria are required unless the start reopens a task: TaskService checks them.
  required: [],
  additionalProperties: false,
};

/** The fields a new task needs; a reopen keeps the task's own. */
export const NEW_TASK_FIELDS = ["issue_id", "kind", "intent", "files", "criteria"] as const;
/** The fields a reopen refuses: the task keeps its own issue, kind, feature branch, repo, replaced task and design doc. */
export const NOT_ON_REOPEN = ["issue_id", "kind", "feature", "repo", "replaces", "doc"] as const;

/** sharedFiles names the open tasks that already hold one of this task's files, as information. */
/**
 * `notLinked` names the shared folders the repo's main folder lacks, so the task's worktree has no
 * link to them: the main folder's dependencies are not installed (trustmybot/tmb#286).
 */
/**
 * `notLinkedStale` is one line naming the shared folders left unlinked because a lockfile differs
 * from the main folder's, and that the worker must install in the worktree.
 */
/**
 * `areaWarnings` names each code graph area of the task's files that another feature branch holds
 * open, as information: the task still starts (decision 01M8ZM09EFGR7EFPDXQRCV1MXR).
 */
export type TaskStartResult = { id: string; branch: string; worktree: string; brief: TaskBrief; sharedFiles: SharedFile[]; notLinked?: string[]; notLinkedStale?: string; areaWarnings?: AreaWarning[] };

/** An area of the task's files that the feature branch `feature`, not the task's own, holds; `message` says what to do. */
export type AreaWarning = { area: string; feature: string; message: string };


// --- task_brief ---------------------------------------------------------------------------

export type TaskBriefRequest = { id: string; compact?: boolean; status?: boolean; spawn_alias?: string };

export const taskBriefSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The task's id.", pattern: RECORD_ID },
    spawn_alias: SPAWN_ALIAS_FIELD,
    compact: { type: "boolean", description: "Return the Worker brief without launch instructions or duplicate checks. Defaults to false." },
    status: { type: "boolean", description: "Return the Planner's read-only task, run and close status. Use in place of task_brief plus run_list. Incompatible with compact: true or spawn_alias." },
  },
  required: ["id"],
  additionalProperties: false,
};

// --- task_list ----------------------------------------------------------------------------

export const TASK_LIST_STATES = [IN_PROGRESS, IN_REVIEW, APPROVED, FAILED, DONE, ABANDONED, "all"] as const;
export type TaskListState = (typeof TASK_LIST_STATES)[number];

export const taskListSchema: InputSchema = {
  type: "object",
  properties: {
    state: { type: "string", description: "Default in_progress; in_review and approved: old tasks only.", enum: TASK_LIST_STATES },
    repo: { type: "string", description: "Only tasks cut in this repo, by its workspace name; left out, every repo's.", pattern: NOT_BLANK },
  },
  required: [],
  additionalProperties: false,
};

// --- task_close ---------------------------------------------------------------------------

export const taskCloseSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The task's id.", pattern: RECORD_ID },
    reason: { type: "string", description: "The planner's, for a worker's task." },
    compact: { type: "boolean", description: "Return a smaller successful close receipt with checks, proofs and findings. Defaults to false." },
    checklist: {
      type: "array",
      description: "One entry per criterion: item, its number in the brief from 1; done, true only when the criterion is met; note, one line: the proof, or why it could not be finished. Not with failed.",
      items: {
        type: "object",
        properties: { item: { type: "integer", minimum: 1 }, done: { type: "boolean" }, note: { type: "string", pattern: NOT_BLANK } },
        required: ["item", "done", "note"],
        additionalProperties: false,
      },
    },
    failed: { type: "string", description: "Mark it failed instead; no check runs, the worktree stays. Needs detail.", enum: FAILURE_CAUSES },
    detail: { type: "string", description: "What failed.", pattern: NOT_BLANK },
  },
  required: ["id"],
  additionalProperties: false,
};

/** task_close's input; failed and detail mark the task failed instead of closing it. */
export type TaskCloseRequest = { id: string; reason?: string; checklist?: CriterionMark[]; failed?: (typeof FAILURE_CAUSES)[number]; detail?: string };

// --- task_abandon ----------------------------------------------------------------------------

export const taskDropSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The task's id.", pattern: RECORD_ID },
    reason: { type: "string", description: "Why.", pattern: NOT_BLANK },
  },
  required: ["id", "reason"],
  additionalProperties: false,
};

/** task_close with failed: the task as it is now, failed, with the cause and the detail its move carries. */
export type TaskFailResult = { brief: TaskBrief; failed: string; detail: string };

export type TaskDropResult = {
  brief: TaskBrief;
  /** What could not be cleaned up; the task stays abandoned. */
  cleanupProblems: string[];
  /** What the cleanup dropped with the task's worktree: files git ignores, one line. */
  cleanedUp: string[];
  /** The branch kept because it holds the task's commits, with how to delete it; null when none was kept. */
  keptBranch: string | null;
  /** Why tmb left the task's branch and worktree as they were: a migrated task's, or one in a repo tmb does no work in; null when it cleaned up. */
  leftAlone: string | null;
};


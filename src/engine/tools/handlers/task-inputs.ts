// The task operations' input schemas and the results they return: task_start, task_brief,
// task_list, task_close and task_drop.
import { CLOSED, DROPPED, IN_REVIEW, OPEN, READY } from "./common.ts";
import { type InputSchema, NOT_BLANK, RECORD_ID } from "../input.ts";
import type { SharedFile, TaskBrief } from "./task-brief.ts";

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
  /** The commit the task closed at, or a truest task waits for review at; null while it is open. */
  commitSha: string | null;
  files: string[];
  /** The pull request a truest task opened; null until then. */
  prUrl: string | null;
  /** Why the task was dropped; null unless it is. */
  dropReason: string | null;
  /** The dropped task this one replaces; null when it replaces none. */
  replaces: string | null;
};

// --- task_start ---------------------------------------------------------------------------

const TEXT_ITEM = { type: "string", pattern: NOT_BLANK } as const;

export const taskStartSchema: InputSchema = {
  type: "object",
  properties: {
    issue_id: { type: "string", description: "The id of the open issue the task serves.", pattern: RECORD_ID },
    kind: {
      type: "string",
      description: "code when the change touches code, which a worker writes; docs when it changes only docs or prompts and no behaviour, which the planner writes itself.",
      enum: TASK_KINDS,
    },
    feature: {
      type: "string",
      description: "The open feature branch to cut the task from and fold it into. Omit it when exactly one is open, and always in truest mode, which has no feature branches.",
      pattern: NOT_BLANK,
    },
    repo: {
      type: "string",
      description:
        "In a workspace of several repos, the repo the task works in, by its name in the workspace (settings_get lists them). In agile mode the task works in its feature branch's repo, so it may be omitted. Omit it in a project of one repo.",
      pattern: NOT_BLANK,
    },
    intent: { type: "string", description: "What the task is to change and why, in full.", pattern: NOT_BLANK },
    files: {
      type: "array",
      description: "The files and folders the task may touch, relative to the project root; no open task may hold any of them.",
      items: TEXT_ITEM,
      minItems: 1,
    },
    criteria: { type: "array", description: "The success criteria the work is judged against, one per item.", items: TEXT_ITEM, minItems: 1 },
    checks: {
      type: "array",
      description: "Shell commands this task adds to the project's checks; all must pass before it closes.",
      items: TEXT_ITEM,
    },
    replaces: {
      type: "string",
      description: "The id of the dropped task this one replaces, when it takes up that task's work another way. Drop the old task with task_drop first.",
      pattern: RECORD_ID,
    },
  },
  required: ["issue_id", "kind", "intent", "files", "criteria"],
  additionalProperties: false,
};

/** sharedFiles names the open tasks that already hold one of this task's files, as information. */
/**
 * `notLinked` names the shared folders the repo's main folder lacks, so the task's worktree has no
 * link to them: the main folder's dependencies are not installed (trustmybot/tmb#286).
 */
export type TaskStartResult = { id: string; branch: string; worktree: string; brief: TaskBrief; sharedFiles: SharedFile[]; notLinked?: string[] };


// --- task_brief ---------------------------------------------------------------------------

export const taskBriefSchema: InputSchema = {
  type: "object",
  properties: { id: { type: "string", description: "The task's id.", pattern: RECORD_ID } },
  required: ["id"],
  additionalProperties: false,
};

// --- task_list ----------------------------------------------------------------------------

export const TASK_LIST_STATES = [OPEN, IN_REVIEW, READY, CLOSED, DROPPED, "all"] as const;
export type TaskListState = (typeof TASK_LIST_STATES)[number];

export const taskListSchema: InputSchema = {
  type: "object",
  properties: {
    state: { type: "string", description: "Which tasks to list: open (the default), in_review (truest tasks waiting for the reviewer or their pull request), ready (truest tasks in a repo with no remote, waiting for the Human to merge them locally), closed, dropped or all.", enum: TASK_LIST_STATES },
  },
  required: [],
  additionalProperties: false,
};

// --- task_close ---------------------------------------------------------------------------

export const taskCloseSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The task's id.", pattern: RECORD_ID },
    reason: { type: "string", description: "Why you close the task. The planner must pass it when it closes a worker's task; tmb keeps it as a note on the task's issue." },
  },
  required: ["id"],
  additionalProperties: false,
};

// --- task_drop ----------------------------------------------------------------------------

export const taskDropSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The task's id.", pattern: RECORD_ID },
    reason: { type: "string", description: "Why the task is dropped: the approach is wrong, or nobody will finish it.", pattern: NOT_BLANK },
  },
  required: ["id", "reason"],
  additionalProperties: false,
};

export type TaskDropResult = {
  brief: TaskBrief;
  /** What could not be cleaned up; the task stays dropped. */
  cleanupProblems: string[];
  /** What the cleanup dropped with the task's worktree: files git ignores, one line. */
  cleanedUp: string[];
  /** The branch kept because it holds the task's commits, with how to delete it; null when none was kept. */
  keptBranch: string | null;
  /** Why tmb left the task's branch and worktree as they were: a migrated task's, or one in a repo tmb does no work in; null when it cleaned up. */
  leftAlone: string | null;
};


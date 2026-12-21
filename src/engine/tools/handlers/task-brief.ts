// A task's brief and the reads around it: its spec, its worktree's place and project folder, and
// the task_id= line that names it to the gate.
import { statSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../../platform/index.ts";
import { repoChecks, repoDirOf, repoOfRow } from "../../workspace/index.ts";
import type { Store, Task } from "../../record/index.ts";
import { docOf, IN_PROGRESS, type SpawnNamer, type TaskDoc, TRUEST } from "./common.ts";

export type { TaskDoc };
import { HandlerError } from "../errors.ts";
import { type PushOutcome } from "./fold.ts";
import { runGit } from "../../platform/index.ts";
import { type TruestReview, truestReviewOf } from "./truest-coverage.ts";
import type { ReviewRange } from "./review-inputs.ts";

export const WORKTREES_DIR = "worktrees";
const SHORT_ID_LENGTH = 8;

/** What a task is to do. Paths are relative to the project, with `.` for the whole project. */
export type TaskSpec = { intent: string; files: string[]; checks: string[]; criteria: string[] };

export type TaskBrief = {
  id: string;
  issueId: string;
  state: string;
  title: string;
  branch: string | null;
  worktree: string | null;
  /**
   * The project folder inside the worktree, where the worker works and the checks run: the
   * worktree itself unless the project is below its repo's top (trustmybot/tmb#218); null with
   * no worktree, or where the brief is read only for its checks.
   */
  projectFolder: string | null;
  /** The feature branch the task was cut from and folds into; null for a task started before feature branches. */
  feature: string | null;
  /** The repo the task was cut in, by its name in the workspace; null in a single-repo project. */
  repo: string | null;
  kind: string | null;
  baseCommit: string | null;
  /** The commit the task folded into its feature branch at close; null while it is open. */
  commitSha: string | null;
  /** The review mode fixed at close; null while it is open. */
  reviewMode: string | null;
  /** How the feature branch's backup push went at close; null while it is open. */
  push: PushOutcome | null;
  spec: TaskSpec;
  /** Every check that runs at close, its repo's first (the project's in a single-repo project), then the task's own. */
  checks: string[];
  /** The line a worker's start prompt carries so the gate lets it start. */
  startLine: string;
  /** The `task_name` to spawn the worker with, on a host that names a start by it; absent on any other. */
  spawnName?: string;
  /** A truest task's review: its reviews, waivers and whether its commit is covered; absent in agile mode. */
  review?: TruestReview;
  /** What a review of a truest task judges: from where it leaves the base to its commit; absent in agile mode or before it has a commit. */
  reviewRange?: ReviewRange;
  /** Why the task was abandoned; null unless it is. */
  abandonReason: string | null;
  /** The abandoned task this one replaces; null when it replaces none. */
  replaces: string | null;
  /** The tasks started to replace this one, oldest first. */
  replacedBy: string[];
  /** The design doc the task implements; absent when it names none. */
  doc?: TaskDoc;
  /** The commits on the task's branch past its base commit; absent when there are none or git cannot read them. */
  commitsSinceBase?: CommitsSinceBase;
};

/** The commits earlier runs left on the task, so a worker builds on them rather than redoing them. */
export type CommitsSinceBase = {
  resume: string;
  /** Oldest first, each "<short sha> <subject>", capped with a closing "…and N more" line. */
  commits: string[];
};

export const MAX_BRIEF_COMMITS = 20;
const RESUME_LINE = "Earlier runs on this task left these commits: read them and build on them, without redoing their work.";

/** The line that names a task to the gate when a worker starts on it. */
export function taskStartLine(id: string): string {
  return `task_id=${id}`;
}

/** The task id in a worker's start prompt, upper case, or null when it names none. */
export function taskIdInPrompt(prompt: string): string | null {
  const match = /(?<![0-9A-Za-z_])task_id=([0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25})(?![0-9A-Za-z])/u.exec(prompt);
  return match ? match[1]!.toUpperCase() : null;
}

/** The short form of a task id that names its branch and worktree: the id's random end, lower case. */
export function shortTaskId(id: string): string {
  return id.slice(-SHORT_ID_LENGTH).toLowerCase();
}

export function taskWorktreePath(projectDir: string, id: string): string {
  return path.join(projectDir, PROJECT_DIR_NAME, WORKTREES_DIR, shortTaskId(id));
}

function isDirectory(dir: string): boolean {
  return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

/** Whether the task is open and its worktree is on disk, so a worker can start on it. */
export function worktreeReady(task: Task): boolean {
  return task.state === IN_PROGRESS && task.worktree !== null && isDirectory(task.worktree);
}

export function requireTask(store: Store, id: string): Task {
  const task = store.getTask(id);
  if (!task) throw new HandlerError("not_found", `no task ${id} in the record`);
  return task;
}

function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** The task's spec as task_start stored it; a task recorded another way reads as its text alone, holding no files. */
export function specOf(task: Task): TaskSpec {
  let stored: unknown;
  try {
    stored = JSON.parse(task.spec);
  } catch {
    stored = null;
  }
  const fields = typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
  return {
    intent: typeof fields.intent === "string" ? fields.intent : task.spec,
    files: textList(fields.files),
    checks: textList(fields.checks),
    criteria: textList(fields.criteria),
  };
}

/**
 * A spec path as the overlap check compares it: relative to the project, with forward
 * slashes and no `.` parts; `.` stands for the whole project. Refuses a path that leaves it.
 */
export function normalizeSpecPath(raw: string): string {
  const text = raw.trim().replace(/\\/g, "/");
  if (text.startsWith("/") || /^[A-Za-z]:/.test(text)) {
    throw new HandlerError("invalid_input", `files must be paths inside the project, relative to its root, got ${JSON.stringify(raw)}`);
  }
  const parts = text.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) throw new HandlerError("invalid_input", `files must not leave the project with .., got ${JSON.stringify(raw)}`);
  return parts.length === 0 ? "." : parts.join("/");
}

/** Two spec paths overlap when one is the other or a folder holding it. */
export function pathsOverlap(a: string, b: string): boolean {
  if (a === "." || b === "." || a === b) return true;
  return a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** A file a starting task shares with another open task: information for the planner, never a refusal. */
export type SharedFile = { task: string; title: string; file: string; theirs: string };

/** The folder of the repo a task was cut in. */
export function taskDir(store: Store, projectDir: string, task: Task): string {
  return repoOfRow(store, projectDir, task).dir;
}

export function featureName(store: Store, task: Task): string | null {
  return task.featureId === null ? null : (store.getFeature(task.featureId)?.name ?? null);
}

function pushOf(task: Task): PushOutcome | null {
  return task.pushResult === null ? null : ({ result: task.pushResult, detail: task.pushDetail ?? "" } as PushOutcome);
}

/**
 * The brief with the host's spawn names: the worker's while the task is in progress, and a truest
 * task's reviewer's. Unchanged when the host names no start by a `task_name`.
 */
export function withSpawnNames(brief: TaskBrief, spawnName: SpawnNamer | undefined): TaskBrief {
  if (spawnName === undefined) return brief;
  return {
    ...brief,
    ...(brief.state === IN_PROGRESS ? { spawnName: spawnName("task", brief.id) } : {}),
    ...(brief.review === undefined ? {} : { review: { ...brief.review, spawnName: spawnName("review_task", brief.id) } }),
  };
}

export function briefOf(store: Store, task: Task, projectDir: string | null): TaskBrief {
  const spec = specOf(task);
  return {
    id: task.id,
    issueId: task.issueId,
    state: task.state,
    title: task.title,
    branch: task.branch,
    worktree: task.worktree,
    projectFolder: task.worktree === null || projectDir === null ? null : projectInWorktree(task, repoDirOf(projectDir, task.repo)),
    feature: featureName(store, task),
    repo: task.repo,
    kind: task.kind,
    baseCommit: task.baseCommit,
    commitSha: task.commitSha,
    reviewMode: task.reviewMode,
    push: pushOf(task),
    spec,
    checks: [...repoChecks(store, task.repo), ...spec.checks],
    startLine: taskStartLine(task.id),
    ...(task.reviewMode === TRUEST ? { review: truestReviewOf(store, task), ...truestRangeOf(task) } : {}),
    abandonReason: task.abandonReason,
    replaces: task.replaces,
    replacedBy: store.listTasks().filter((other) => other.replaces === task.id).map((other) => other.id),
    ...docOf(store, task),
    ...commitsSinceBaseOf(task),
  };
}

/** A truest task's review range once it has a commit: its own change, from the base it was cut from or rebased onto, in one first round. */
function truestRangeOf(task: Task): { reviewRange?: ReviewRange } {
  if (task.state === IN_PROGRESS || task.commitSha === null || task.baseCommit === null) return {};
  const why = "A task on a branch of its own is reviewed as one change, from where it leaves the base branch to its commit.";
  return { reviewRange: { from: task.baseCommit, to: task.commitSha, round: "first", why } };
}

/**
 * The commits in the task's worktree past its base commit, oldest first. A missing worktree or a
 * git error leaves them out: the brief never fails over git.
 */
function commitsSinceBaseOf(task: Task): { commitsSinceBase?: CommitsSinceBase } {
  if (task.baseCommit === null || task.worktree === null || !isDirectory(task.worktree)) return {};
  const log = runGit(task.worktree, ["log", "--reverse", "--format=%h %s", `${task.baseCommit}..HEAD`]);
  if (!log.ok || log.stdout === "") return {};
  const lines = log.stdout.split("\n");
  const shown = lines.slice(0, MAX_BRIEF_COMMITS);
  const more = lines.length - shown.length;
  return { commitsSinceBase: { resume: RESUME_LINE, commits: more > 0 ? [...shown, `…and ${more} more`] : shown } };
}

/**
 * Where the project folder sits below its repo's top, as git names it: "" at the top, else a
 * relative path with forward slashes that ends in a slash. A project may be one package of a
 * monorepo (trustmybot/tmb#178), and a task's worktree checks out the whole repo.
 */
export function projectPrefix(repoDir: string): string {
  const prefix = runGit(repoDir, ["rev-parse", "--show-prefix"]);
  return prefix.ok ? prefix.stdout.trim() : "";
}

/** The project folder inside a task's worktree: the worktree itself unless the project is below its repo's top. */
export function projectInWorktree(task: Task, repoDir: string): string {
  const prefix = projectPrefix(repoDir);
  return prefix === "" ? task.worktree! : path.join(task.worktree!, ...prefix.split("/").filter((part) => part !== ""));
}

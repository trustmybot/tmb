// What changed under each unfinished task since its newest run, or its start when it has none:
// tmb's version, the review mode, the commit its close rebases onto, and whether its worktree and
// branch are still there (trustmybot/tmb#69). The session start and tmb doctor tell the planner, who
// decides. It reads the record and git only, never GitHub, and changes no task.
import { existsSync } from "node:fs";
import { baseCommit, fetchedRefs, resolveCommit, runGit, upstreamRemotesOf, version as runningVersion } from "../platform/index.ts";
import { clip, sessionOfActor, type Store, type Task } from "../record/index.ts";
import { issueRemoteOf, readSettings, repoOfRow, reviewModeOf } from "../workspace/index.ts";

export const TASK_DRIFT_HEADING = "## Unfinished tasks that changed since their last run";
/** The most findings a session start lists one by one; tmb doctor lists them all. */
export const TASK_DRIFT_MAX = 5;
/** The task states the check reads: work not yet folded or ended. `failed` by its string, as not every branch has its constant. */
export const DRIFT_STATES = ["in_progress", "in_review", "approved", "failed"] as const;

const REBASES = "the close rebases it";
const REOPEN_OR_DROP = "reopen it (task_start reopen re-adds the worktree) or abandon it with task_abandon";
const INFORMATION = "information only";
/** A truest task in review with its pull request open is not closed again, so its moved base is only told. */
const PULL_REQUEST_OPEN = "information only: the task's pull request is open, so no close follows";

/** One change under a task, with what the planner may do about it; `act` is false for information only. */
export type DriftChange = { what: string; suggestion: string; act: boolean };
/** One task with at least one change, and its line as the session start and tmb doctor give it. */
export type TaskDrift = { task: Task; changes: DriftChange[]; line: string };

/** A git branch's state in a repo: there, gone, or unreadable when git could not tell. */
function branchState(repoDir: string, branch: string): "there" | "gone" | "unreadable" {
  const shown = runGit(repoDir, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (shown.ok) return "there";
  return shown.status === 1 ? "gone" : "unreadable";
}

/** The tmb version the task last ran under: its newest run's, else the version of the session that started it; null when the record has neither. */
function lastVersion(store: Store, task: Task): { version: string; since: string } | null {
  const runs = store.listTaskRuns(task.id);
  const newest = runs[runs.length - 1];
  if (newest !== undefined) return newest.tmbVersion === null ? null : { version: newest.tmbVersion, since: "its newest run" };
  const session = sessionOfActor(task.createdBy);
  const started = session === null ? null : store.getSession(session);
  return started === null ? null : { version: started.tmbVersion, since: "its start" };
}

/** The commit the task's close rebases onto now, or why it cannot be read: truest, the base branch; agile, its feature branch. */
function currentBase(store: Store, projectDir: string, task: Task): { name: string; commit: string } | { problem: string } {
  const repo = repoOfRow(store, projectDir, task);
  if (task.reviewMode === "truest") {
    if (repo.baseBranch === null) return { problem: `no base branch is set${repo.name === null ? "" : ` for the repo ${repo.name}`}` };
    const upstream = upstreamRemotesOf(repo.dir, issueRemoteOf(readSettings(store), task.repo));
    const commit = upstream === null ? baseCommit(repo.dir, repo.baseBranch) : "missing" in upstream ? null : (fetchedRefs(repo.dir, upstream.remotes, repo.baseBranch)[0] ?? null);
    return commit === null ? { problem: `git in ${repo.dir} has no base branch ${repo.baseBranch}` } : { name: `the base branch ${repo.baseBranch}`, commit };
  }
  const feature = task.featureId === null ? null : store.getFeature(task.featureId);
  if (feature === null) return { problem: "it is on no feature branch the record knows" };
  const commit = resolveCommit(repo.dir, `refs/heads/${feature.name}`);
  return commit === null ? { problem: `git in ${repo.dir} has no feature branch ${feature.name}` } : { name: `the feature branch ${feature.name}`, commit };
}

/** Whether the task is a truest task in review whose pull request is open: no close follows for it. */
function pullRequestOpen(store: Store, task: Task): boolean {
  if (task.reviewMode !== "truest" || task.state !== "in_review" || task.prUrl === null) return false;
  return store.mirror.pullRequestAt(task.prUrl)?.state === "open";
}

/** Each change under one task; empty when nothing changed. Never throws: a step that fails is a change naming why. */
function changesOf(store: Store, projectDir: string, task: Task, running: string): DriftChange[] {
  const changes: DriftChange[] = [];
  const last = lastVersion(store, task);
  if (last !== null && last.version !== running) changes.push({ what: `tmb's version is ${running}, ${last.version} at ${last.since}`, suggestion: INFORMATION, act: false });
  const mode = reviewModeOf(readSettings(store), task.repo);
  if (task.reviewMode !== null && mode !== null && task.reviewMode !== mode) {
    changes.push({ what: `the review mode is ${mode} now; the task keeps ${task.reviewMode}`, suggestion: INFORMATION, act: false });
  }
  let base: ReturnType<typeof currentBase>;
  try {
    base = currentBase(store, projectDir, task);
  } catch (error) {
    base = { problem: error instanceof Error ? error.message : String(error) };
  }
  if ("problem" in base) changes.push({ what: `its base cannot be read: ${base.problem}`, suggestion: "check the repo and its branches", act: true });
  else if (task.baseCommit !== null && base.commit !== task.baseCommit) {
    const moved = `the base moved: ${base.name} is at ${base.commit.slice(0, 12)}, the task was cut from ${task.baseCommit.slice(0, 12)}`;
    changes.push(pullRequestOpen(store, task) ? { what: moved, suggestion: PULL_REQUEST_OPEN, act: false } : { what: moved, suggestion: REBASES, act: true });
  }
  // task_pr removes an approved task's worktree on purpose, as it goes approved only in a repo with no remote.
  const worktreeExpected = task.state !== "approved";
  if (worktreeExpected && task.worktree !== null && !existsSync(task.worktree)) changes.push({ what: `its worktree ${task.worktree} is gone`, suggestion: REOPEN_OR_DROP, act: true });
  if (task.branch !== null && branchState(repoOfRow(store, projectDir, task).dir, task.branch) === "gone") {
    changes.push({ what: `its branch ${task.branch} is gone`, suggestion: REOPEN_OR_DROP, act: true });
  }
  return changes;
}

/** One task's line: the task, then each change with its suggestion. */
function driftLine(task: Task, changes: readonly DriftChange[]): string {
  const said = changes.map((change) => `${change.what} (${change.suggestion})`).join("; ");
  return `task ${task.id} ${JSON.stringify(clip(task.title))} (${task.state}): ${said}`;
}

/**
 * One finding per task open, in review, ready or failed with at least one change since its newest
 * run, oldest task first; empty when nothing changed. Reads only; a task whose base cannot be read
 * is a finding naming why, never an error.
 */
export function taskDrift(store: Store, projectDir: string, running: string = runningVersion): TaskDrift[] {
  const findings: TaskDrift[] = [];
  for (const state of DRIFT_STATES) {
    for (const task of store.listTasks(state)) {
      let changes: DriftChange[];
      try {
        changes = changesOf(store, projectDir, task, running);
      } catch (error) {
        changes = [{ what: `tmb could not check it: ${error instanceof Error ? error.message : String(error)}`, suggestion: "run tmb doctor", act: true }];
      }
      if (changes.length > 0) findings.push({ task, changes, line: driftLine(task, changes) });
    }
  }
  return findings.sort((a, b) => (a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0));
}

/** The findings as lines, at most `max` of them and then one counting the rest; empty when there is none. */
export function taskDriftLines(findings: readonly TaskDrift[], max: number = TASK_DRIFT_MAX, program = "tmb"): string[] {
  const lines = findings.slice(0, max).map((finding) => `- ${finding.line}`);
  if (findings.length > max) lines.push(`- and ${findings.length - max} more: ${program} doctor`);
  return lines;
}

/** The session start's section of what changed under unfinished tasks; empty when nothing did. Never throws. */
export function taskDriftSection(store: Store, projectDir: string, program = "tmb"): string {
  try {
    const lines = taskDriftLines(taskDrift(store, projectDir), TASK_DRIFT_MAX, program);
    return lines.length === 0 ? "" : `${TASK_DRIFT_HEADING}\n\n${lines.join("\n")}`;
  } catch {
    return "";
  }
}

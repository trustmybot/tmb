// Truest mode's reads of the base branch with git: the commit a task is cut from, the base a
// worker rebased onto, and the patch id that tells whether a rebase kept the change.
import { spawnSync } from "node:child_process";
import { runGit, withoutHandOverVariables } from "../../platform/index.ts";
import type { Task } from "../../record/index.ts";
import { baseBranchTip } from "./feature-branches.ts";
import { isAncestor } from "./fold.ts";

export const ORIGIN = "origin";
const PATCH_ID_TIMEOUT_MS = 60_000;

/**
 * The commit a truest task is cut from: the base branch as origin holds it, fetched first, so
 * the task's pull request carries only the task's own work. The local base branch when there is
 * no origin, or origin does not have it.
 */
export function truestBase(projectDir: string, baseBranch: string, cutting: string): string {
  if (baseBranch.startsWith("-")) return baseBranchTip(projectDir, baseBranch, cutting);
  if (runGit(projectDir, ["remote", "get-url", ORIGIN]).ok) {
    const remoteRef = `refs/remotes/${ORIGIN}/${baseBranch}`;
    // A failed fetch, offline say, leaves the copy as it was; the engine works with no network.
    runGit(projectDir, ["fetch", "--quiet", ORIGIN, `+refs/heads/${baseBranch}:${remoteRef}`], { GIT_TERMINAL_PROMPT: "0" });
    const remote = runGit(projectDir, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`]);
    if (remote.ok) return remote.stdout;
  }
  return baseBranchTip(projectDir, baseBranch, cutting);
}

/** The stable patch id of the change from `from` to `to`, which a rebase that only moves the change keeps. */
export function patchId(cwd: string, from: string, to: string): string | null {
  const diff = runGit(cwd, ["diff", "--binary", "--no-color", from, to]);
  if (!diff.ok) return null;
  if (diff.stdout === "") return "";
  const result = spawnSync("git", ["patch-id", "--stable"], { cwd, input: `${diff.stdout}\n`, encoding: "utf8", timeout: PATCH_ID_TIMEOUT_MS, env: withoutHandOverVariables(process.env) });
  if (result.error || result.status !== 0) return null;
  return result.stdout.trim().split(/\s+/)[0] ?? null;
}

/**
 * The newer base a worker rebased the task onto, so the reviewer's diff holds the task's own work
 * only: where the task's commit leaves the base branch's newest commit, when that is past the
 * commit the task was cut from. Null when the task still leaves the base where it was cut.
 */
export function movedBase(task: Task, head: string, projectDir: string, baseBranch: string | null): string | null {
  if (baseBranch === null || task.baseCommit === null) return null;
  const tip = truestBase(projectDir, baseBranch, `task ${task.id}`);
  const meet = runGit(projectDir, ["merge-base", head, tip]);
  if (!meet.ok || meet.stdout === task.baseCommit) return null;
  return isAncestor(projectDir, task.baseCommit, meet.stdout) ? meet.stdout : null;
}

// A throwaway worktree at one commit, set up as a task's: detached at the commit, with the repo's
// dependency folders linked from its main folder. A dry run of the checks and a feature branch's
// review each work in one, and remove it the same way.
import { existsSync, lstatSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import path from "node:path";
import { gitFailure, runGit } from "../../platform/index.ts";
import { SharedFolders, type StaleFolders, staleFoldersLine } from "../../workspace/index.ts";
import { projectPrefix } from "./task-brief.ts";

/**
 * Where a detached worktree was added, and the project's folder inside it. `withheld` holds the shared folders
 * not linked when it was added, since a lockfile differed; `notLinkedStale` is the line that says so.
 */
export type DetachedWorktree = { worktree: string; projectFolder: string; notLinkedStale?: string; withheld?: StaleFolders };

/**
 * Adds a worktree at `worktree`, detached at `commit` of the repo at `repoDir`, and links `shared`
 * from the repo's main folder. Returns it, or why git could not add it; what was half-made is removed.
 */
export function addDetachedWorktree(repoDir: string, worktree: string, commit: string, shared: readonly string[]): DetachedWorktree | { problem: string } {
  const added = runGit(repoDir, ["worktree", "add", "--detach", worktree, commit]);
  if (!added.ok) {
    const problem = removeDetachedWorktree(repoDir, worktree, shared);
    return { problem: `${gitFailure(added)}${problem === null ? "" : `; ${problem}`}` };
  }
  let withheld: StaleFolders | null = null;
  try {
    withheld = new SharedFolders().link(repoDir, worktree, shared).stale;
  } catch (error) {
    removeDetachedWorktree(repoDir, worktree, shared);
    throw error;
  }
  return { ...detachedWorktreeAt(repoDir, worktree), ...(withheld === null ? {} : { notLinkedStale: staleFoldersLine(withheld), withheld }) };
}

/** The worktree at `worktree` of the repo at `repoDir`, with the project's folder inside it. */
function detachedWorktreeAt(repoDir: string, worktree: string): DetachedWorktree {
  const prefix = projectPrefix(repoDir);
  const projectFolder = prefix === "" ? worktree : path.join(worktree, ...prefix.split("/").filter((part) => part !== ""));
  return { worktree, projectFolder };
}

/**
 * The worktree already at `worktree` when it is one of the repo's, checked out at `commit`, with no
 * uncommitted change to a tracked file; else null. Untracked files, such as a running test's output,
 * do not count, so a worktree in use is kept.
 */
export function cleanDetachedWorktreeAt(repoDir: string, worktree: string, commit: string): DetachedWorktree | null {
  if (!existsSync(worktree)) return null;
  const listed = runGit(repoDir, ["worktree", "list", "--porcelain"]);
  if (!listed.ok || !listed.stdout.split("\n").some((line) => line.startsWith("worktree ") && samePath(line.slice("worktree ".length), worktree))) return null;
  const head = runGit(worktree, ["rev-parse", "HEAD"]);
  if (!head.ok || head.stdout !== commit) return null;
  const status = runGit(worktree, ["status", "--porcelain", "--untracked-files=no"]);
  return status.ok && status.stdout === "" ? detachedWorktreeAt(repoDir, worktree) : null;
}

function samePath(a: string, b: string): boolean {
  const real = (target: string) => (existsSync(target) ? realpathSync(target) : path.resolve(target));
  return real(a) === real(b);
}

/**
 * Removes the worktree, its shared-folder links first, so nothing in the main folder they point to
 * is touched. They are in the project's folder; an older tmb put them at the worktree's top.
 * Returns why it could not, or null; a worktree not on disk is pruned from git's list.
 */
export function removeDetachedWorktree(repoDir: string, worktree: string, shared: readonly string[]): string | null {
  const { projectFolder } = detachedWorktreeAt(repoDir, worktree);
  const links = [...new Set([projectFolder, worktree])].flatMap((dir) => shared.map((folder) => path.join(dir, ...folder.split("/"))));
  for (const link of links) {
    try {
      if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() === true) unlinkSync(link);
    } catch {
      // The removal below says whether the worktree went.
    }
  }
  const removed = runGit(repoDir, ["worktree", "remove", "--force", worktree]);
  if (!removed.ok && existsSync(worktree)) {
    try {
      rmSync(worktree, { recursive: true, force: true });
    } catch (error) {
      runGit(repoDir, ["worktree", "prune"]);
      return `the worktree ${worktree} was not removed: ${gitFailure(removed)}; ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  runGit(repoDir, ["worktree", "prune"]);
  return existsSync(worktree) ? `the worktree ${worktree} was not removed: ${gitFailure(removed)}` : null;
}

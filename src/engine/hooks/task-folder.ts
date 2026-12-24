// The task a folder belongs to, by the worktrees of the tasks in progress.
import { realpathSync } from "node:fs";
import path from "node:path";
import { IN_PROGRESS, type Store } from "../record/index.ts";

/** `dir` with its symlinks resolved where it exists, so /tmp and /private/tmp compare equal; else only made absolute. */
function resolvedPath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/**
 * The open task whose worktree holds `folder`, compared resolved and at a path separator; none when
 * no open task's does. Of nested worktrees that hold it, the deepest, with the longest resolved path.
 */
export function openTaskHolding(store: Store, folder: string): { id: string; worktree: string } | undefined {
  const here = resolvedPath(folder);
  let holder: { id: string; worktree: string; resolved: string } | undefined;
  for (const open of store.listTasks(IN_PROGRESS)) {
    if (open.worktree === null) continue;
    const worktree = resolvedPath(open.worktree);
    const holds = here === worktree || here.startsWith(worktree.endsWith(path.sep) ? worktree : worktree + path.sep);
    if (holds && (holder === undefined || worktree.length > holder.resolved.length)) holder = { id: open.id, worktree: open.worktree, resolved: worktree };
  }
  return holder === undefined ? undefined : { id: holder.id, worktree: holder.worktree };
}

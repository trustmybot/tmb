// The task or the feature branch a folder belongs to, by the worktrees of the tasks in progress and of the reviews.
import { realpathSync } from "node:fs";
import path from "node:path";
import { type Feature, IN_PROGRESS, type Store } from "../record/index.ts";
import { reviewWorktreesOf, takesReview } from "../tools/handlers/index.ts";

/** `dir` with its symlinks resolved where it exists, so /tmp and /private/tmp compare equal; else only made absolute. */
function resolvedPath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

/** Whether the resolved folder `here` is the resolved `worktree` or inside it. */
function holds(worktree: string, here: string): boolean {
  return here === worktree || here.startsWith(worktree.endsWith(path.sep) ? worktree : worktree + path.sep);
}

/** The feature branch that still takes a review one of whose review worktrees, a panel reviewer's own included, holds `folder`, compared as openTaskHolding does. */
export function reviewHolding(store: Store, projectDir: string, folder: string): Feature | undefined {
  const here = resolvedPath(folder);
  return store.listFeatures().find((feature) => takesReview(feature) && reviewWorktreesOf(projectDir, feature).some((worktree) => holds(resolvedPath(worktree), here)));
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
    if (holds(worktree, here) && (holder === undefined || worktree.length > holder.resolved.length)) holder = { id: open.id, worktree: open.worktree, resolved: worktree };
  }
  return holder === undefined ? undefined : { id: holder.id, worktree: holder.worktree };
}

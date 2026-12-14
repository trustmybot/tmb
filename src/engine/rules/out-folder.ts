// Where rules_scan, rules_merge and the paper review may write: a folder inside the repo, never the repo itself. They
// delete and overwrite files there, so an `out` that leaves the repo, by ../, an absolute path or a
// symlink, or that lands in git's own folder (the repo's .git, or a worktree's git dir), is refused
// before anything is touched.
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { HandlerError } from "../platform/index.ts";
import { gitFoldersOf } from "./git-tree.ts";

/** `target` with the symlinks of its longest existing part resolved; the rest, not yet made, kept as written. */
function realPathOf(target: string): string {
  let existing = target;
  while (!existsSync(existing) && path.dirname(existing) !== existing) existing = path.dirname(existing);
  return path.join(realpathSync(existing), path.relative(existing, target));
}

/** Whether `target` is `folder` or lies under it. */
function isWithin(folder: string, target: string): boolean {
  const relative = path.relative(folder, target);
  return relative === "" || !(relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative));
}

/** The absolute folder `out` names from `dir`; refused when it is the repo itself, resolves outside it, or lies in its git folder. */
export function outFolderIn(dir: string, out: string, defaultOut = ".tmb/doc-review/<commit>/"): string {
  const folder = path.resolve(dir, out);
  const repo = realpathSync(dir);
  const within = path.relative(repo, realPathOf(folder));
  if (within === "") throw new HandlerError("invalid_input", `out must be a folder, not the repo itself; leave it out for ${defaultOut}`);
  if (within === ".." || within.startsWith(`..${path.sep}`) || path.isAbsolute(within)) {
    throw new HandlerError("invalid_input", `out ${JSON.stringify(out)} resolves outside the repo, to ${folder}: give a folder inside the repo, or leave it out for ${defaultOut}`);
  }
  const real = realPathOf(folder);
  const gitFolders = [path.join(repo, ".git"), ...gitFoldersOf(dir).map(realPathOf)];
  if (gitFolders.some((gitFolder) => isWithin(gitFolder, real))) {
    throw new HandlerError("invalid_input", `out ${JSON.stringify(out)} resolves inside the repo's git folder, to ${folder}: give a folder outside .git, or leave it out for ${defaultOut}`);
  }
  return folder;
}

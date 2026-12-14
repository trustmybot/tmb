// Where rules_scan, rules_merge and the paper review may write: a folder inside the repo, never the repo itself, or
// one file inside it. They delete and overwrite files there, so an `out` or a file that leaves the repo, by ../, an
// absolute path or a symlink, or that lands in git's own folder (the repo's .git, or a worktree's git dir), is
// refused before anything is touched.
import { existsSync, lstatSync, realpathSync } from "node:fs";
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

/** Where the absolute `target`'s real path lies with respect to the repo at `dir`. */
function placeOf(dir: string, target: string): "repo" | "outside" | "git" | "inside" {
  const repo = realpathSync(dir);
  const real = realPathOf(target);
  if (real === repo) return "repo";
  if (!isWithin(repo, real)) return "outside";
  const gitFolders = [path.join(repo, ".git"), ...gitFoldersOf(dir).map(realPathOf)];
  return gitFolders.some((gitFolder) => isWithin(gitFolder, real)) ? "git" : "inside";
}

/** The absolute folder `out` names from `dir`; refused when it is the repo itself, resolves outside it, or lies in its git folder. */
export function outFolderIn(dir: string, out: string, defaultOut = ".tmb/doc-review/<commit>/"): string {
  const folder = path.resolve(dir, out);
  const place = placeOf(dir, folder);
  if (place === "repo") throw new HandlerError("invalid_input", `out must be a folder, not the repo itself; leave it out for ${defaultOut}`);
  if (place === "outside") {
    throw new HandlerError("invalid_input", `out ${JSON.stringify(out)} resolves outside the repo, to ${folder}: give a folder inside the repo, or leave it out for ${defaultOut}`);
  }
  if (place === "git") {
    throw new HandlerError("invalid_input", `out ${JSON.stringify(out)} resolves inside the repo's git folder, to ${folder}: give a folder outside .git, or leave it out for ${defaultOut}`);
  }
  return folder;
}

/**
 * The absolute path of the repo path `file` in the working tree at `dir`, for writing; refused when it is a
 * symlink, or it or a parent folder resolves outside the repo or inside its git folder.
 */
export function repoFileIn(dir: string, file: string): string {
  const target = path.resolve(dir, file);
  if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new HandlerError("refused", `${file} is a symlink, and tmb writes no file through one: remove it, then run again`);
  }
  const place = placeOf(dir, target);
  if (place === "repo" || place === "outside") {
    throw new HandlerError("refused", `${file} resolves outside the repo, to ${realPathOf(target)}, through a symlinked folder: make its folder a real folder in the repo, then run again`);
  }
  if (place === "git") throw new HandlerError("refused", `${file} resolves inside the repo's git folder, to ${realPathOf(target)}: make its folder a real folder outside .git, then run again`);
  return target;
}

// What a range of commits changed, whole whatever git settings the repo or the user has: the one
// list a feature branch's review and a task's close both read.
import { gitFailure, runGit } from "../../platform/index.ts";
import { HandlerError } from "../errors.ts";

/** What keeps a list of changed files whole whatever git settings the repo or the user has, as one that hides submodules. */
export const WHOLE_LIST = ["--no-renames", "--ignore-submodules=none", "--no-relative", "-z"];

/** Git's file modes of a path that does not exist on a side, and the start of an ordinary file's; a symlink's or a submodule's is neither. */
const [NO_FILE_MODE, ORDINARY_FILE_MODE] = ["000000", "100"];

/** A changed path, relative to the repo's top: whether it is an ordinary file on each side it exists, and whether the change deleted it. A rename is two, the old path deleted. */
export type FileChange = { file: string; isOrdinary: boolean; isDeleted: boolean };

// A task's diff, `diff -U0` above all, can pass spawnSync's default buffer of about 1 MB, and a read
// over it fails with ENOBUFS and the close skips its reports (trustmybot/tmb#684). 64 MB, as
// file-issues.ts allows for the files its commits changed.
export const CLOSE_READ_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

function rawDiff(dir: string, from: string, to: string, maxOutputBytes?: number) {
  return runGit(dir, ["diff", "--raw", ...WHOLE_LIST, from, to, "--"], undefined, maxOutputBytes === undefined ? undefined : { maxOutputBytes });
}

function changesIn(raw: string): FileChange[] {
  // Each entry is two fields: ":<old mode> <new mode> <old id> <new id> <status>", then the path.
  return [...raw.matchAll(/:(\d+) (\d+) [^\0]*\0([^\0]+)\0/gu)].map(([, before, after, file]) => ({
    file: file!,
    isOrdinary: [before!, after!].every((mode) => mode === NO_FILE_MODE || mode.startsWith(ORDINARY_FILE_MODE)),
    isDeleted: after === NO_FILE_MODE,
  }));
}

/** The paths `from`..`to` changes; null when git cannot say. */
export function changesBetween(dir: string, from: string, to: string): FileChange[] | null {
  const diff = rawDiff(dir, from, to);
  return diff.ok ? changesIn(diff.stdout) : null;
}

/** The paths a task's commit `head` changes from its base commit, for its close; refuses with git's error when git cannot say. */
export function changesAtClose(worktree: string, base: string, head: string): FileChange[] {
  const diff = rawDiff(worktree, base, head, CLOSE_READ_MAX_OUTPUT_BYTES);
  if (!diff.ok) throw new HandlerError("refused", `git could not read the worktree ${worktree}: ${gitFailure(diff)}`);
  return changesIn(diff.stdout);
}

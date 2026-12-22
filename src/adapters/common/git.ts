// Keeps what tmb writes into a project out of the project's git, through the repository's
// `.git/info/exclude` (the engine's shared code), so tmb never adds a line to the user's .gitignore and
// `git add -A` commits no file of tmb's.
import { existsSync } from "node:fs";
import { type GitTarget, keepOutOfGit, PROJECT_DIR_NAME, projectDbPath, releaseFromGit } from "../../engine/index.ts";

/** tmb's own folder, which holds the record. */
const RECORD_FOLDER: GitTarget = { path: PROJECT_DIR_NAME, folder: true };

/**
 * Keeps tmb's record folder and each of `targets`, the host's files and folders, out of git; the one
 * line says so for the host, or none when every line was there already or the project is in no git work tree.
 */
export function keepHostOutOfGit(projectDir: string, hostName: string, targets: readonly GitTarget[]): string[] {
  const added = keepOutOfGit(projectDir, [RECORD_FOLDER, ...targets]);
  return added === 0 ? [] : [`Kept tmb's ${hostName} files out of git: added ${added} line${added === 1 ? "" : "s"} to .git/info/exclude; your .gitignore is untouched.`];
}

/**
 * Takes the lines tmb added for `targets` out of `.git/info/exclude`, and the record folder's line too
 * once the record is gone: while `tmb remove` keeps the record, its line stays. The user's own lines stay.
 */
export function releaseHostFromGit(projectDir: string, targets: readonly GitTarget[]): void {
  releaseFromGit(projectDir, existsSync(projectDbPath(projectDir)) ? targets : [RECORD_FOLDER, ...targets]);
}

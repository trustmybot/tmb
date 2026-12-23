// Keeps what tmb writes into a project out of the project's git, through the repository's
// `.git/info/exclude` (the engine's shared code), so tmb never adds a line to the user's .gitignore and
// `git add -A` commits no file of tmb's, unless the Human set `tmb_files` to shared: then the agent and
// skill files show to git, and tmb still never adds or commits one.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { appliedTmbFiles, configuredTmbFiles, type GitTarget, keepOutOfGit, PROJECT_DIR_NAME, projectDbPath, releaseFromGit, withoutHandOverVariables } from "../../engine/index.ts";
import type { HostGitTargets } from "../host-adapter.ts";

/** tmb's own folder, which holds the record. */
const RECORD_FOLDER: GitTarget = { path: PROJECT_DIR_NAME, folder: true };

/**
 * Puts the host's files in git's view as the `tmb_files` setting says, and returns the lines to tell
 * the Human. The record folder and the machine files go into `.git/info/exclude`; so do the agent and
 * skill files while private. While shared, the lines tmb added for those files earlier come out.
 * Nothing is added to a .gitignore, and a project in no git work tree has no line to add or take
 * out. A config file that does not read leaves git's view by what was last applied.
 */
export function keepHostOutOfGit(projectDir: string, hostName: string, targets: HostGitTargets): string[] {
  const shared = (configuredTmbFiles(projectDir) ?? appliedTmbFiles(projectDir)) === "shared";
  const added = keepOutOfGit(projectDir, [RECORD_FOLDER, ...targets.machine, ...(shared ? [] : targets.files)]);
  const released = shared ? releaseFromGit(projectDir, targets.files) : 0;
  const lines: string[] = [];
  if (added > 0) lines.push(`Kept tmb's ${hostName} ${shared ? "machine files and its record" : "files"} out of git: added ${added} line${added === 1 ? "" : "s"} to .git/info/exclude; your .gitignore is untouched.`);
  if (released > 0) lines.push(`tmb_files is shared: took ${released} line${released === 1 ? "" : "s"} for tmb's ${hostName} agent and skill files out of .git/info/exclude, so git shows them; tmb adds and commits nothing.`);
  return lines;
}

/** Shorter than the engine's git timeout: hooks and init wait for this one read. */
const CAT_FILE_TIMEOUT_MS = 10_000;

/**
 * The bytes git holds for a file of the project, `/` between its parts, as a checkout would write
 * them: the one staged, which git status compares the file with. Null when git holds none.
 */
export function gitVersionOf(projectDir: string, posixFile: string): Buffer | null {
  const result = spawnSync("git", ["cat-file", "--filters", `:./${posixFile}`], { cwd: projectDir, timeout: CAT_FILE_TIMEOUT_MS, env: withoutHandOverVariables(process.env) });
  return result.error || result.status !== 0 ? null : result.stdout;
}

/**
 * Takes the lines tmb added for `targets` out of `.git/info/exclude`, and the record folder's line too
 * once the record is gone: while `tmb remove` keeps the record, its line stays. The user's own lines stay.
 */
export function releaseHostFromGit(projectDir: string, targets: readonly GitTarget[]): void {
  releaseFromGit(projectDir, existsSync(projectDbPath(projectDir)) ? targets : [RECORD_FOLDER, ...targets]);
}

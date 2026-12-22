// Keeps tmb's files out of a user's git without touching their tracked files: a line in the repository's
// `.git/info/exclude`, which git reads like a .gitignore and which no commit carries. tmb init, tmb
// remove and tmb skill install (a published skill's folder) all go through this file, so one set of
// rules covers a linked worktree, a project in a subfolder of its repository and a path with special characters.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gitFailure, runGit } from "./git.ts";

/** Raised when a path cannot be kept out of git: the project is in no git repository, or the path is outside the project. */
export class ExcludeError extends Error {
  override name = "ExcludeError";
}

/** git never asks for a password on a terminal here. */
const GIT_ENV = { GIT_TERMINAL_PROMPT: "0" };

/** A file or folder of tmb's: its path, absolute or from the project, and whether it is a folder, whose contents all go. */
export type GitTarget = { path: string; folder?: boolean };

/** The project's `.git/info/exclude`, as git names it, so a worktree's is its repository's. Refuses a project in no git repository. */
export function excludeFileOf(projectDir: string): string {
  const result = runGit(projectDir, ["rev-parse", "--git-path", "info/exclude"], GIT_ENV);
  if (!result.ok) throw new ExcludeError(`the project is not in a git repository: ${gitFailure(result)}`);
  return path.resolve(projectDir, result.stdout);
}

/**
 * `text` as a gitignore pattern that matches only itself: each backslash, `*`, `?` and `[` escaped
 * with a backslash, per gitignore(5), and a leading `!` or `#` too. A project in `mono/pk[g]` is then kept
 * out of git, and its remove finds the same line.
 */
function gitignoreLiteral(text: string): string {
  return text.replace(/[\\*?[]/g, "\\$&").replace(/^[!#]/, "\\$&");
}

/**
 * The line that keeps `target` out of git: its path from the repository's top level, anchored with a
 * leading slash and, for a folder, closed with one. git reads `info/exclude` from the top level, so a
 * project in a subfolder of its repository puts that subfolder, as `git rev-parse --show-prefix` names
 * it, before the target's path in the project. Refuses a target outside the project.
 */
export function excludeLineOf(projectDir: string, target: GitTarget): string {
  const relative = path.relative(projectDir, path.resolve(projectDir, target.path));
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) throw new ExcludeError(`${target.path} is outside the project, so it cannot be kept out of its git`);
  const prefix = runGit(projectDir, ["rev-parse", "--show-prefix"], GIT_ENV);
  if (!prefix.ok) throw new ExcludeError(`the project is not in a git repository: ${gitFailure(prefix)}`);
  return `/${gitignoreLiteral(`${prefix.stdout}${relative.split(path.sep).join("/")}`)}${target.folder === true ? "/" : ""}`;
}

function readLines(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
}

/** Adds `line` to the exclude file once; true when it was not there before. */
export function addExcludeLine(file: string, line: string): boolean {
  const lines = readLines(file);
  if (lines.includes(line)) return false;
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`);
  return true;
}

/** Takes every copy of `line` out of the exclude file; true when one was there. */
export function removeExcludeLine(file: string, line: string): boolean {
  const lines = readLines(file);
  if (!lines.includes(line)) return false;
  writeFileSync(file, lines.filter((each) => each !== line).join("\n"));
  return true;
}

/** Whether `projectDir` is in a git work tree. */
function inWorkTree(projectDir: string): boolean {
  return runGit(projectDir, ["rev-parse", "--is-inside-work-tree"], GIT_ENV).ok;
}

/** Each target's path from the project, which is git's working folder here, with a folder's closed by a slash. An absolute path through a symbolic link, such as macOS's /var, is one git calls outside the repository. */
function askedPaths(projectDir: string, targets: readonly GitTarget[]): string[] {
  return targets.map((target) => {
    const relative = path.relative(projectDir, path.resolve(projectDir, target.path)).split(path.sep).join("/");
    return target.folder === true ? `${relative}/` : relative;
  });
}

/** One git call: the paths of `asked` that git tracks, a folder's by any file under it. */
function trackedAmong(projectDir: string, asked: readonly string[]): Set<string> {
  const tracked = runGit(projectDir, ["ls-files", "-z", "--", ...asked], GIT_ENV).stdout.split("\0").filter((each) => each !== "");
  return new Set(asked.filter((name) => {
    const bare = name.replace(/\/$/, "");
    return tracked.some((file) => file === bare || file.startsWith(`${bare}/`));
  }));
}

/** The targets git tracks, a folder when any file under it is tracked. None outside a git work tree. */
export function trackedTargets(projectDir: string, targets: readonly GitTarget[]): GitTarget[] {
  if (targets.length === 0 || !inWorkTree(projectDir)) return [];
  const asked = askedPaths(projectDir, targets);
  const tracked = trackedAmong(projectDir, asked);
  return targets.filter((_, index) => tracked.has(asked[index]!));
}

/** The targets git neither ignores by any rule, nor tracks. One git call each for the two questions. */
function unkept(projectDir: string, targets: readonly GitTarget[]): GitTarget[] {
  const asked = askedPaths(projectDir, targets);
  // check-ignore prints the paths it ignores, as it read them, NUL-separated and unquoted with -z; --no-index judges the rules alone, as the file is not there yet or is tracked.
  const ignored = new Set(runGit(projectDir, ["check-ignore", "--stdin", "-z", "--no-index"], GIT_ENV, { input: asked.map((each) => `${each}\0`).join("") }).stdout.split("\0").filter((each) => each !== ""));
  const tracked = trackedAmong(projectDir, asked);
  return targets.filter((_, index) => {
    const name = asked[index]!;
    return !ignored.has(name) && !ignored.has(name.replace(/\/$/, "")) && !tracked.has(name);
  });
}

/**
 * Adds a line to the repository's `.git/info/exclude` for each target that git does not ignore by any
 * rule and does not track; returns how many lines it added. A project in no git work tree needs
 * nothing, so it adds none. Never writes a .gitignore.
 */
export function keepOutOfGit(projectDir: string, targets: readonly GitTarget[]): number {
  if (targets.length === 0 || !inWorkTree(projectDir)) return 0;
  const wanted = unkept(projectDir, targets);
  if (wanted.length === 0) return 0;
  const file = excludeFileOf(projectDir);
  return wanted.filter((target) => addExcludeLine(file, excludeLineOf(projectDir, target))).length;
}

/** Takes the line of each target out of `.git/info/exclude`, leaving every other line; returns how many it took out. A project in no git work tree has none. */
export function releaseFromGit(projectDir: string, targets: readonly GitTarget[]): number {
  if (targets.length === 0 || !inWorkTree(projectDir)) return 0;
  const file = excludeFileOf(projectDir);
  return targets.filter((target) => removeExcludeLine(file, excludeLineOf(projectDir, target))).length;
}

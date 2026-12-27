// Keeps tmb's files out of a user's git without touching their tracked files: a line in a section of
// tmb's own in the repository's `.git/info/exclude`, which git reads like a .gitignore and which no commit carries. tmb init, tmb
// remove and tmb skill install (a published skill's folder) all go through this file, so one set of
// rules covers a linked worktree, a project in a subfolder of its repository and a path with special characters.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Git, gitFailure, type GitResult, runGit, GIT_ENV, SYSTEM_GIT } from "./git.ts";

/** Raised when a path cannot be kept out of git: the project is in no git repository, or the path is outside the project. */
export class ExcludeError extends Error {
  override name = "ExcludeError";
}

/** git never asks for a password on a terminal here. */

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

/** Asks git where `projectDir` sits below its repository's top: on success its output is "" at the top, else a path with forward slashes that ends in one. */
export function readRepoPrefix(projectDir: string, git: Git = SYSTEM_GIT): GitResult {
  return git.run(projectDir, ["rev-parse", "--show-prefix"], GIT_ENV);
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
  const prefix = readRepoPrefix(projectDir);
  if (!prefix.ok) throw new ExcludeError(`the project is not in a git repository: ${gitFailure(prefix)}`);
  return `/${gitignoreLiteral(`${prefix.stdout}${relative.split(path.sep).join("/")}`)}${target.folder === true ? "/" : ""}`;
}

function readLines(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
}

/** The comment lines around tmb's section of the exclude file. tmb changes no line outside them. */
const SECTION_START = "# tmb: start of the lines tmb added; tmb takes them out again";
const SECTION_END = "# tmb: end";

/** tmb's section: the index of its start line, that of the first line after its own, and whether its end line is there. */
type Section = { start: number; stop: number; ended: boolean };

/**
 * Finds tmb's section in `lines`, which may end in a CR; null when the file has none. With the end line
 * missing, the section holds only the lines right after the start that are anchored with a slash, as
 * each line tmb writes is, so nothing of the user's after it is taken for tmb's.
 */
function sectionOf(lines: readonly string[]): Section | null {
  const bare = lines.map((each) => each.replace(/\r$/, ""));
  const start = bare.indexOf(SECTION_START);
  if (start === -1) return null;
  const end = bare.indexOf(SECTION_END, start + 1);
  if (end !== -1) return { start, stop: end, ended: true };
  let stop = start + 1;
  while (bare[stop]?.startsWith("/")) stop += 1;
  return { start, stop, ended: false };
}

/** Adds `line` to tmb's section of the exclude file, unless the file holds it anywhere already; true when added. */
export function addExcludeLine(file: string, line: string): boolean {
  const lines = readLines(file);
  if (lines.some((each) => each.replace(/\r$/, "") === line)) return false;
  const section = sectionOf(lines);
  mkdirSync(path.dirname(file), { recursive: true });
  if (section === null) {
    const text = lines.join("\n");
    writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${SECTION_START}\n${line}\n${SECTION_END}\n`);
  } else {
    lines.splice(section.stop, 0, line);
    writeFileSync(file, lines.join("\n"));
  }
  return true;
}

/** Takes `line` out of tmb's section of the exclude file, and the section with its last line; true when it was there. */
export function removeExcludeLine(file: string, line: string): boolean {
  const lines = readLines(file);
  const section = sectionOf(lines);
  if (section === null) return false;
  const { start, stop, ended } = section;
  const inside = lines.slice(start + 1, stop);
  const kept = inside.filter((each) => each.replace(/\r$/, "") !== line);
  if (kept.length === inside.length) return false;
  if (kept.every((each) => each.trim() === "")) lines.splice(start, stop - start + (ended ? 1 : 0));
  else lines.splice(start + 1, inside.length, ...kept);
  writeFileSync(file, lines.join("\n"));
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

/** Takes the line of each target out of tmb's section of `.git/info/exclude`, leaving every other line; returns how many it took out. A project in no git work tree has none. */
export function releaseFromGit(projectDir: string, targets: readonly GitTarget[]): number {
  if (targets.length === 0 || !inWorkTree(projectDir)) return 0;
  const file = excludeFileOf(projectDir);
  return targets.filter((target) => removeExcludeLine(file, excludeLineOf(projectDir, target))).length;
}

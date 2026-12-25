// Projects the tests build: files written into a folder and committed as the test author.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { git } from "./git.ts";
import { copyMade } from "./made-once.ts";
import { TEST_AUTHOR } from "./values.ts";

/** The `.gitignore` line a project may hold to keep tmb's record out of git: older tmb versions wrote it, and a test uses it to keep the record from dirtying a folder. */
export const RECORD_IGNORE = ".tmb/\n";

/** Writes each file under `dir`, making its folders. */
export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
}

/** Writes the files, commits everything in `dir` and returns the new commit. */
export function commitFiles(dir: string, files: Record<string, string>, message = "first"): string {
  writeFiles(dir, files);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** Writes `text` to `file`, making its folder. */
export function writeText(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** Writes `text` to `file` under `dir`, commits that file alone and returns the new commit. */
export function commitOne(dir: string, file: string, text: string): string {
  writeFileSync(path.join(dir, file), text);
  git(dir, "add", file);
  git(dir, "commit", "-q", "-m", `write ${file}`);
  return git(dir, "rev-parse", "HEAD");
}

/**
 * Makes `dir` a repo with git's background maintenance off, also for the git calls tmb makes in it: it
 * writes and removes files in `.git/objects` after a commit has returned, while a test copies or removes the repo.
 */
function initRepo(dir: string, ...options: string[]): void {
  git(dir, "init", "-q", ...options);
  git(dir, "config", "maintenance.auto", "false");
}

/** A new repo with no commit in a new folder `name` under `root`; returns its path. */
export function newRepoIn(root: string, name: string): string {
  const dir = path.join(root, name);
  mkdirSync(dir);
  initRepo(dir);
  return dir;
}

/** Overwrites the record of `project` with text that is no database, its WAL files removed. */
export function breakRecord(project: string): void {
  const dbFile = path.join(project, ".tmb", "trajectory.db");
  for (const suffix of ["-wal", "-shm"]) rmSync(dbFile + suffix, { force: true });
  writeFileSync(dbFile, "this is not a database, only text long enough to look like a header");
}

/** The config of a repo whose commits tmb makes itself, which a CI runner gives no global identity. */
export const OWN_IDENTITY = { "user.name": TEST_AUTHOR.name, "user.email": TEST_AUTHOR.email };

/**
 * A new repo in `dir` on `branch`, with the files as its first commit and `config` set in it; returns
 * that commit. A missing or empty `dir` gets a copy of the repo made once for these arguments, so
 * the same arguments give the same commit id.
 */
export function gitRepo(dir: string, files: Record<string, string>, branch = "main", config: Record<string, string> = {}): string {
  const make = (folder: string): string => {
    initRepo(folder, "-b", branch);
    for (const [key, value] of Object.entries(config)) git(folder, "config", key, value);
    return commitFiles(folder, files);
  };
  if (existsSync(dir) && readdirSync(dir).length > 0) return make(dir);
  mkdirSync(dir, { recursive: true });
  return copyMade(JSON.stringify(["repo", branch, files, config]), dir, make);
}

/** A new repo in `dir` on `branch`, with no commit yet, copied as gitRepo's is. */
export function emptyRepo(dir: string, branch = "main"): void {
  mkdirSync(dir, { recursive: true });
  copyMade(JSON.stringify(["empty repo", branch]), dir, (folder) => initRepo(folder, "-b", branch));
}

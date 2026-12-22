// Where a project's record lives: one database file inside the project's folder, beside its config file.
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { isTestRun, PROJECT_DIR_NAME, runGit } from "../platform/index.ts";
import { type OpenResult, openStore, peekOpenTask } from "../record/index.ts";

const DB_FILE_NAME = "trajectory.db";
/** The project's settings, beside the record in the same folder (trustmybot/tmb#305). */
export const CONFIG_FILE_NAME = "config.toml";

export function projectDbPath(projectDir: string): string {
  return path.join(projectDir, PROJECT_DIR_NAME, DB_FILE_NAME);
}

function isFile(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

function isDirectory(dir: string): boolean {
  return statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

// The project folder is checked first: stat throws ENOTDIR on a path through a file of that name.
function holdsRecord(dir: string): boolean {
  return isDirectory(path.join(dir, PROJECT_DIR_NAME)) && isFile(projectDbPath(dir));
}

/** The nearest of `from` and its parents that holds a record, or null. */
function recordAtOrAbove(from: string): string | null {
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (holdsRecord(dir)) return dir;
    if (path.dirname(dir) === dir) return null;
  }
}

/**
 * The main checkout of the linked worktree `from` is in, or null when it is in none. Git is asked
 * only where the nearest `.git` is a file, as in a linked worktree; a main checkout's is a folder.
 * A submodule's `.git` is a file too, and its common folder is no `.git`, so it gives null.
 */
function mainCheckoutOf(from: string): string | null {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const dotGit = statSync(path.join(dir, ".git"), { throwIfNoEntry: false });
    if (dotGit !== undefined) {
      if (!dotGit.isFile()) return null;
      const common = runGit(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
      return common.ok && path.basename(common.stdout) === ".git" ? path.dirname(common.stdout) : null;
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/** A project reached from a linked worktree outside its folder: the worktree's main checkout and the project folder. */
export type WorktreeProject = { mainCheckout: string; projectDir: string };

/**
 * The project a linked worktree uses when neither `start` nor a folder above it holds a record: the
 * one at or above the worktree's main checkout, so a repo in a workspace finds the workspace's.
 * Null when there is none, when a record is at or above `start`, or in a test run.
 */
export function worktreeProjectOf(start: string): WorktreeProject | null {
  const from = path.resolve(start);
  if (isTestRun() || recordAtOrAbove(from) !== null) return null;
  return projectOfMainCheckout(from);
}

function projectOfMainCheckout(from: string): WorktreeProject | null {
  const mainCheckout = mainCheckoutOf(from);
  const projectDir = mainCheckout === null ? null : recordAtOrAbove(mainCheckout);
  return mainCheckout === null || projectDir === null ? null : { mainCheckout, projectDir };
}

/**
 * The project a folder belongs to: the nearest of it and its parents that holds a record,
 * so a session that moved into a subfolder still finds it. A stray project folder with no
 * database in it is passed over. With none found, a linked worktree belongs to the project of its
 * main checkout; any other folder is its own, and has no record. In a test run (TMB_TEST=1) only
 * the folder itself is looked at, so a test's folder inside a real project never reaches that
 * project's record.
 */
export function projectRootOf(start: string): string {
  const from = path.resolve(start);
  if (isTestRun()) return from;
  return recordAtOrAbove(from) ?? projectOfMainCheckout(from)?.projectDir ?? from;
}

/** Opens the project's record; with `create`, makes the folder and the database when missing. */
export function openProjectStore(projectDir: string, options: { create: boolean }): OpenResult {
  const dbPath = projectDbPath(projectDir);
  if (options.create) mkdirSync(path.dirname(dbPath), { recursive: true });
  return openStore(dbPath, options);
}

/**
 * Whether the project has an open task, asked without opening its record for use: the record is
 * neither made nor upgraded. False with no record; null when the record cannot say.
 */
export function projectHasOpenTask(projectDir: string): boolean | null {
  return peekOpenTask(projectDbPath(projectDir));
}

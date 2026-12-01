// Where a project's record lives: one database file inside the project's folder, beside its config file.
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { isTestRun, PROJECT_DIR_NAME } from "../platform/index.ts";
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

/**
 * The project a folder belongs to: the nearest of it and its parents that holds a record,
 * so a session that moved into a subfolder still finds it. A stray project folder with no
 * database in it is passed over. With none found, the folder itself, which has no record.
 * In a test run (TMB_TEST=1) only the folder itself is looked at, so a test's folder inside a
 * real project never reaches that project's record.
 */
export function projectRootOf(start: string): string {
  const from = path.resolve(start);
  if (isTestRun()) return from;
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (holdsRecord(dir)) return dir;
    if (path.dirname(dir) === dir) return from;
  }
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

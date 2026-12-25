// The project a command names by its home folder: remove and purge name it, and the user-only gate
// checks the name before it asks, so neither acts on a project the user did not mean.
import { existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME, projectDbPath, projectRootOf } from "../../engine/index.ts";

/** True for a folder's bare name, as `backend`: not `.`, `..` or a path. */
export function isFolderName(given: string): boolean {
  return given !== "" && given !== "." && given !== ".." && !/[\\/]/.test(given);
}

/** The project `cwd` is in, or null outside any: the nearest folder at or above it holding a record. */
export function projectAt(cwd: string): string | null {
  const root = projectRootOf(cwd);
  return existsSync(projectDbPath(root)) ? root : null;
}

/**
 * The home folder of the project `cwd` is in, when `name` is that folder's name; remove and purge
 * name it, so neither acts on a project the user did not mean.
 */
export function projectHome(cwd: string, name: string): { ok: true; dir: string } | { ok: false; reason: string } {
  const home = projectAt(cwd);
  if (home === null) return { ok: false, reason: `${path.resolve(cwd)} is in no tmb project: no record (${PROJECT_DIR_NAME}/) is in it or a folder above it. Run it inside the project.` };
  if (path.basename(home) !== name) return { ok: false, reason: `the project here is ${home}, whose home folder is named ${path.basename(home)}, not ${name}; nothing was done.` };
  return { ok: true, dir: home };
}

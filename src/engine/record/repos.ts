// Repos: one row per repo tmb works in, so records that belong to a repo name it by foreign key.
// A row's path is the repo's name in the workspace; the project folder itself is `.`.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";

/** The `repos.path` of the project folder itself. */
export const PROJECT_FOLDER_PATH = ".";

/** The repo row for a path inside the project, `.` for the project folder itself; made on first use. */
export function repoIdOfPath(log: EventLog, actor: Actor, path: string): string {
  const row = log.db.query("SELECT id FROM repos WHERE path = ?").get(path) as { id: string } | null;
  return row?.id ?? log.create(actor, "repo", { path });
}

/** The repo row for a repo named as tools name it: by its name in the workspace, or null for the project folder. */
export function repoIdOfName(log: EventLog, actor: Actor, name: string | null): string {
  return repoIdOfPath(log, actor, name ?? PROJECT_FOLDER_PATH);
}

/** The repo row for a repo named as tools name it, null for the project folder; null when the record holds no such row, and none is made. */
export function findRepoIdOfName(log: EventLog, name: string | null): string | null {
  const row = log.db.query("SELECT id FROM repos WHERE path = ?").get(name ?? PROJECT_FOLDER_PATH) as { id: string } | null;
  return row?.id ?? null;
}

/** The repo row for a repo a setting change or an import names, null when it names none: no row is made then. */
export function repoIdOfNamed(log: EventLog, actor: Actor, name: string | null): string | null {
  return name === null ? null : repoIdOfPath(log, actor, name);
}

/** The SQL that reads a setting change or an import with `repo`, the path its repo_id points at, NULL when it names none. */
export function selectWithRepoPath(table: "setting_changes" | "imports"): string {
  return `SELECT ${table}.*, repos.path AS repo FROM ${table} LEFT JOIN repos ON repos.id = ${table}.repo_id`;
}

/**
 * The SQL that reads a row of `table` with its repo named as tools name it, `repo`: its workspace
 * name, or NULL for the project folder; `extra` adds further columns read with it.
 */
export function selectWithRepoName(table: "tasks" | "features", extra?: string): string {
  return `SELECT ${table}.*, nullif(repos.path, '${PROJECT_FOLDER_PATH}') AS repo${extra === undefined ? "" : `, ${extra}`} FROM ${table} LEFT JOIN repos ON repos.id = ${table}.repo_id`;
}

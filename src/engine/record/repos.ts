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

/**
 * Records `rootCommit` on the repo row of a repo named as tools name it, made when it has none, while the row
 * holds no root commit yet; a row that holds one keeps it. Returns the row's id.
 */
export function recordRepoRoot(log: EventLog, actor: Actor, name: string | null, rootCommit: string | null): string {
  const id = repoIdOfName(log, actor, name);
  if (rootCommit === null) return id;
  const row = log.db.query("SELECT root_commit FROM repos WHERE id = ?").get(id) as { root_commit: string | null };
  if (row.root_commit === null) log.update(actor, "repo", id, { root_commit: rootCommit });
  return id;
}

/** The root commit the repo row of a repo named as tools name it holds; null when it holds none, or the record holds no such row. */
export function repoRootOfName(log: EventLog, name: string | null): string | null {
  const row = log.db.query("SELECT root_commit FROM repos WHERE path = ?").get(name ?? PROJECT_FOLDER_PATH) as { root_commit: string | null } | null;
  return row?.root_commit ?? null;
}

/**
 * Moves a workspace repo's row to its new name, so every record that names the row by id follows it. Refuses
 * when the record holds no row named `from`, or already holds one named `to`. Returns the row's id.
 */
export function renameRepoRow(log: EventLog, actor: Actor, from: string, to: string): string {
  const id = findRepoIdOfName(log, from);
  if (id === null) throw new Error(`the record holds no repo ${JSON.stringify(from)} to rename`);
  if (findRepoIdOfName(log, to) !== null) throw new Error(`the record already holds a repo ${JSON.stringify(to)}, so ${JSON.stringify(from)} cannot take its name`);
  log.update(actor, "repo", id, { path: to });
  return id;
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
export function selectWithRepoName(table: "tasks" | "features" | "milestones", extra?: string): string {
  return `SELECT ${table}.*, nullif(repos.path, '${PROJECT_FOLDER_PATH}') AS repo${extra === undefined ? "" : `, ${extra}`} FROM ${table} LEFT JOIN repos ON repos.id = ${table}.repo_id`;
}

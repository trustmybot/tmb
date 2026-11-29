// Schema version 18: features and tasks name their repo by `repo_id`, a foreign key to `repos`,
// in place of the path in their `repo` column, NULL for the project folder (trustmybot/tmb#466).
// Each repo path a row names gets its `repos` row, made by a `repo` event when it has none, and
// each feature and task gets an updated event that sets its `repo_id`, so a rebuild from events
// gives the same rows. Nothing here reads today's projection code, so a later change to a table
// never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const UPGRADE_ACTOR = JSON.stringify({ kind: "tmb", source: "upgrade" });
/** The path of the project folder's own `repos` row, as at version 18. */
const PROJECT_FOLDER_PATH = ".";

const ADD_SQL = `
ALTER TABLE features ADD COLUMN repo_id TEXT REFERENCES repos(id);
ALTER TABLE tasks ADD COLUMN repo_id TEXT REFERENCES repos(id);
`;

const DROP_SQL = `
ALTER TABLE features DROP COLUMN repo;
ALTER TABLE tasks DROP COLUMN repo;
`;

type Row = { id: string; path: string; updated_at: string };

/** Points every feature and task at its repo's row, then drops the `repo` column. */
export function upgradeRepoId(db: Database): void {
  db.run(ADD_SQL);
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const event = (kind: string, recordId: string, type: "created" | "updated", data: Record<string, unknown>, at: string): void => {
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, ?, ?, ?, ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, kind, recordId, type, JSON.stringify(data), at);
  };

  const repoIds = new Map<string, string>();
  const repoIdOf = (path: string, at: string): string => {
    const known = repoIds.get(path) ?? (db.query("SELECT id FROM repos WHERE path = ?").get(path) as { id: string } | null)?.id;
    if (known !== undefined) {
      repoIds.set(path, known);
      return known;
    }
    const id = newId(lastEvent);
    event("repo", id, "created", { path }, at);
    db.query("INSERT INTO repos (id, path, created_by, created_at) VALUES (?, ?, ?, ?)").run(id, path, UPGRADE_ACTOR, at);
    repoIds.set(path, id);
    return id;
  };

  for (const [kind, table] of [["feature", "features"], ["task", "tasks"]] as const) {
    const rows = db.query(`SELECT id, coalesce(repo, '${PROJECT_FOLDER_PATH}') AS path, updated_at FROM ${table} ORDER BY id`).all() as Row[];
    for (const row of rows) {
      const repoId = repoIdOf(row.path, row.updated_at);
      // Stamped at the row's own last change, so the upgrade leaves its updated_at as it was.
      event(kind, row.id, "updated", { repo_id: repoId }, row.updated_at);
      db.query(`UPDATE ${table} SET repo_id = ? WHERE id = ?`).run(repoId, row.id);
    }
  }
  db.run(DROP_SQL);
}

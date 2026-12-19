// Schema version 39: every issue, task and feature branch names its repo, so `repo_id` of `issues`,
// `tasks` and `features` becomes NOT NULL (the Human: "issue, task, and etc all should have a repo FK").
// A row that names none gets the project folder's `repos` row, path `.`, made by a `repo` event when
// the record holds none. Each row filled gets one updated event that sets its `repo_id`, stamped at its
// own last change so its updated_at stays as it was, and a rebuild from events gives the same rows: an
// older created event that sets no `repo_id` leaves the column's default, empty, until that event sets
// it, which the column's deferred foreign key allows inside the rebuild's transaction. Every write since
// names a repo, so the default never outlives a transaction.
//
// SQLite cannot add NOT NULL to a column, so each table is rebuilt by the 12-step procedure of its docs
// (https://www.sqlite.org/lang_altertable.html#otheralter): a copy made from the table's own stored
// CREATE statement with only the repo_id column changed, every row copied by id, the old table dropped,
// the copy renamed, and the table's indexes made again from their stored statements. The upgrade runs
// with foreign keys off and checks every link before it commits. Nothing here reads today's projection
// code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const UPGRADE_ACTOR = JSON.stringify({ kind: "tmb", source: "upgrade" });
/** The path of the project folder's own `repos` row, as at version 39. */
const PROJECT_FOLDER_PATH = ".";
/** The column as versions 18 and 26 added it, and as it is from version 39 on. */
const NULLABLE_COLUMN = "repo_id TEXT REFERENCES repos(id)";
const REQUIRED_COLUMN = "repo_id TEXT NOT NULL DEFAULT '' REFERENCES repos(id) DEFERRABLE INITIALLY DEFERRED";

const TABLES = [
  ["issue", "issues"],
  ["task", "tasks"],
  ["feature", "features"],
] as const;

type Row = { id: string; updated_at: string };

/** Gives every issue, task and feature branch that names no repo the project folder's, then makes the column NOT NULL. */
export function upgradeRepoRequired(db: Database): void {
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const event = (kind: string, recordId: string, type: "created" | "updated", data: Record<string, unknown>, at: string): void => {
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, ?, ?, ?, ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, kind, recordId, type, JSON.stringify(data), at);
  };

  let folderRepo: string | undefined;
  const projectFolderRepo = (at: string): string => {
    folderRepo ??= (db.query("SELECT id FROM repos WHERE path = ?").get(PROJECT_FOLDER_PATH) as { id: string } | null)?.id;
    if (folderRepo !== undefined) return folderRepo;
    const id = newId(lastEvent);
    event("repo", id, "created", { path: PROJECT_FOLDER_PATH }, at);
    db.query("INSERT INTO repos (id, path, created_by, created_at) VALUES (?, ?, ?, ?)").run(id, PROJECT_FOLDER_PATH, UPGRADE_ACTOR, at);
    folderRepo = id;
    return id;
  };

  for (const [kind, table] of TABLES) {
    const rows = db.query(`SELECT id, updated_at FROM ${table} WHERE repo_id IS NULL ORDER BY id`).all() as Row[];
    for (const row of rows) {
      const repoId = projectFolderRepo(row.updated_at);
      event(kind, row.id, "updated", { repo_id: repoId }, row.updated_at);
      db.query(`UPDATE ${table} SET repo_id = ? WHERE id = ?`).run(repoId, row.id);
    }
  }

  for (const [, table] of TABLES) requireRepo(db, table);
}

/** Rebuilds `table` with its repo_id NOT NULL, keeping every column, constraint, row and index. */
function requireRepo(db: Database, table: string): void {
  const { sql } = db.query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string };
  if (sql.split(NULLABLE_COLUMN).length !== 2) throw new Error(`the upgrade to schema version 39 expects ${table} to declare "${NULLABLE_COLUMN}" once`);
  const copy = `${table}_v39`;
  const created = sql.replace(/^CREATE TABLE ("?)\w+\1/, `CREATE TABLE ${copy}`).replace(NULLABLE_COLUMN, REQUIRED_COLUMN);
  const others = (db.query("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = ? AND sql IS NOT NULL ORDER BY rowid").all(table) as { sql: string }[]).map(
    (row) => row.sql,
  );
  db.run(created);
  db.run(`INSERT INTO ${copy} SELECT * FROM ${table} ORDER BY id`);
  db.run(`DROP TABLE ${table}`);
  db.run(`ALTER TABLE ${copy} RENAME TO ${table}`);
  for (const statement of others) db.run(statement);
}

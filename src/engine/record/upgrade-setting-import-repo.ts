// Schema version 19: setting changes and imports name their repo by `repo_id`, a foreign key to
// `repos`, in place of the name in their `repo` column; NULL stays NULL, a change or an import of
// no one repo (trustmybot/tmb#466). Each name a row holds gets its `repos` row, made by a `repo`
// event when it has none, and each row gets an updated event that sets its `repo_id`, so a
// rebuild from events gives the same rows. Nothing here reads today's projection code, so a later
// change to a table never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const UPGRADE_ACTOR = JSON.stringify({ kind: "tmb", source: "upgrade" });

const ADD_SQL = `
ALTER TABLE setting_changes ADD COLUMN repo_id TEXT REFERENCES repos(id);
ALTER TABLE imports ADD COLUMN repo_id TEXT REFERENCES repos(id);
`;

// The index on (key, repo, id) names the column, so it goes first and comes back on repo_id.
const DROP_SQL = `
DROP INDEX idx_setting_changes_key;
ALTER TABLE setting_changes DROP COLUMN repo;
CREATE INDEX idx_setting_changes_key ON setting_changes(key, repo_id, id);
ALTER TABLE imports DROP COLUMN repo;
`;

type Row = { id: string; repo: string; created_at: string };

/** Points every setting change and import that names a repo at its repo's row, then drops the `repo` column. */
export function upgradeSettingImportRepo(db: Database): void {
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

  for (const [kind, table] of [["setting_change", "setting_changes"], ["import", "imports"]] as const) {
    const rows = db.query(`SELECT id, repo, created_at FROM ${table} WHERE repo IS NOT NULL ORDER BY id`).all() as Row[];
    for (const row of rows) {
      const repoId = repoIdOf(row.repo, row.created_at);
      // Stamped at the row's own time: these rows have no last-changed time to keep.
      event(kind, row.id, "updated", { repo_id: repoId }, row.created_at);
      db.query(`UPDATE ${table} SET repo_id = ? WHERE id = ?`).run(repoId, row.id);
    }
  }
  db.run(DROP_SQL);
}

// Schema version 29 (trustmybot/tmb#468): an `extensions` table, one row per thing a project adds to
// its team (a created agent, a project skill, a tool server or a host plugin), and a run names the
// created agent that ran it in `extension_id`. The table starts empty: nothing was installed through
// the record before, and a row made up now would be a false one. `runs.extension_id` is nullable and
// stays NULL on older runs for the same reason. One (kind, name, source) has one row, a NULL source
// included: SQLite treats NULLs as distinct in a UNIQUE, so the unique index reads a NULL source as
// ''. No row changes, so no event is written, and a rebuild from events gives the same rows. Nothing
// here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const EXTENSIONS_SQL = `
CREATE TABLE extensions (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  name        TEXT NOT NULL CHECK (length(trim(name)) > 0),
  source      TEXT CHECK (source IS NULL OR length(trim(source)) > 0),
  state       TEXT NOT NULL,
  attachments TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments) AND json_type(attachments) = 'array'),
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_extensions_identity ON extensions(kind, name, COALESCE(source, ''));
ALTER TABLE runs ADD COLUMN extension_id TEXT REFERENCES extensions(id);
CREATE INDEX idx_runs_extension ON runs(extension_id, id);
`;

/** Adds the `extensions` table and `runs.extension_id` of v29; older runs keep NULL in it. */
export function upgradeExtensions(db: Database): void {
  db.run(EXTENSIONS_SQL);
}

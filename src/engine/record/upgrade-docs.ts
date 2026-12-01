// Schema version 27 (trustmybot/tmb#302): a `docs` table, one row per design document of a repo,
// and a task names the doc it implements in `doc_id`. The table starts empty, so the search index
// gains no row here; a rebuild indexes each doc from its events. `tasks.doc_id` is nullable and stays
// NULL on older tasks: no task named a doc before, and a doc made up now would be a false one. No row
// changes, so no event is written, and a rebuild from events gives the same rows. Nothing here reads
// today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const DOCS_SQL = `
CREATE TABLE docs (
  id         TEXT PRIMARY KEY,
  repo_id    TEXT NOT NULL REFERENCES repos(id),
  location   TEXT NOT NULL CHECK (length(trim(location)) > 0),
  body       TEXT,
  title      TEXT NOT NULL CHECK (length(trim(title)) > 0),
  purpose    TEXT NOT NULL CHECK (length(trim(purpose)) > 0),
  state      TEXT NOT NULL DEFAULT 'current',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (repo_id, location)
);
ALTER TABLE tasks ADD COLUMN doc_id TEXT REFERENCES docs(id);
CREATE INDEX idx_tasks_doc ON tasks(doc_id, id);
`;

/** Adds the `docs` table and `tasks.doc_id` of v27; older tasks keep NULL in it. */
export function upgradeDocs(db: Database): void {
  db.run(DOCS_SQL);
}

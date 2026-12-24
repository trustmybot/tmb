// Schema version 55: a `labels` table, one row per label of a repo by its name, with its color and description,
// empty until the syncer reads a label on an item. No list forgets where it was read to, so the upgrade costs no
// request: the rows come as items change, and at the latest with the next weekly full pass.
import type { Database } from "bun:sqlite";

const VERSION_55_SQL = `
CREATE TABLE labels (
  id                TEXT PRIMARY KEY,
  repo_id           TEXT NOT NULL REFERENCES repos(id),
  name              TEXT NOT NULL,
  color             TEXT NOT NULL,
  description       TEXT,
  remote            TEXT REFERENCES remotes(id),
  remote_id         TEXT,
  remote_updated_at TEXT,
  remote_gone_at    TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_labels_name ON labels(repo_id, name);
`;

/** Adds the table. */
export function upgradeLabels(db: Database): void {
  db.run(VERSION_55_SQL);
}

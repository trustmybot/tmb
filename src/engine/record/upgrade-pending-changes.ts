// Schema version 67: a `pending_changes` table, one row per field of a mirrored issue that the Human changed and the remote did not
// take yet, or takes only once the Human answers, and a `remote_guards` table, the values of an issue that nothing writes on the remote
// without the Human's answer. Both start empty: an older tmb refused such a change and kept nothing of it.
// No row changes, so no event is written. Nothing here reads today's projection code or lists, so a later change to either never
// changes this step.
import type { Database } from "bun:sqlite";

const PENDING_CHANGES_SQL = `
CREATE TABLE pending_changes (
  id                TEXT PRIMARY KEY,
  issue_id          TEXT NOT NULL REFERENCES issues(id),
  field             TEXT NOT NULL,
  value             TEXT NOT NULL CHECK (json_valid(value)),
  base              TEXT CHECK (base IS NULL OR json_valid(base)),
  base_updated_at   TEXT,
  asked_at          TEXT NOT NULL,
  state             TEXT NOT NULL,
  why               TEXT,
  theirs            TEXT CHECK (theirs IS NULL OR json_valid(theirs)),
  theirs_changed_at TEXT,
  theirs_changed_by TEXT,
  token             TEXT,
  sending_until     TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_pending_changes_live ON pending_changes(issue_id, field) WHERE state IN ('waiting', 'conflict');
CREATE INDEX idx_pending_changes_issue ON pending_changes(issue_id, id);
CREATE TABLE remote_guards (
  issue_id TEXT NOT NULL REFERENCES issues(id) DEFERRABLE INITIALLY DEFERRED,
  field    TEXT NOT NULL,
  set_at   TEXT NOT NULL,
  sent     INTEGER NOT NULL CHECK (sent IN (0, 1)),
  read     INTEGER NOT NULL CHECK (read IN (0, 1)),
  PRIMARY KEY (issue_id, field)
);
`;

/** Adds the `pending_changes` and `remote_guards` tables, empty. */
export function upgradePendingChanges(db: Database): void {
  db.run(PENDING_CHANGES_SQL);
}

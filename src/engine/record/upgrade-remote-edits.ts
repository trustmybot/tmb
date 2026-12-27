// The schema step that adds the `remote_edits` table: one row per edit found on the remote of a text of the user's, a title, a body or
// a comment, that is not taken into the record before it is known who made it.
// It starts empty, so no row changes and no event is written. Nothing here reads today's projection code or lists, so a later change
// to either never changes this step.
import type { Database } from "bun:sqlite";

const REMOTE_EDITS_SQL = `
CREATE TABLE remote_edits (
  id                TEXT PRIMARY KEY,
  issue_id          TEXT REFERENCES issues(id),
  comment_id        TEXT REFERENCES comments(id),
  field             TEXT NOT NULL,
  theirs            TEXT NOT NULL,
  decided_by        TEXT,
  agent_family      TEXT,
  editors           TEXT CHECK (editors IS NULL OR json_valid(editors)),
  sure              INTEGER CHECK (sure IS NULL OR sure IN (0, 1)),
  token             TEXT NOT NULL,
  state             TEXT NOT NULL,
  why               TEXT,
  refused           INTEGER CHECK (refused IS NULL OR refused IN (0, 1)),
  sending_until     TEXT,
  remote_updated_at TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  CHECK ((issue_id IS NULL) <> (comment_id IS NULL)),
  CHECK ((editors IS NULL) = (sure IS NULL))
);
CREATE UNIQUE INDEX idx_remote_edits_issue ON remote_edits(issue_id, field) WHERE issue_id IS NOT NULL AND state IN ('checking', 'open', 'kept');
CREATE UNIQUE INDEX idx_remote_edits_comment ON remote_edits(comment_id, field) WHERE comment_id IS NOT NULL AND state IN ('checking', 'open', 'kept');
`;

/** Adds the `remote_edits` table, empty. */
export function upgradeRemoteEdits(db: Database): void {
  db.run(REMOTE_EDITS_SQL);
}

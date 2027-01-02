// Schema version 85: a `decision_links` table, one row per link from a decision or a note to what it concerns. It starts empty on an
// upgraded record: what older decisions say of one another in their text is never read as a link. No row changes, so no event is
// written. A removed link keeps its row with `removed_at` set. `target_id` is a row of the table `target_kind` names, so it has no
// foreign key; the engine checks it. Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const DECISION_LINKS_SQL = `
CREATE TABLE decision_links (
  id          TEXT PRIMARY KEY,
  comment_id  TEXT NOT NULL REFERENCES comments(id),
  kind        TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  reason      TEXT NOT NULL,
  removed_at  TEXT,
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (comment_id, kind, target_id),
  CHECK (comment_id <> target_id)
);
CREATE INDEX idx_decision_links_target ON decision_links(target_id, id);
`;

/** Adds the empty `decision_links` table. */
export function upgradeDecisionLinks(db: Database): void {
  db.run(DECISION_LINKS_SQL);
}

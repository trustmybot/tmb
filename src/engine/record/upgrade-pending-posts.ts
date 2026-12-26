// The schema step that adds the `pending_posts` table: one row per local issue, note or decision that is to be posted on the remote.
// It starts empty: nothing written before the setting named its kind is ever posted.
// No row changes, so no event is written. Nothing here reads today's projection code or lists, so a later change to either never
// changes this step.
import type { Database } from "bun:sqlite";

const PENDING_POSTS_SQL = `
CREATE TABLE pending_posts (
  id            TEXT PRIMARY KEY,
  issue_id      TEXT REFERENCES issues(id),
  comment_id    TEXT REFERENCES comments(id),
  state         TEXT NOT NULL,
  why           TEXT,
  asked_at      TEXT NOT NULL,
  sending_until TEXT,
  sent          TEXT CHECK (sent IS NULL OR json_valid(sent)),
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  CHECK ((issue_id IS NULL) <> (comment_id IS NULL))
);
CREATE UNIQUE INDEX idx_pending_posts_issue ON pending_posts(issue_id) WHERE issue_id IS NOT NULL AND state IN ('waiting', 'sending', 'refused');
CREATE UNIQUE INDEX idx_pending_posts_comment ON pending_posts(comment_id) WHERE comment_id IS NOT NULL AND state IN ('waiting', 'sending', 'refused');
`;

/** Adds the `pending_posts` table, empty. */
export function upgradePendingPosts(db: Database): void {
  db.run(PENDING_POSTS_SQL);
}

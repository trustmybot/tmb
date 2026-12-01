// Schema version 26 (trustmybot/tmb#402): an issue has a priority and names the repo it belongs to,
// and one issue links to another as its parent, as blocking it, or as the issue it duplicates. Both
// new issue columns are nullable and stay NULL on older issues: tmb never set them, and a value made
// up now would be a false one. No row changes, so no event is written, and a rebuild from events gives
// the same rows. `issue_links` starts empty; a removed link keeps its row with `removed_at` set, so one
// pair of issues has at most one row of each kind. Nothing here reads today's projection code, so a
// later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const ISSUE_LINKS_SQL = `
ALTER TABLE issues ADD COLUMN priority TEXT;
ALTER TABLE issues ADD COLUMN repo_id TEXT REFERENCES repos(id);
CREATE INDEX idx_issues_repo ON issues(repo_id, id);
CREATE TABLE issue_links (
  id         TEXT PRIMARY KEY,
  issue_id   TEXT NOT NULL REFERENCES issues(id),
  kind       TEXT NOT NULL,
  target_id  TEXT NOT NULL REFERENCES issues(id),
  removed_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (issue_id, kind, target_id),
  CHECK (issue_id <> target_id)
);
CREATE INDEX idx_issue_links_target ON issue_links(target_id, id);
`;

/** Adds the issue columns and the `issue_links` table of v26; older issues keep NULL in each column. */
export function upgradeIssueLinks(db: Database): void {
  db.run(ISSUE_LINKS_SQL);
}

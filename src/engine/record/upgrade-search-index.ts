// Schema version 84: the full-text index `search` keeps no copy of the texts it indexes (trustmybot/tmb#1438). `search_entries` names each
// entry, the view `search_texts` gives an entry's title and body from the record's own tables, and FTS5 reads them there (external
// content). An entry keeps the key it had in the old index, as that key settles the order of two hits with the same score. The key is an
// INTEGER PRIMARY KEY, which VACUUM never changes. The step writes no event, as no projection row changes. Nothing here reads today's
// projection code, so a later change to it never changes this step. A later step that drops or renames a table or a column the view
// reads drops the view first and makes it again: else SQLite refuses the change or leaves the view broken, by how it was built.
import type { Database } from "bun:sqlite";

const ENTRIES_SQL = `
CREATE TABLE search_entries (
  entry       INTEGER PRIMARY KEY,
  record_kind TEXT NOT NULL,
  record_id   TEXT NOT NULL,
  issue_id    TEXT,
  UNIQUE (record_kind, record_id)
);
CREATE VIEW search_texts AS
SELECT e.entry, e.record_kind, e.record_id, e.issue_id,
       CASE e.record_kind WHEN 'issue' THEN issues.title WHEN 'task' THEN tasks.title WHEN 'doc' THEN docs.title ELSE '' END AS title,
       CASE e.record_kind WHEN 'issue' THEN issues.body WHEN 'comment' THEN comments.body WHEN 'task' THEN tasks.spec
                          WHEN 'doc' THEN docs.purpose || coalesce(char(10, 10) || docs.body, '')
                          ELSE pull_request_reviews.body END AS body
  FROM search_entries AS e
       LEFT JOIN issues ON e.record_kind = 'issue' AND issues.id = e.record_id
       LEFT JOIN comments ON e.record_kind = 'comment' AND comments.id = e.record_id
       LEFT JOIN tasks ON e.record_kind = 'task' AND tasks.id = e.record_id
       LEFT JOIN docs ON e.record_kind = 'doc' AND docs.id = e.record_id
       LEFT JOIN pull_request_reviews ON e.record_kind = 'pull_request_review' AND pull_request_reviews.id = e.record_id;
`;

/** Every record the index covers, with the issue each is on; a review gone from the remote is left out. */
const SEARCHED_SQL = `
SELECT 'issue' AS record_kind, id AS record_id, id AS issue_id FROM issues
UNION ALL SELECT 'comment', id, issue_id FROM comments
UNION ALL SELECT 'task', id, issue_id FROM tasks
UNION ALL SELECT 'doc', id, NULL FROM docs
UNION ALL SELECT 'pull_request_review', id, NULL FROM pull_request_reviews WHERE remote_gone_at IS NULL`;

const INDEX_SQL = `
DROP TABLE search;
CREATE VIRTUAL TABLE search USING fts5(
  record_kind UNINDEXED,
  record_id UNINDEXED,
  issue_id UNINDEXED,
  title,
  body,
  content = 'search_texts',
  content_rowid = 'entry',
  tokenize = 'porter unicode61 remove_diacritics 2'
);
INSERT INTO search (search) VALUES ('rebuild');
`;

/** Makes the entries, the view and the index over them, and drops the index that held the texts. */
export function upgradeSearchIndex(db: Database): void {
  db.run(ENTRIES_SQL);
  // First the entries the old index held, each under its key; then any record it lacked.
  db.run(`INSERT OR IGNORE INTO search_entries (entry, record_kind, record_id, issue_id)
          SELECT search.rowid, search.record_kind, search.record_id, search.issue_id FROM search
           WHERE (search.record_kind, search.record_id) IN (SELECT record_kind, record_id FROM (${SEARCHED_SQL})) ORDER BY search.rowid`);
  db.run(`INSERT OR IGNORE INTO search_entries (record_kind, record_id, issue_id) SELECT record_kind, record_id, issue_id FROM (${SEARCHED_SQL}) ORDER BY record_id`);
  db.run(INDEX_SQL);
}

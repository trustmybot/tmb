// Schema version 51: a mirrored issue, pull request, comment and milestone keeps the rest of what the
// remote's lists and the syncer's batched ask say of it. Every column is nullable: NULL means the remote gave
// none, or not read yet. A `pull_request_reviews` table, one row per review of a pull request, starts empty.
// No event is written. A pull request's title and branches were in its events only, so the three new
// columns start as those events left them, which is what a rebuild from the events gives; every other
// new column starts NULL. The next poll reads every list again to fill the held rows, so each list
// forgets its tag, its since-time and where a read cut short stopped, and those a full pass reads, when it was last read in full.
// Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const VERSION_51_SQL = `
ALTER TABLE issues ADD COLUMN remote_author TEXT;
ALTER TABLE issues ADD COLUMN author_association TEXT;
ALTER TABLE issues ADD COLUMN remote_closed_at TEXT;
ALTER TABLE issues ADD COLUMN locked INTEGER CHECK (locked IN (0, 1));
ALTER TABLE issues ADD COLUMN lock_reason TEXT;
ALTER TABLE issues ADD COLUMN reactions TEXT CHECK (reactions IS NULL OR json_valid(reactions));
ALTER TABLE issues ADD COLUMN sub_issues TEXT CHECK (sub_issues IS NULL OR json_valid(sub_issues));
ALTER TABLE issues ADD COLUMN pinned_comment INTEGER CHECK (pinned_comment IN (0, 1));
ALTER TABLE issues ADD COLUMN pinned INTEGER CHECK (pinned IN (0, 1));
ALTER TABLE issues ADD COLUMN linked_branches TEXT CHECK (linked_branches IS NULL OR json_valid(linked_branches));

ALTER TABLE pull_requests ADD COLUMN title TEXT;
ALTER TABLE pull_requests ADD COLUMN body TEXT;
ALTER TABLE pull_requests ADD COLUMN base_branch TEXT;
ALTER TABLE pull_requests ADD COLUMN head_branch TEXT;
ALTER TABLE pull_requests ADD COLUMN author_association TEXT;
ALTER TABLE pull_requests ADD COLUMN requested_reviewers TEXT CHECK (requested_reviewers IS NULL OR json_valid(requested_reviewers));
ALTER TABLE pull_requests ADD COLUMN requested_teams TEXT CHECK (requested_teams IS NULL OR json_valid(requested_teams));
ALTER TABLE pull_requests ADD COLUMN remote_closed_at TEXT;
ALTER TABLE pull_requests ADD COLUMN remote_merged_at TEXT;
ALTER TABLE pull_requests ADD COLUMN merge_commit TEXT;
ALTER TABLE pull_requests ADD COLUMN auto_merge TEXT;
ALTER TABLE pull_requests ADD COLUMN locked INTEGER CHECK (locked IN (0, 1));
ALTER TABLE pull_requests ADD COLUMN lock_reason TEXT;
ALTER TABLE pull_requests ADD COLUMN commit_count INTEGER;
ALTER TABLE pull_requests ADD COLUMN additions INTEGER;
ALTER TABLE pull_requests ADD COLUMN deletions INTEGER;
ALTER TABLE pull_requests ADD COLUMN changed_files INTEGER;
ALTER TABLE pull_requests ADD COLUMN mergeable TEXT;
ALTER TABLE pull_requests ADD COLUMN merge_state TEXT;
ALTER TABLE pull_requests ADD COLUMN in_merge_queue INTEGER CHECK (in_merge_queue IN (0, 1));
ALTER TABLE pull_requests ADD COLUMN merge_queue_position INTEGER;
ALTER TABLE pull_requests ADD COLUMN reactions TEXT CHECK (reactions IS NULL OR json_valid(reactions));
ALTER TABLE pull_requests ADD COLUMN reviews_cut INTEGER CHECK (reviews_cut IN (0, 1));
ALTER TABLE pull_requests ADD COLUMN review_threads_cut INTEGER CHECK (review_threads_cut IN (0, 1));

ALTER TABLE comments ADD COLUMN url TEXT;
ALTER TABLE comments ADD COLUMN review_comment INTEGER CHECK (review_comment IN (0, 1));
ALTER TABLE comments ADD COLUMN path TEXT;
ALTER TABLE comments ADD COLUMN line INTEGER;
ALTER TABLE comments ADD COLUMN start_line INTEGER;
ALTER TABLE comments ADD COLUMN side TEXT;
ALTER TABLE comments ADD COLUMN start_side TEXT;
ALTER TABLE comments ADD COLUMN reply_to TEXT;
ALTER TABLE comments ADD COLUMN remote_review_id TEXT;
ALTER TABLE comments ADD COLUMN commit_sha TEXT;
ALTER TABLE comments ADD COLUMN original_commit_sha TEXT;
ALTER TABLE comments ADD COLUMN diff_hunk TEXT;
ALTER TABLE comments ADD COLUMN subject_type TEXT;
ALTER TABLE comments ADD COLUMN reactions TEXT CHECK (reactions IS NULL OR json_valid(reactions));
ALTER TABLE comments ADD COLUMN pinned INTEGER CHECK (pinned IN (0, 1));
ALTER TABLE comments ADD COLUMN minimized INTEGER CHECK (minimized IN (0, 1));
ALTER TABLE comments ADD COLUMN minimized_reason TEXT;
ALTER TABLE comments ADD COLUMN thread_resolved INTEGER CHECK (thread_resolved IN (0, 1));
ALTER TABLE comments ADD COLUMN thread_resolved_by TEXT;
ALTER TABLE comments ADD COLUMN thread_outdated INTEGER CHECK (thread_outdated IN (0, 1));

ALTER TABLE milestones ADD COLUMN number INTEGER;
ALTER TABLE milestones ADD COLUMN url TEXT;
ALTER TABLE milestones ADD COLUMN open_issues INTEGER;
ALTER TABLE milestones ADD COLUMN closed_issues INTEGER;
ALTER TABLE milestones ADD COLUMN remote_closed_at TEXT;
ALTER TABLE milestones ADD COLUMN remote_created_at TEXT;

CREATE TABLE pull_request_reviews (
  id                 TEXT PRIMARY KEY,
  pull_request_id    TEXT NOT NULL REFERENCES pull_requests(id),
  remote_id          TEXT NOT NULL UNIQUE,
  state              TEXT NOT NULL,
  body               TEXT NOT NULL,
  remote_author      TEXT,
  author_association TEXT,
  commit_sha         TEXT,
  submitted_at       TEXT,
  url                TEXT,
  remote_gone_at     TEXT,
  created_by         TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX idx_pull_request_reviews_pull_request ON pull_request_reviews(pull_request_id, id);
`;

/** The last value the pull request's events gave `column`. */
const fromEvents = (column: string): string =>
  `${column} = (SELECT json_extract(events.data, '$.${column}') FROM events
    WHERE events.record_kind = 'pull_request' AND events.record_id = pull_requests.id AND json_type(events.data, '$.${column}') IS NOT NULL
    ORDER BY events.id DESC LIMIT 1)`;

/** Adds the columns and the table, and has the next poll read every list again. */
export function upgradeGithubFields(db: Database): void {
  db.run(VERSION_51_SQL);
  db.run(`UPDATE pull_requests SET ${["title", "base_branch", "head_branch"].map(fromEvents).join(", ")}`);
  db.run("UPDATE sync_state SET tag = NULL, since = NULL, resume = NULL WHERE list IN ('issues', 'pull_requests', 'comments', 'review_comments', 'milestones')");
  db.run("UPDATE sync_state SET full_pass_at = NULL WHERE list IN ('issues', 'pull_requests', 'milestones')");
}

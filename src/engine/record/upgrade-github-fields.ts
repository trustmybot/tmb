// Schema version 51: a mirrored issue, pull request, comment and milestone keeps the rest of what the
// remote's lists say of it. Every column is nullable: NULL means the remote gave none, or not read yet.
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

ALTER TABLE milestones ADD COLUMN number INTEGER;
ALTER TABLE milestones ADD COLUMN url TEXT;
ALTER TABLE milestones ADD COLUMN open_issues INTEGER;
ALTER TABLE milestones ADD COLUMN closed_issues INTEGER;
ALTER TABLE milestones ADD COLUMN remote_closed_at TEXT;
ALTER TABLE milestones ADD COLUMN remote_created_at TEXT;
`;

/** The last value the pull request's events gave `column`. */
const fromEvents = (column: string): string =>
  `${column} = (SELECT json_extract(events.data, '$.${column}') FROM events
    WHERE events.record_kind = 'pull_request' AND events.record_id = pull_requests.id AND json_type(events.data, '$.${column}') IS NOT NULL
    ORDER BY events.id DESC LIMIT 1)`;

/** Adds the columns, and has the next poll read every list again. */
export function upgradeGithubFields(db: Database): void {
  db.run(VERSION_51_SQL);
  db.run(`UPDATE pull_requests SET ${["title", "base_branch", "head_branch"].map(fromEvents).join(", ")}`);
  db.run("UPDATE sync_state SET tag = NULL, since = NULL, resume = NULL WHERE list IN ('issues', 'pull_requests', 'comments', 'review_comments', 'milestones')");
  db.run("UPDATE sync_state SET full_pass_at = NULL WHERE list IN ('issues', 'pull_requests', 'milestones')");
}

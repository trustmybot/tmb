// Schema version 32: two tables take the adopted words. `discussions` becomes `comments` (the word
// collided with GitHub Discussions; its kinds stay note, decision and comment) and `guard_decisions`
// becomes `gate_decisions` (its decisions stay asked, allow and deny). Their indexes are named after
// the new tables, and the word search's rows of a discussion name a comment. The record keeps its
// events as they are: the fold reads an old event's record kind by the new name (currentRecordKind in
// projections.ts), so a rebuild gives the rows this step leaves. The SQL is written out here, never
// read from today's schema, so a later change to the names never changes this step.
import type { Database } from "bun:sqlite";

const RENAME_SQL = `
ALTER TABLE discussions RENAME TO comments;
DROP INDEX idx_discussions_issue;
DROP INDEX idx_discussions_remote;
DROP INDEX idx_discussions_pull_request;
CREATE INDEX idx_comments_issue ON comments(issue_id, kind, id);
CREATE UNIQUE INDEX idx_comments_remote ON comments(remote, remote_id);
CREATE INDEX idx_comments_pull_request ON comments(pull_request_id, kind, id);
ALTER TABLE guard_decisions RENAME TO gate_decisions;
DROP INDEX idx_guard_decisions_session;
DROP INDEX idx_guard_decisions_run;
CREATE INDEX idx_gate_decisions_session ON gate_decisions(session_id, id);
CREATE INDEX idx_gate_decisions_run ON gate_decisions(run_id, id);
UPDATE search SET record_kind = 'comment' WHERE record_kind = 'discussion';
`;

/** Renames `discussions` to `comments` and `guard_decisions` to `gate_decisions`, with their indexes and search rows. */
export function upgradeTableNames(db: Database): void {
  db.run(RENAME_SQL);
}

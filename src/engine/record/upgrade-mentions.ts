// Schema version 59: a mirrored issue, pull request and comment, a comment on a line of a change included,
// says whether its text mentioned the project's account, in `mentioned` (trustmybot/tmb#952). Every row
// starts at 0, a local one for good: the step scans no old text, so a row held before it is marked only
// when the syncer next folds its item. No row changes, so no event is written. Nothing here reads today's
// projection code or lists, so a later change to either never changes this step.
import type { Database } from "bun:sqlite";

/** Adds `mentioned`, 0 on every row, to `issues`, `pull_requests` and `comments`. */
export function upgradeMentions(db: Database): void {
  for (const table of ["issues", "pull_requests", "comments"]) {
    db.run(`ALTER TABLE ${table} ADD COLUMN mentioned INTEGER NOT NULL DEFAULT 0 CHECK (mentioned IN (0, 1));`);
  }
}

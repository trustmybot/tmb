// Schema version 68: a feature branch keeps the ordinary review the planner last asked to open on it, `opened_review`,
// standard or deep. NULL on every older row: what was opened then was not kept.
// No row changes, so no event is written. Nothing here reads today's projection code or lists, so a later change to
// either never changes this step.
import type { Database } from "bun:sqlite";

/** Adds the nullable `opened_review` to `features`. */
export function upgradeOpenedReview(db: Database): void {
  db.run("ALTER TABLE features ADD COLUMN opened_review TEXT;");
}

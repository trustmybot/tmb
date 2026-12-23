// Schema version 50: a milestone keeps its due date in the nullable `milestones.due_on`, a day as
// YYYY-MM-DD; NULL means none. No row changes and no event is written: the next poll reads every
// mirrored milestone again and folds its date. For that the milestones list forgets when it was last
// read in full, and also its tag and since-time: another list's full pass counts for all of them, so
// with the tag kept an unchanged list would answer "not modified", and with the since-time kept a
// milestone unchanged since would be left out. Nothing here reads today's projection code, so a later
// change to a table never changes this step.
import type { Database } from "bun:sqlite";

const VERSION_50_SQL = "ALTER TABLE milestones ADD COLUMN due_on TEXT CHECK (due_on IS NULL OR due_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')";

/** Adds `milestones.due_on`, and has the next poll read every milestone again. */
export function upgradeMilestoneDueOn(db: Database): void {
  db.run(VERSION_50_SQL);
  db.run("UPDATE sync_state SET full_pass_at = NULL, tag = NULL, since = NULL WHERE list = 'milestones'");
}

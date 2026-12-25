// Schema version 66: a feature branch keeps the panel review the Human approved at one of its commits, `panel`: JSON of
// the commit it judges, the hosts in order, the Human's yes and when. NULL on every older row: no panel was opened then.
// No row changes, so no event is written. Nothing here reads today's projection code or lists, so a later change to
// either never changes this step.
import type { Database } from "bun:sqlite";

/** Adds the nullable `panel` to `features`. */
export function upgradePanel(db: Database): void {
  db.run("ALTER TABLE features ADD COLUMN panel TEXT;");
}

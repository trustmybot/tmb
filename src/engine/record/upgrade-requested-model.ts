// Schema version 41: a run keeps the model its start asked for in `requested_model`, apart from `model`,
// the one its stop's transcript resolved (an alias such as `sonnet` and the
// exact `claude-sonnet-5-5` are different facts). The column is NULL on every older run: its start's value
// was overwritten or never kept, and a value made up now would be a false one. No row changes, so no event
// is written. Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const VERSION_41_SQL = `ALTER TABLE runs ADD COLUMN requested_model TEXT CHECK (requested_model IS NULL OR length(trim(requested_model)) > 0);`;

/** Adds the nullable `runs.requested_model`. */
export function upgradeRequestedModel(db: Database): void {
  db.run(VERSION_41_SQL);
}

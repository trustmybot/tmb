// Schema version 65: a run and a session keep how they were billed, `billing`, and the word their host gives for
// the provider that served their model, `provider` (trustmybot/tmb#838). NULL on every older row: how a host was
// billed then is not known, and no old row is guessed from a later answer. No row changes, so no event is written.
// Nothing here reads today's projection code or lists, so a later change to either never changes this step.
import type { Database } from "bun:sqlite";

/** Adds the nullable `billing` and `provider` to `runs` and `sessions`. */
export function upgradeBilling(db: Database): void {
  for (const table of ["runs", "sessions"]) for (const column of ["billing", "provider"]) db.run(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT;`);
}

// Schema version 61: a run keeps what its host's own machine-readable output said of it in `host_report`, when
// tmb started that host itself (trustmybot/tmb#802). NULL on every older run, whose output tmb never read. No row
// changes, so no event is written. Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const VERSION_61_SQL = `ALTER TABLE runs ADD COLUMN host_report TEXT CHECK (host_report IS NULL OR json_valid(host_report));`;

/** Adds the nullable `runs.host_report`; a record from a build of the feature's branch, where this step was version 52, then 56 and then 60, has it already. */
export function upgradeHostReport(db: Database): void {
  if (db.query("SELECT 1 FROM pragma_table_info('runs') WHERE name = 'host_report'").get() !== null) return;
  db.run(VERSION_61_SQL);
}

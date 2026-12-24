// Schema version 52: a run keeps what its host's own machine-readable output said of it in `host_report`, when
// tmb started that host itself (trustmybot/tmb#802). NULL on every older run, whose output tmb never read. No row
// changes, so no event is written. Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const VERSION_52_SQL = `ALTER TABLE runs ADD COLUMN host_report TEXT CHECK (host_report IS NULL OR json_valid(host_report));`;

/** Adds the nullable `runs.host_report`. */
export function upgradeHostReport(db: Database): void {
  db.run(VERSION_52_SQL);
}

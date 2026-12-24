// Schema version 55: a session's updated event may set its `role`, once, when a main session claims a
// worker's or a reviewer's run (trustmybot/tmb#802). That changes no table or row: raising the version keeps
// an older tmb, whose fold refuses an updated event that sets nothing but `role`, from opening the record.
//
// Builds of that feature's branch had their own versions 51 and 52, this step and version 56's, before the
// base branch took those numbers for the attribution and the GitHub fields. A record such a build left never ran
// those two steps, so they run here where their columns are missing.
import type { Database } from "bun:sqlite";
import { upgradeAttribution } from "./upgrade-attribution.ts";
import { upgradeGithubFields } from "./upgrade-github-fields.ts";

const hasColumn = (db: Database, table: string, column: string): boolean =>
  db.query("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column) !== null;

/** Runs the steps to versions 51 and 52 on a record that holds the branch's own in their place; changes nothing on any other. */
export function upgradeSessionRole(db: Database): void {
  if (!hasColumn(db, "issues", "decided_by")) upgradeAttribution(db);
  if (!hasColumn(db, "issues", "remote_author")) upgradeGithubFields(db);
}

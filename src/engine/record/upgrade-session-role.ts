// Schema version 59: a session's updated event may set its `role`, once, when a main session claims a
// worker's or a reviewer's run (trustmybot/tmb#802). That changes no table or row: raising the version keeps
// an older tmb, whose fold refuses an updated event that sets nothing but `role`, from opening the record.
//
// Builds of that feature's branch had this step and version 60's under the base branch's numbers twice: first as
// 51 and 52, which the base branch gave to the attribution and the GitHub fields, then as 55 and 56, which it gave
// to the labels and the releases. A record such a build left never ran the base branch's steps of those numbers, so
// they run where their columns or tables are missing: before version 58, which reads them, and here.
import type { Database } from "bun:sqlite";
import { upgradeAccounts } from "./upgrade-accounts.ts";
import { upgradeAttribution } from "./upgrade-attribution.ts";
import { upgradeGithubFields } from "./upgrade-github-fields.ts";
import { upgradeLabels } from "./upgrade-labels.ts";
import { upgradeReleases } from "./upgrade-releases.ts";

const hasColumn = (db: Database, table: string, column: string): boolean =>
  db.query("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column) !== null;

/** Runs the steps to versions 51, 52, 55 and 56 on a record that holds the branch's own in their place; changes nothing on any other. */
export function upgradeSessionRole(db: Database): void {
  if (!hasColumn(db, "issues", "decided_by")) upgradeAttribution(db);
  if (!hasColumn(db, "issues", "remote_author")) upgradeGithubFields(db);
  if (!hasColumn(db, "labels", "id")) upgradeLabels(db);
  if (!hasColumn(db, "releases", "id")) upgradeReleases(db);
}

/** The step to version 58, after the steps a build of the feature's branch missed, whose columns and tables it reads. */
export function upgradeAccountsAfterMissedSteps(db: Database): void {
  upgradeSessionRole(db);
  upgradeAccounts(db);
}

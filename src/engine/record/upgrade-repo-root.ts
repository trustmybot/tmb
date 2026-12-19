// Schema version 40: a repo row keeps its repo's root commit in `root_commit`, so a repo folder renamed or
// moved inside a workspace is known as the same repo and keeps its row, and with it every record that names
// the row by id (the Human: "The repo FK should be repo id, not its slug as the repo name may change").
// The column is NULL on every row the upgrade finds: `tmb init` reads each folder's root commit and records
// it by an updated event. It is not unique, as two clones of one project share their root commit. Nothing
// here reads today's projection code or runs git, so a later change to either never changes this step.
import type { Database } from "bun:sqlite";

const VERSION_40_SQL = `ALTER TABLE repos ADD COLUMN root_commit TEXT;`;

/** Adds the nullable `repos.root_commit`. */
export function upgradeRepoRoot(db: Database): void {
  db.run(VERSION_40_SQL);
}

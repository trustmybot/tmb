// Schema version 38: a blocked_by issue link names the stage of the blocked issue it blocks in `stage`:
// implementation, validation or integration (IP-13). The column is nullable and stays NULL on older
// links: none named a stage before, and one made up now would be a false one, so each reads as of
// uncertain stage. No row changes, so no event is written, and a rebuild from events gives the same
// rows. Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

/** Adds `issue_links.stage` of v38; older links keep NULL in it. */
export function upgradeIssueLinkStage(db: Database): void {
  db.run("ALTER TABLE issue_links ADD COLUMN stage TEXT");
}

// Schema version 31: tasks and feature branches take the adopted state names, and `drop_reason`
// becomes `abandon_reason`. A task's `open` is now `in_progress`, `closed` is `done`, `ready` is
// `approved` and `dropped` is `abandoned`; a feature branch's `ready` is `approved` and `dropped` is
// `abandoned`, while its `open` and `closed` (GitHub's, closed without a merge) stay. The record
// keeps its events as they are: the fold reads an old event's state and `drop_reason` by the new
// names (currentEventData in projections.ts), so a rebuild gives the rows this step leaves. The maps
// are copied here, never read from values.ts, so a later change to the names never changes this step.
import type { Database } from "bun:sqlite";

const TASK_STATES: Readonly<Record<string, string>> = { open: "in_progress", closed: "done", ready: "approved", dropped: "abandoned" };
const FEATURE_STATES: Readonly<Record<string, string>> = { ready: "approved", dropped: "abandoned" };

const RENAME_SQL = `
ALTER TABLE tasks RENAME COLUMN drop_reason TO abandon_reason;
ALTER TABLE features RENAME COLUMN drop_reason TO abandon_reason;
`;

/** Renames the stored task and feature branch states, and the column that holds why one was abandoned. */
export function upgradeStateNames(db: Database): void {
  db.run(RENAME_SQL);
  for (const [table, states] of [["tasks", TASK_STATES], ["features", FEATURE_STATES]] as const) {
    for (const [from, to] of Object.entries(states)) db.query(`UPDATE ${table} SET state = ? WHERE state = ?`).run(to, from);
  }
}

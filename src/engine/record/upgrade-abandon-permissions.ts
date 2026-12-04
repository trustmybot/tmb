// Schema version 35: the permissions `task.drop` and `feature.drop` are `task.abandon` and `feature.abandon`,
// matching the tools task_abandon and feature_abandon. `role_changes.permission` is the one column that
// stores a permission. The record keeps its events as they are: the fold reads an old role change's
// `task.drop` as `task.abandon` and its `feature.drop` as `feature.abandon` (RENAMED_VALUES in values.ts),
// so a rebuild gives the rows this step leaves. The SQL is written out here, never read from values.ts,
// so a later change to the names never changes this step.
import type { Database } from "bun:sqlite";

const RENAME_SQL = `
UPDATE role_changes SET permission = 'task.abandon' WHERE permission = 'task.drop';
UPDATE role_changes SET permission = 'feature.abandon' WHERE permission = 'feature.drop';
`;

/** Rewrites the stored role-change permissions `task.drop` to `task.abandon` and `feature.drop` to `feature.abandon`. */
export function upgradeAbandonPermissions(db: Database): void {
  db.run(RENAME_SQL);
}

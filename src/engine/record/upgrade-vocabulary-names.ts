// Schema version 33: a gate decision waiting for its answer is stored `pending`, no longer `asked`
// (the word read as a host hook's `ask`); `allow` and `deny` stay. A role change names the
// permission it grants or revokes in `permission`, no longer `action` (the word collided with GitHub
// Actions); the permission strings themselves stay. The record keeps its events as they are: the fold
// reads an old event's `asked` as `pending` and its `action` as `permission` (currentEventData in
// projections.ts), so a rebuild gives the rows this step leaves. The SQL is written out here, never
// read from values.ts, so a later change to the names never changes this step.
import type { Database } from "bun:sqlite";

const RENAME_SQL = `
UPDATE gate_decisions SET decision = 'pending' WHERE decision = 'asked';
ALTER TABLE role_changes RENAME COLUMN action TO permission;
`;

/** Rewrites the stored gate decisions `asked` to `pending`, and renames `role_changes.action` to `permission`. */
export function upgradeVocabularyNames(db: Database): void {
  db.run(RENAME_SQL);
}

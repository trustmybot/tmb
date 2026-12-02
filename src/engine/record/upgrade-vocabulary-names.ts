// Schema version 33: a gate decision waiting for its answer is stored `pending`, no longer `asked`
// (the word read as Claude Code's hook `ask`); `allow` and `deny` stay. The record keeps its events
// as they are: the fold reads an old event's `asked` as `pending` (currentEventData in
// projections.ts), so a rebuild gives the rows this step leaves. The SQL is written out here, never
// read from values.ts, so a later change to the names never changes this step.
import type { Database } from "bun:sqlite";

const RENAME_SQL = `
UPDATE gate_decisions SET decision = 'pending' WHERE decision = 'asked';
`;

/** Rewrites the stored gate decisions `asked` to `pending`. */
export function upgradeVocabularyNames(db: Database): void {
  db.run(RENAME_SQL);
}

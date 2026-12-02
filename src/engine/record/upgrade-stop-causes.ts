// Schema version 34: a run that hit its turn limit is stored `max_turns`, no longer `out_of_turns` (the
// Agent SDK's word), and a run stopped from outside `canceled`, no longer `killed`; the other stop causes
// stay. `runs.stop_cause` is the one column that stores a stop cause. The record keeps its events as
// they are: the fold reads an old run event's `out_of_turns` as `max_turns` and its `killed` as `canceled`
// (RENAMED_VALUES in values.ts), so a rebuild gives the rows this step leaves. The SQL is written out
// here, never read from values.ts, so a later change to the names never changes this step.
import type { Database } from "bun:sqlite";

const RENAME_SQL = `
UPDATE runs SET stop_cause = 'max_turns' WHERE stop_cause = 'out_of_turns';
UPDATE runs SET stop_cause = 'canceled' WHERE stop_cause = 'killed';
`;

/** Rewrites the stored run stop causes `out_of_turns` to `max_turns` and `killed` to `canceled`. */
export function upgradeStopCauses(db: Database): void {
  db.run(RENAME_SQL);
}

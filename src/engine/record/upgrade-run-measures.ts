// Schema version 25 (trustmybot/tmb#256): a run keeps what measures it. It names the host it ran on,
// the effort it ran at when the host says, the stopped run it resumes, why it stopped when tmb knows,
// where its tokens came from, and how many tool calls it made, per tool with the size of their
// results. Every column is nullable and stays NULL on older runs: tmb never measured them, and a
// value made up now would be a false one. No row changes, so no event is written, and a rebuild from
// events gives the same rows. The link to the resumed run is checked when its transaction ends.
// Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const RUN_MEASURES_SQL = `
ALTER TABLE runs ADD COLUMN resumed_from TEXT REFERENCES runs(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE runs ADD COLUMN host TEXT;
ALTER TABLE runs ADD COLUMN effort TEXT;
ALTER TABLE runs ADD COLUMN stop_cause TEXT;
ALTER TABLE runs ADD COLUMN stop_detail TEXT;
ALTER TABLE runs ADD COLUMN usage_source TEXT;
ALTER TABLE runs ADD COLUMN tool_calls INTEGER;
ALTER TABLE runs ADD COLUMN tools TEXT CHECK (tools IS NULL OR json_valid(tools));
`;

/** Adds the run measures of v25; older runs keep NULL in each. */
export function upgradeRunMeasures(db: Database): void {
  db.run(RUN_MEASURES_SQL);
}

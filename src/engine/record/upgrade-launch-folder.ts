// Schema version 63: a session keeps the folder it was launched in, relative to the project root, in
// `launch_folder` (trustmybot/tmb#1021). NULL on every older session, whose folder tmb never recorded. No row
// changes, so no event is written. Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const VERSION_63_SQL = "ALTER TABLE sessions ADD COLUMN launch_folder TEXT;";

/** Adds the nullable `sessions.launch_folder`. */
export function upgradeLaunchFolder(db: Database): void {
  db.run(VERSION_63_SQL);
}

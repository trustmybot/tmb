// Schema version 64: a mirrored issue, pull request and comment, a comment on a line of a change included, keeps
// which of the teams the project's account is in its text mentioned, in `mentioned_teams`, a JSON list of slugs
// (trustmybot/tmb#1042). NULL on every older row, as tmb never read a team before: the step scans no text. No row
// changes, so no event is written. Nothing here reads today's projection code or lists, so a later change to
// either never changes this step.
import type { Database } from "bun:sqlite";

/** Adds the nullable `mentioned_teams` to `issues`, `pull_requests` and `comments`. */
export function upgradeMentionedTeams(db: Database): void {
  for (const table of ["issues", "pull_requests", "comments"]) db.run(`ALTER TABLE ${table} ADD COLUMN mentioned_teams TEXT CHECK (mentioned_teams IS NULL OR json_valid(mentioned_teams));`);
}

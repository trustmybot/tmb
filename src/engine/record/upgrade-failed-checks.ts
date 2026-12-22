// Schema version 46 (trustmybot/tmb#864): a `failed_checks` table, one row per failed attempt of a check
// on a pull request, as the syncer reads it, so a task can name the check it fixes. The table starts
// empty: what failed before was never read. Its pass columns say how each failure ended (trustmybot/tmb#886), and `failures`
// what failed inside it (trustmybot/tmb#897). No row changes, so no event is written. Nothing here
// reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const FAILED_CHECKS_SQL = `
CREATE TABLE failed_checks (
  id              TEXT PRIMARY KEY,
  pull_request_id TEXT NOT NULL REFERENCES pull_requests(id),
  remote_id       TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  head_commit     TEXT NOT NULL,
  conclusion      TEXT NOT NULL,
  ended_at        TEXT,
  url             TEXT,
  next_pass_commit TEXT,
  next_pass_at     TEXT,
  last_pass_commit TEXT,
  last_pass_at     TEXT,
  no_pass          INTEGER NOT NULL DEFAULT 0,
  failures         TEXT,
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_failed_checks_pull_request ON failed_checks(pull_request_id, id);
`;

/** Adds the `failed_checks` table of v46, empty. */
export function upgradeFailedChecks(db: Database): void {
  db.run(FAILED_CHECKS_SQL);
}

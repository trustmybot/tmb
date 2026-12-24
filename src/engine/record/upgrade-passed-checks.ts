// Schema version 57 (trustmybot/tmb#1005): a `passed_checks` table, one row per check that passed on a pull request linked to
// local work, and `failed_checks.workflow`, the workflow a failed check belongs to. The table starts empty and a held failure
// keeps no workflow: this step asks the remote for nothing. No row changes, so no event is written. Nothing here reads
// today's projection code.
import type { Database } from "bun:sqlite";

const PASSED_CHECKS_SQL = `
CREATE TABLE passed_checks (
  id              TEXT PRIMARY KEY,
  pull_request_id TEXT NOT NULL REFERENCES pull_requests(id),
  remote_id       TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  workflow        TEXT,
  head_commit     TEXT NOT NULL,
  conclusion      TEXT NOT NULL,
  suite_attempt   INTEGER,
  started_at      TEXT,
  ended_at        TEXT NOT NULL,
  url             TEXT,
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_passed_checks_commit ON passed_checks(head_commit, name);

ALTER TABLE failed_checks ADD COLUMN workflow TEXT;
`;

/** Adds the `passed_checks` table, empty, and the failed checks' `workflow`. */
export function upgradePassedChecks(db: Database): void {
  db.run(PASSED_CHECKS_SQL);
}

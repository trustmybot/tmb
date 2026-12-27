// Schema version 75: a failed check may have run on a base branch after a merge, or on a merge queue's combined commit, so it says where it ran in
// `ran_on`, in which repo and on which branch, and for one on a base branch where its commit and those of its passes stand there, and `pull_request_id` may be NULL; a `failed_check_pull_requests` table ties such a failure to its
// pull requests, empty on an upgraded record. `failed_checks` is rebuilt with every row, its id and its index, as SQLite cannot drop a NOT NULL in
// place: each row held is a pull request's, in that pull request's repo. No row changes beside that, so no event is written.
// Nothing here reads today's projection code or lists, so a later change to either never changes this step.
import type { Database } from "bun:sqlite";

const REBUILD_SQL = `
CREATE TABLE failed_checks_rebuilt (
  id               TEXT PRIMARY KEY,
  ran_on           TEXT NOT NULL,
  pull_request_id  TEXT REFERENCES pull_requests(id),
  repo_id          TEXT NOT NULL REFERENCES repos(id),
  remote           TEXT REFERENCES remotes(id),
  branch           TEXT,
  remote_id        TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  workflow         TEXT,
  head_commit      TEXT NOT NULL,
  conclusion       TEXT NOT NULL,
  ended_at         TEXT,
  url              TEXT,
  next_pass_commit TEXT,
  next_pass_at     TEXT,
  last_pass_commit TEXT,
  last_pass_at     TEXT,
  commit_place     INTEGER,
  next_pass_place  INTEGER,
  last_pass_place  INTEGER,
  no_pass          INTEGER NOT NULL DEFAULT 0,
  failures         TEXT,
  created_by       TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  CHECK (CASE ran_on
    WHEN 'pull_request' THEN pull_request_id IS NOT NULL AND remote IS NULL AND branch IS NULL AND coalesce(commit_place, next_pass_place, last_pass_place) IS NULL
    WHEN 'merge_queue' THEN pull_request_id IS NULL AND remote IS NOT NULL AND branch IS NOT NULL AND coalesce(commit_place, next_pass_place, last_pass_place) IS NULL
    WHEN 'base_branch' THEN pull_request_id IS NULL AND remote IS NOT NULL AND branch IS NOT NULL
    ELSE 0 END)
);
INSERT INTO failed_checks_rebuilt (id, ran_on, pull_request_id, repo_id, remote_id, name, workflow, head_commit, conclusion, ended_at, url, next_pass_commit, next_pass_at, last_pass_commit, last_pass_at, no_pass, failures, created_by, created_at)
  SELECT c.id, 'pull_request', c.pull_request_id, p.repo_id, c.remote_id, c.name, c.workflow, c.head_commit, c.conclusion, c.ended_at, c.url, c.next_pass_commit, c.next_pass_at, c.last_pass_commit, c.last_pass_at, c.no_pass, c.failures, c.created_by, c.created_at
  FROM failed_checks c LEFT JOIN pull_requests p ON p.id = c.pull_request_id ORDER BY c.id;
DROP TABLE failed_checks;
ALTER TABLE failed_checks_rebuilt RENAME TO failed_checks;
CREATE INDEX idx_failed_checks_pull_request ON failed_checks(pull_request_id, id);

CREATE TABLE failed_check_pull_requests (
  failed_check_id TEXT NOT NULL REFERENCES failed_checks(id),
  pull_request_id TEXT NOT NULL REFERENCES pull_requests(id),
  PRIMARY KEY (failed_check_id, pull_request_id)
);
CREATE INDEX idx_failed_check_pull_requests_pull_request ON failed_check_pull_requests(pull_request_id, failed_check_id);
`;

/** Rebuilds `failed_checks` with where each check ran, keeping every row, and adds the empty table of the pull requests tied to one. */
export function upgradeFailedCheckPlaces(db: Database): void {
  db.run(REBUILD_SQL);
}

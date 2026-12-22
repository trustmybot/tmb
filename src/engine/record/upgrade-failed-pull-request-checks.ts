import type { Database } from "bun:sqlite";

export function upgradeFailedPullRequestChecks(db: Database): void {
  db.run(`
    CREATE TABLE failed_pull_request_checks (
      id              TEXT PRIMARY KEY,
      pull_request_id TEXT NOT NULL REFERENCES pull_requests(id),
      remote_run_id   TEXT NOT NULL CHECK (length(trim(remote_run_id)) > 0),
      attempt         INTEGER NOT NULL CHECK (attempt > 0),
      head_commit     TEXT NOT NULL CHECK (length(trim(head_commit)) > 0),
      name            TEXT NOT NULL CHECK (length(trim(name)) > 0),
      conclusion      TEXT NOT NULL CHECK (length(trim(conclusion)) > 0),
      ended_at        TEXT NOT NULL CHECK (length(trim(ended_at)) > 0),
      url             TEXT NOT NULL CHECK (length(trim(url)) > 0),
      created_by      TEXT NOT NULL,
      created_at      TEXT NOT NULL,
      UNIQUE (pull_request_id, remote_run_id, attempt, head_commit)
    );
    CREATE INDEX idx_failed_pull_request_checks_pr ON failed_pull_request_checks(pull_request_id, id);
  `);
}

// Schema version 28 (trustmybot/tmb#411): a discussion belongs to an issue or to a pull request,
// exactly one of the two, and a run names the model it ran on and the configured agent that ran it.
// `discussions` is rebuilt with every row, its id and its values, so `issue_id` can be NULL beside the
// new `pull_request_id`; every older row names its issue, so each keeps it and gets a NULL pull
// request. Nothing refers to a discussion by a foreign key, and the search index keeps its own rows,
// so both stay as they were. `runs.model` and `runs.runner` are nullable and stay NULL on older runs:
// no host said either before, and a value made up now would be a false one. No row changes, so no
// event is written, and a rebuild from events gives the same rows. Nothing here reads today's
// projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const DISCUSSIONS_SQL = `
CREATE TABLE discussions_v28 (
  id                TEXT PRIMARY KEY,
  issue_id          TEXT REFERENCES issues(id),
  kind              TEXT NOT NULL,
  body              TEXT NOT NULL CHECK (length(trim(body)) > 0),
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  remote_author     TEXT,
  remote_id         TEXT,
  remote_updated_at TEXT,
  remote_gone_at    TEXT,
  updated_at        TEXT,
  remote_created_at TEXT,
  remote            TEXT REFERENCES remotes(id) DEFERRABLE INITIALLY DEFERRED,
  pull_request_id   TEXT REFERENCES pull_requests(id),
  CHECK ((issue_id IS NULL) <> (pull_request_id IS NULL))
);
INSERT INTO discussions_v28 (id, issue_id, kind, body, created_by, created_at, remote_author, remote_id, remote_updated_at, remote_gone_at, updated_at, remote_created_at, remote)
  SELECT id, issue_id, kind, body, created_by, created_at, remote_author, remote_id, remote_updated_at, remote_gone_at, updated_at, remote_created_at, remote FROM discussions;
DROP TABLE discussions;
ALTER TABLE discussions_v28 RENAME TO discussions;
CREATE INDEX idx_discussions_issue ON discussions(issue_id, kind, id);
CREATE UNIQUE INDEX idx_discussions_remote ON discussions(remote, remote_id);
CREATE INDEX idx_discussions_pull_request ON discussions(pull_request_id, kind, id);
`;

const RUNS_SQL = `
ALTER TABLE runs ADD COLUMN model TEXT CHECK (model IS NULL OR length(trim(model)) > 0);
ALTER TABLE runs ADD COLUMN runner TEXT CHECK (runner IS NULL OR length(trim(runner)) > 0);
`;

/** Lets a discussion name a pull request in place of an issue, and adds `runs.model` and `runs.runner`, keeping every row. */
export function upgradePrDiscussions(db: Database): void {
  db.run(DISCUSSIONS_SQL);
  db.run(RUNS_SQL);
}

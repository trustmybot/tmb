// Schema steps to versions 13 through 17: the audit split, roles, the syncer's mirrored rows
// and the remote's open times, as SQL run in order after version 12.

// Version 13: `audit` goes (trustmybot/tmb#408). Each kind of entry becomes its own record with its
// own columns, so a gate reads rows and never parses text. A rebase carries a review or a waiver
// as a row naming the one it carries, and a feature branch names the base commit last brought in.
// The tables are made here; moving the old entries needs code, in upgrade-audit.ts.
export const VERSION_13_SQL = `
ALTER TABLE reviews ADD COLUMN carried_from TEXT REFERENCES reviews(id);
ALTER TABLE features ADD COLUMN base_merged_commit TEXT;

CREATE TABLE waivers (
  id           TEXT PRIMARY KEY,
  task_id      TEXT REFERENCES tasks(id),
  feature_id   TEXT REFERENCES features(id),
  carried_from TEXT REFERENCES waivers(id),
  commit_sha   TEXT NOT NULL CHECK (length(trim(commit_sha)) > 0),
  reason       TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  CHECK ((task_id IS NULL) <> (feature_id IS NULL))
);
CREATE INDEX idx_waivers_task ON waivers(task_id, id);
CREATE INDEX idx_waivers_feature ON waivers(feature_id, id);
CREATE INDEX idx_waivers_commit ON waivers(commit_sha, id);

CREATE TABLE review_marks (
  id         TEXT PRIMARY KEY,
  task_id    TEXT REFERENCES tasks(id),
  feature_id TEXT REFERENCES features(id),
  commit_sha TEXT NOT NULL CHECK (length(trim(commit_sha)) > 0),
  kind       TEXT NOT NULL,
  state      TEXT NOT NULL,
  sent_at    TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((task_id IS NULL) <> (feature_id IS NULL))
);
CREATE INDEX idx_review_marks_commit ON review_marks(commit_sha, id);

CREATE TABLE setting_changes (
  id         TEXT PRIMARY KEY,
  key        TEXT NOT NULL CHECK (length(trim(key)) > 0),
  repo       TEXT,
  old_value  TEXT CHECK (old_value IS NULL OR json_valid(old_value)),
  new_value  TEXT CHECK (new_value IS NULL OR json_valid(new_value)),
  how        TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_setting_changes_key ON setting_changes(key, repo, id);

CREATE TABLE freezes (
  id         TEXT PRIMARY KEY,
  reason     TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  session_id TEXT,
  lifted_by  TEXT CHECK (lifted_by IS NULL OR json_valid(lifted_by)),
  lifted_at  TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE feedback_reports (
  id         TEXT PRIMARY KEY,
  route      TEXT NOT NULL CHECK (length(trim(route)) > 0),
  url        TEXT,
  issue_id   TEXT REFERENCES issues(id),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE imports (
  id         TEXT PRIMARY KEY,
  source     TEXT NOT NULL CHECK (length(trim(source)) > 0),
  repo       TEXT,
  detail     TEXT NOT NULL CHECK (json_valid(detail)),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

// Version 14: a project's own grants and revokes of a role's actions, each with who made it
// (docs/architecture/PERMISSIONS.md). A row never changes; the newest for a role and an
// action is the one in force.
export const VERSION_14_SQL = `
CREATE TABLE role_changes (
  id         TEXT PRIMARY KEY,
  role       TEXT NOT NULL CHECK (length(trim(role)) > 0),
  action     TEXT NOT NULL CHECK (length(trim(action)) > 0),
  change     TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_role_changes_role ON role_changes(role, id);
`;

// Version 15: the roles a project creates, each with what it is for and its prompt
// (docs/architecture/PERMISSIONS.md, "Roles are data"). Its actions stay in role_changes. A
// deleted role keeps its row, so the records its agents wrote still name it.
export const VERSION_15_SQL = `
CREATE TABLE roles (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL CHECK (length(trim(name)) > 0),
  purpose    TEXT NOT NULL CHECK (length(trim(purpose)) > 0),
  prompt     TEXT NOT NULL CHECK (length(trim(prompt)) > 0),
  state      TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_roles_name ON roles(name, id);
`;

// Version 16: the remote's issues, comments, milestones and pull requests come into the record
// through the syncer (trustmybot/tmb#70). Each mirrored row keeps the remote's own id, which a
// rename or a transfer does not change; a row with none is local. An event the syncer writes names
// the remote account that made the change. A repo is a row that milestones and pull requests name.
// sync_state is where each poll of the remote stopped; it is not folded from events.
export const VERSION_16_SQL = `
ALTER TABLE events ADD COLUMN actor_remote TEXT;

CREATE TABLE repos (
  id         TEXT PRIMARY KEY,
  path       TEXT NOT NULL UNIQUE CHECK (length(trim(path)) > 0),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE milestones (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL CHECK (length(trim(title)) > 0),
  description       TEXT NOT NULL DEFAULT '',
  state             TEXT NOT NULL,
  repo_id           TEXT NOT NULL REFERENCES repos(id),
  remote            TEXT,
  remote_id         TEXT,
  remote_updated_at TEXT,
  remote_gone_at    TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_milestones_title ON milestones(repo_id, title);
CREATE UNIQUE INDEX idx_milestones_remote ON milestones(remote, remote_id);

ALTER TABLE issues ADD COLUMN state_reason TEXT;
ALTER TABLE issues ADD COLUMN milestone_id TEXT REFERENCES milestones(id);
ALTER TABLE issues ADD COLUMN type TEXT;
ALTER TABLE issues ADD COLUMN labels TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(labels));
ALTER TABLE issues ADD COLUMN assignees TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(assignees));
ALTER TABLE issues ADD COLUMN remote_url TEXT;
ALTER TABLE issues ADD COLUMN remote TEXT;
ALTER TABLE issues ADD COLUMN remote_id TEXT;
ALTER TABLE issues ADD COLUMN remote_updated_at TEXT;
ALTER TABLE issues ADD COLUMN remote_gone_at TEXT;
CREATE INDEX idx_issues_milestone ON issues(milestone_id, id);
CREATE UNIQUE INDEX idx_issues_remote ON issues(remote, remote_id);
CREATE UNIQUE INDEX idx_issues_remote_url ON issues(remote_url);

ALTER TABLE discussions ADD COLUMN remote_author TEXT;
ALTER TABLE discussions ADD COLUMN remote TEXT;
ALTER TABLE discussions ADD COLUMN remote_id TEXT;
ALTER TABLE discussions ADD COLUMN remote_updated_at TEXT;
ALTER TABLE discussions ADD COLUMN remote_gone_at TEXT;
ALTER TABLE discussions ADD COLUMN updated_at TEXT;
CREATE UNIQUE INDEX idx_discussions_remote ON discussions(remote, remote_id);

CREATE TABLE pull_requests (
  id                TEXT PRIMARY KEY,
  url               TEXT NOT NULL UNIQUE CHECK (length(trim(url)) > 0),
  repo_id           TEXT NOT NULL REFERENCES repos(id),
  feature_id        TEXT REFERENCES features(id),
  task_id           TEXT REFERENCES tasks(id),
  author            TEXT,
  closes            TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(closes)),
  head_remote       TEXT,
  state             TEXT NOT NULL,
  draft             INTEGER NOT NULL DEFAULT 0,
  head_commit       TEXT,
  review_decision   TEXT,
  checks            TEXT,
  remote            TEXT,
  remote_id         TEXT,
  remote_updated_at TEXT,
  remote_gone_at    TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  CHECK (feature_id IS NULL OR task_id IS NULL)
);
CREATE INDEX idx_pull_requests_repo ON pull_requests(repo_id, id);
CREATE INDEX idx_pull_requests_feature ON pull_requests(feature_id, id);
CREATE INDEX idx_pull_requests_task ON pull_requests(task_id, id);
CREATE UNIQUE INDEX idx_pull_requests_remote ON pull_requests(remote, remote_id);

CREATE TABLE sync_state (
  remote       TEXT NOT NULL,
  list         TEXT NOT NULL,
  tag          TEXT,
  since        TEXT,
  resume       TEXT,
  synced_at    TEXT,
  full_pass_at TEXT,
  wait_until   TEXT,
  claimed_by   TEXT,
  claim_until  TEXT,
  last_error   TEXT,
  PRIMARY KEY (remote, list)
);
`;

// Version 17: the remote's own time a mirrored issue or comment was opened, so a page shows its
// age on the remote rather than when the syncer brought it in (trustmybot/tmb#512).
export const VERSION_17_SQL = `
ALTER TABLE issues ADD COLUMN remote_created_at TEXT;
ALTER TABLE discussions ADD COLUMN remote_created_at TEXT;
`;

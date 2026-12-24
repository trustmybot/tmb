// Schema version 56: a `releases` table, one row per release of a repo on its remote and one per tag no release is
// made for, as the syncer reads them. It starts empty, and this step asks the remote for nothing: the first poll with
// `sync.releases` on reads both lists whole. No row changes, so no event is written. Nothing here reads today's projection code.
import type { Database } from "bun:sqlite";

const VERSION_56_SQL = `
CREATE TABLE releases (
  id                TEXT PRIMARY KEY,
  repo_id           TEXT NOT NULL REFERENCES repos(id),
  tag_name          TEXT NOT NULL,
  name              TEXT,
  commit_sha        TEXT,
  target_branch     TEXT,
  draft             INTEGER,
  prerelease        INTEGER,
  remote_created_at TEXT,
  published_at      TEXT,
  url               TEXT,
  remote_author     TEXT,
  remote            TEXT NOT NULL REFERENCES remotes(id),
  remote_id         TEXT,
  remote_updated_at TEXT,
  remote_gone_at    TEXT,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_releases_remote ON releases(remote, remote_id);
CREATE INDEX idx_releases_tag ON releases(remote, tag_name, id);
CREATE INDEX idx_releases_commit ON releases(commit_sha, remote);
`;

/** Adds the `releases` table of v56, empty. */
export function upgradeReleases(db: Database): void {
  db.run(VERSION_56_SQL);
}

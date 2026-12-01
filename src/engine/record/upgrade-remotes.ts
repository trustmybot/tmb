// Schema version 20: a `remotes` table, one row per remote repository, and every mirrored row and
// sync_state row names its remote by a foreign key to it, in a column still called `remote`
// (trustmybot/tmb#467). Each remote text a row holds gets its `remotes` row by a `remote` event, of
// the project folder's repo: the record holds no git remote per repo, and the syncer moves the row
// to the repo it polls it for. Each mirrored row gets an updated event that sets its `remote` to
// that row's id, so a rebuild from events gives the same rows. sync_state is not folded from events,
// so it is copied into its new shape with no event. Nothing here reads today's projection code, so a
// later change to a table never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const UPGRADE_ACTOR = JSON.stringify({ kind: "tmb", source: "upgrade" });
/** The path of the project folder's own `repos` row, as at version 20. */
const PROJECT_FOLDER_PATH = ".";

/** The mirrored tables and their record kinds, as at version 20. */
const MIRRORED = [
  ["issue", "issues"],
  ["discussion", "discussions"],
  ["milestone", "milestones"],
  ["pull_request", "pull_requests"],
] as const;

// A rebuild replays an older event that set `remote` to its text before the upgrade's event that
// points it at its row, and empties `remotes` while sync_state still names its rows, so each link to
// `remotes` is checked when the transaction ends rather than at each statement.
const CREATE_SQL = `
CREATE TABLE remotes (
  id         TEXT PRIMARY KEY,
  repo_id    TEXT NOT NULL REFERENCES repos(id),
  url        TEXT NOT NULL UNIQUE CHECK (length(trim(url)) > 0),
  remote_id  TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_remotes_repo ON remotes(repo_id, id);
${MIRRORED.map(([, table]) => `ALTER TABLE ${table} ADD COLUMN remote_ref TEXT REFERENCES remotes(id) DEFERRABLE INITIALLY DEFERRED;`).join("\n")}
`;

// The unique index on (remote, remote_id) names the column, so it goes first and comes back on the new one.
const SWAP_SQL = MIRRORED.map(
  ([, table]) => `
DROP INDEX idx_${table}_remote;
ALTER TABLE ${table} DROP COLUMN remote;
ALTER TABLE ${table} RENAME COLUMN remote_ref TO remote;
CREATE UNIQUE INDEX idx_${table}_remote ON ${table}(remote, remote_id);`,
).join("\n");

const SYNC_STATE_SQL = `
CREATE TABLE sync_state_new (
  remote       TEXT NOT NULL REFERENCES remotes(id) DEFERRABLE INITIALLY DEFERRED,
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
INSERT INTO sync_state_new (remote, list, tag, since, resume, synced_at, full_pass_at, wait_until, claimed_by, claim_until, last_error)
  SELECT remotes.id, s.list, s.tag, s.since, s.resume, s.synced_at, s.full_pass_at, s.wait_until, s.claimed_by, s.claim_until, s.last_error
  FROM sync_state s JOIN remotes ON remotes.url = s.remote;
DROP TABLE sync_state;
ALTER TABLE sync_state_new RENAME TO sync_state;
`;

type Row = { id: string; remote: string; at: string };

/** Makes a `remotes` row for every remote a row names, points each mirrored and sync_state row at it. */
export function upgradeRemotes(db: Database): void {
  db.run(CREATE_SQL);
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const event = (kind: string, recordId: string, type: "created" | "updated", data: Record<string, unknown>, at: string): void => {
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, ?, ?, ?, ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, kind, recordId, type, JSON.stringify(data), at);
  };

  let projectRepoId: string | null = null;
  const projectRepo = (at: string): string => {
    projectRepoId ??= (db.query("SELECT id FROM repos WHERE path = ?").get(PROJECT_FOLDER_PATH) as { id: string } | null)?.id ?? null;
    if (projectRepoId !== null) return projectRepoId;
    const id = newId(lastEvent);
    event("repo", id, "created", { path: PROJECT_FOLDER_PATH }, at);
    db.query("INSERT INTO repos (id, path, created_by, created_at) VALUES (?, ?, ?, ?)").run(id, PROJECT_FOLDER_PATH, UPGRADE_ACTOR, at);
    projectRepoId = id;
    return id;
  };

  // Each remote's row is stamped at the first time a mirrored row named it; one named only by
  // sync_state, at the upgrade's own time.
  const now = new Date().toISOString();
  const named = db
    .query(
      `SELECT remote, min(at) AS at FROM (
         ${MIRRORED.map(([, table]) => `SELECT remote, created_at AS at FROM ${table} WHERE remote IS NOT NULL`).join(" UNION ALL ")}
         UNION ALL SELECT remote, ? AS at FROM sync_state
       ) GROUP BY remote ORDER BY at, remote`,
    )
    .all(now) as { remote: string; at: string }[];
  const remoteIds = new Map<string, string>();
  for (const { remote, at } of named) {
    const repoId = projectRepo(at);
    const id = newId(lastEvent);
    event("remote", id, "created", { repo_id: repoId, url: remote }, at);
    db.query("INSERT INTO remotes (id, repo_id, url, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, repoId, remote, UPGRADE_ACTOR, at, at);
    remoteIds.set(remote, id);
  }

  for (const [kind, table] of MIRRORED) {
    // Stamped at the row's own last change, so the upgrade leaves its updated_at as it was; a
    // discussion that never changed, at its creation.
    const rows = db.query(`SELECT id, remote, coalesce(updated_at, created_at) AS at FROM ${table} WHERE remote IS NOT NULL ORDER BY id`).all() as Row[];
    for (const row of rows) {
      const remoteId = remoteIds.get(row.remote)!;
      event(kind, row.id, "updated", { remote: remoteId }, row.at);
      db.query(`UPDATE ${table} SET remote_ref = ? WHERE id = ?`).run(remoteId, row.id);
    }
  }
  db.run(SWAP_SQL);
  db.run(SYNC_STATE_SQL);
}

// Schema version 58: an `accounts` table, one row per login of a repo that the record's mirrored rows name: who wrote an issue, a
// pull request, a comment, a review, a release or a milestone, who is assigned or asked to review, and who made a change. Its
// role is the one on the newest row that gives one. The `account` setting is in the project's config file, which a step cannot
// read, so `own` is 0 until the next sync applies the setting. Each row is made by one created event, so a rebuild from the events
// gives the same rows. Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const VERSION_58_SQL = `
CREATE TABLE accounts (
  id            TEXT PRIMARY KEY,
  repo_id       TEXT NOT NULL REFERENCES repos(id),
  login         TEXT NOT NULL,
  login_key     TEXT NOT NULL,
  role          TEXT,
  own           INTEGER NOT NULL CHECK (own IN (0, 1)),
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  created_by    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_accounts_login ON accounts(repo_id, login_key);
`;

/** Each time a row names a login: its repo, the role there, when the row's item was written or ended, and when it last changed. */
const NAMED_SQL = `
WITH items AS (
  SELECT 1 AS rank, id, 'issue' AS kind, repo_id, remote_author AS author, author_association AS role, assignees, NULL AS reviewers,
    coalesce(remote_created_at, remote_updated_at, created_at) AS at, coalesce(remote_updated_at, created_at) AS read_at, remote_closed_at AS ended_at
  FROM issues WHERE remote_id IS NOT NULL
  UNION ALL
  SELECT 2, id, 'pull_request', repo_id, author, author_association, assignees, requested_reviewers,
    coalesce(remote_created_at, remote_updated_at, created_at), coalesce(remote_updated_at, created_at), remote_closed_at
  FROM pull_requests WHERE remote_id IS NOT NULL
), named AS (
  SELECT rank, id, repo_id, author AS login, role, at, read_at FROM items
  UNION ALL
  SELECT rank, items.id, repo_id, each.value, NULL, at, read_at FROM items, json_each(coalesce(items.assignees, '[]')) AS each
  UNION ALL
  SELECT rank, items.id, repo_id, each.value, NULL, at, read_at FROM items, json_each(coalesce(items.reviewers, '[]')) AS each
  UNION ALL
  SELECT 3, c.id, coalesce(i.repo_id, p.repo_id), c.remote_author, c.author_association, coalesce(c.remote_created_at, c.remote_updated_at, c.created_at), coalesce(c.remote_updated_at, c.created_at)
  FROM comments c LEFT JOIN issues i ON i.id = c.issue_id LEFT JOIN pull_requests p ON p.id = c.pull_request_id
  UNION ALL
  SELECT 4, r.id, items.repo_id, r.remote_author, r.author_association, coalesce(r.submitted_at, items.at), coalesce(r.submitted_at, items.at)
  FROM pull_request_reviews r JOIN items ON items.kind = 'pull_request' AND items.id = r.pull_request_id
  UNION ALL
  SELECT 5, id, repo_id, remote_author, NULL, coalesce(published_at, remote_created_at, created_at), created_at FROM releases
  UNION ALL
  SELECT 6, m.id, m.repo_id, e.actor_remote, NULL, coalesce(m.remote_created_at, m.remote_updated_at, m.created_at), m.created_at
  FROM milestones m JOIN events e ON e.record_id = m.id AND e.record_kind = 'milestone' AND e.type = 'created' AND e.actor_source = 'syncer'
  UNION ALL
  -- A change is timed by the remote time its event carries; a close or a merge, also one named alone after its event, by when the item ended.
  SELECT 7, items.id, items.repo_id, e.actor_remote, NULL,
    CASE WHEN json_extract(e.data, '$.state') <> 'open' OR NOT EXISTS (
      SELECT 1 FROM json_each(e.data) WHERE key IN ('state', 'title', 'labels', 'assignees', 'milestone_id', 'requested_reviewers', 'requested_teams', 'draft', 'locked', 'pinned')
    ) THEN coalesce(items.ended_at, items.read_at) ELSE coalesce(json_extract(e.data, '$.remote_updated_at'), items.read_at) END, items.read_at
  FROM items JOIN events e ON e.record_id = items.id AND e.record_kind = items.kind AND e.type = 'updated' AND e.actor_source = 'syncer'
  UNION ALL
  SELECT 8, t.id, t.repo_id, e.actor_remote, NULL, e.at, e.at FROM tasks t JOIN events e ON e.record_id = t.id AND e.record_kind = 'task' AND e.actor_source = 'syncer'
  UNION ALL
  SELECT 9, items.id, items.repo_id, each.value, NULL, coalesce(json_extract(e.data, '$.remote_updated_at'), items.read_at), items.read_at
  FROM items JOIN events n ON n.record_id = items.id AND n.type = 'accounts_named', json_each(n.data, '$.accounts') AS each JOIN events e ON e.id = each.key
)
SELECT repo_id, login, role, at FROM named WHERE repo_id IS NOT NULL AND login IS NOT NULL AND login <> '' ORDER BY read_at, rank, id`;

type Named = { repo_id: string; login: string; role: string | null; at: string };
type Seeded = { repo_id: string; login: string; login_key: string; role: string | null; own: 0; first_seen_at: string; last_seen_at: string };

/** Adds the `accounts` table of v58 and a row for each login the record's rows name. */
export function upgradeAccounts(db: Database): void {
  db.run(VERSION_58_SQL);
  const accounts = new Map<string, Seeded>();
  for (const { repo_id, login, role, at } of db.query(NAMED_SQL).all() as Named[]) {
    const login_key = login.toLowerCase();
    const key = `${repo_id} ${login_key}`;
    const before = accounts.get(key);
    // The rows come the oldest read first, so the last role given is the newest.
    accounts.set(key, {
      repo_id,
      login,
      login_key,
      role: role ?? before?.role ?? null,
      own: 0,
      first_seen_at: before !== undefined && before.first_seen_at < at ? before.first_seen_at : at,
      last_seen_at: before !== undefined && before.last_seen_at > at ? before.last_seen_at : at,
    });
  }
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const now = new Date().toISOString();
  for (const account of accounts.values()) {
    const id = newId(lastEvent);
    lastEvent = newId(id);
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, 'account', ?, 'created', ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(lastEvent, id, JSON.stringify(account), now);
    db.query(
      "INSERT INTO accounts (id, repo_id, login, login_key, role, own, first_seen_at, last_seen_at, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(id, account.repo_id, account.login, account.login_key, account.role, account.own, account.first_seen_at, account.last_seen_at, JSON.stringify({ kind: "tmb", source: "upgrade" }), now, now);
  }
}

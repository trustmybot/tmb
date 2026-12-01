// Schema version 21: the pull request a feature branch or a task opened is a `pull_requests` row
// linked to it, and `features.pr_url` and `tasks.pr_url` go (trustmybot/tmb#405). Each address a
// feature or task kept gets its row by a `pull_request` created event, of the feature's or task's
// repo, unless the syncer already mirrored one at that address: that row, when it is linked to
// nothing, is linked by an updated event. A new row is stamped at the feature's or task's own last
// change, a linked one at its own, so the upgrade leaves every time as it was, and a rebuild from
// events gives the same rows. Nothing here reads today's projection code, so a later change to a table never changes
// this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const UPGRADE_ACTOR = JSON.stringify({ kind: "tmb", source: "upgrade" });
/** The path of the project folder's own `repos` row, as at version 21. */
const PROJECT_FOLDER_PATH = ".";
/** The address of a pull request: host/owner/name, as a `remotes` row names its remote. */
const PULL_REQUEST_URL = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/\d+/;

/** The openers of a pull request, their link column, and what their state says of it, as at version 21. */
const OPENERS = [
  { table: "features", link: "feature_id", stateOf: (state: string): string => (state === "merged" ? "merged" : state === "closed" ? "closed" : "open") },
  // A truest task is `closed` once its pull request opened, so only `merged` says more than open.
  { table: "tasks", link: "task_id", stateOf: (state: string): string => (state === "merged" ? "merged" : "open") },
] as const;

const DROP_SQL = `
ALTER TABLE features DROP COLUMN pr_url;
ALTER TABLE tasks DROP COLUMN pr_url;
`;

type Opener = { id: string; pr_url: string; repo_id: string | null; state: string; at: string };
type Held = { id: string; feature_id: string | null; task_id: string | null; at: string };

/** Makes or links a `pull_requests` row for each address a feature or task kept, then drops the columns. */
export function upgradePullRequests(db: Database): void {
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const event = (kind: string, recordId: string, type: "created" | "updated", data: Record<string, unknown>, at: string): void => {
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, ?, ?, ?, ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, kind, recordId, type, JSON.stringify(data), at);
  };

  // A row with no repo is the project folder's, made as the other upgrades make it.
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
  const remoteOf = (url: string): string | null => {
    const found = PULL_REQUEST_URL.exec(url.trim());
    if (found === null) return null;
    const row = db.query("SELECT id FROM remotes WHERE lower(url) = lower(?) ORDER BY id LIMIT 1").get(`${found[1]}/${found[2]}/${found[3]}`) as { id: string } | null;
    return row?.id ?? null;
  };

  for (const { table, link, stateOf } of OPENERS) {
    const rows = db.query(`SELECT id, pr_url, repo_id, state, updated_at AS at FROM ${table} WHERE pr_url IS NOT NULL ORDER BY id`).all() as Opener[];
    for (const row of rows) {
      const held = db.query("SELECT id, feature_id, task_id, updated_at AS at FROM pull_requests WHERE url = ?").get(row.pr_url) as Held | null;
      if (held !== null) {
        // A row the syncer linked already stays as it is; one linked to nothing is linked to its opener.
        if (held.feature_id !== null || held.task_id !== null) continue;
        // Stamped at the row's own last change, so its updated_at stays as it was.
        event("pull_request", held.id, "updated", { [link]: row.id }, held.at);
        db.query(`UPDATE pull_requests SET ${link} = ? WHERE id = ?`).run(row.id, held.id);
        continue;
      }
      const id = newId(lastEvent);
      const data = { url: row.pr_url, repo_id: row.repo_id ?? projectRepo(row.at), [link]: row.id, author: null, state: stateOf(row.state), remote: remoteOf(row.pr_url) };
      event("pull_request", id, "created", data, row.at);
      db.query(`INSERT INTO pull_requests (id, url, repo_id, ${link}, author, state, remote, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`).run(
        id,
        data.url,
        data.repo_id,
        row.id,
        data.state,
        data.remote,
        UPGRADE_ACTOR,
        row.at,
        row.at,
      );
    }
  }
  db.run(DROP_SQL);
}

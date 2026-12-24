// Schema version 54: a `pull_request_commits` table, the ids of each pull request's commits in the order the
// remote lists them, and `pull_requests.commits_cut`, which says whether the remote has more: NULL until the list is
// read; and a `pull_request_tasks` table, the tasks each pull request is linked to and how, which a fold or the
// `pull-request-links` backfill fills. All start empty. This step asks the remote for nothing: a held pull request's list is owed to the
// `github-fields` backfill, whose items are listed once, so a record that listed them before gets its pull
// requests put on that list again. Nothing here reads today's projection code or lists.
import type { Database } from "bun:sqlite";

const VERSION_54_SQL = `
ALTER TABLE pull_requests ADD COLUMN commits_cut INTEGER;

CREATE TABLE pull_request_commits (
  pull_request_id TEXT NOT NULL REFERENCES pull_requests(id),
  position        INTEGER NOT NULL,
  commit_sha      TEXT NOT NULL,
  PRIMARY KEY (pull_request_id, position)
);
CREATE INDEX idx_pull_request_commits_commit ON pull_request_commits(commit_sha, pull_request_id);

CREATE TABLE pull_request_tasks (
  pull_request_id TEXT NOT NULL REFERENCES pull_requests(id),
  task_id         TEXT NOT NULL REFERENCES tasks(id),
  link_source     TEXT NOT NULL,
  PRIMARY KEY (pull_request_id, task_id)
);
CREATE INDEX idx_pull_request_tasks_task ON pull_request_tasks(task_id, pull_request_id);
`;

type Owed = { kind: string; remoteId: string; close: boolean };

/** Adds the tables and the column, and owes each held pull request's list where the owed items were listed before. */
export function upgradePullRequestCommits(db: Database): void {
  db.run(VERSION_54_SQL);
  const listed = db.query("SELECT remote, resume FROM sync_state WHERE list = 'backfill_github_fields' AND full_pass_at IS NOT NULL").all() as { remote: string; resume: string | null }[];
  for (const { remote, resume } of listed) {
    const owed = resume === null ? [] : (JSON.parse(resume) as Owed[]);
    const already = new Set(owed.map((entry) => entry.remoteId));
    const held = db
      .query("SELECT remote_id AS remoteId FROM pull_requests WHERE repo_id = (SELECT repo_id FROM remotes WHERE id = ?) AND remote_id IS NOT NULL AND remote_gone_at IS NULL ORDER BY id DESC")
      .all(remote) as { remoteId: string }[];
    const all = [...owed, ...held.filter(({ remoteId }) => !already.has(remoteId)).map(({ remoteId }) => ({ kind: "pull_request", remoteId, close: false }))];
    if (all.length > owed.length) db.query("UPDATE sync_state SET resume = ? WHERE remote = ? AND list = 'backfill_github_fields'").run(JSON.stringify(all), remote);
  }
}

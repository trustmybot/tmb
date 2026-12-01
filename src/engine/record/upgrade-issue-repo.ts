// Schema version 30 (trustmybot/tmb#466): an issue from before the rules that now name its repo gets
// one by the same rules, in their order. A mirrored issue names the repo of its remote; a local one
// names the record's only `repos` row when it holds exactly one; else it names the repo of its oldest
// task that has one; else it stays NULL, as no rule says which repo it is of. An issue that names a
// repo keeps it. Each issue filled gets one updated event that sets its `repo_id`, stamped at its own
// last change so its updated_at stays as it was, and a rebuild from events gives the same rows. No
// column changes. Nothing here reads today's projection code, so a later change to a table never
// changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

type Row = { id: string; repo_id: string | null; updated_at: string };

// One query applies the rules in order: the remote's repo, the only repo, the oldest task's repo.
const REPO_OF_ISSUES_SQL = `
SELECT i.id, i.updated_at, coalesce(
  (SELECT r.repo_id FROM remotes r WHERE r.id = i.remote),
  CASE WHEN (SELECT count(*) FROM repos) = 1 THEN (SELECT id FROM repos) END,
  (SELECT t.repo_id FROM tasks t WHERE t.issue_id = i.id AND t.repo_id IS NOT NULL ORDER BY t.created_at, t.id LIMIT 1)
) AS repo_id
FROM issues i
WHERE i.repo_id IS NULL
ORDER BY i.id
`;

/** Names the repo of each issue that names none, by the rules that hold for a new issue. */
export function upgradeIssueRepo(db: Database): void {
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const rows = db.query(REPO_OF_ISSUES_SQL).all() as Row[];
  for (const row of rows) {
    if (row.repo_id === null) continue;
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, 'issue', ?, 'updated', ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, row.id, JSON.stringify({ repo_id: row.repo_id }), row.updated_at);
    db.query("UPDATE issues SET repo_id = ? WHERE id = ?").run(row.repo_id, row.id);
  }
}

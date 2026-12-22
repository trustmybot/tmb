// Schema version 43: an issue keeps its status in GitHub's words in the nullable `issues.status`. Each
// local issue (no remote id) gets one updated event setting only its `status`, stamped at the row's own
// last change so its updated_at stays as it was, and the same column value: a closed issue is `done`; an
// open one is `in_progress` when it has a task in progress, in review, approved or failed, or a done
// task, else `backlog`. A mirrored issue stays NULL, as GitHub holds its truth; the next poll reads
// every issue again to bring it in, so the `issues` list forgets when it last read them all. A rebuild
// from events gives the same rows. Nothing here reads today's projection code, so a later change to a
// table never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const VERSION_43_SQL = `ALTER TABLE issues ADD COLUMN status TEXT CHECK (status IS NULL OR length(trim(status)) > 0);`;

// A task state that makes its open issue in progress: it started, and is not abandoned.
const STATUS_OF_LOCAL_ISSUES_SQL = `
SELECT i.id, i.updated_at,
  CASE
    WHEN i.state = 'closed' THEN 'done'
    WHEN EXISTS (SELECT 1 FROM tasks t WHERE t.issue_id = i.id AND t.state IN ('in_progress', 'in_review', 'approved', 'failed', 'done')) THEN 'in_progress'
    ELSE 'backlog'
  END AS status
FROM issues i
WHERE i.remote_id IS NULL
ORDER BY i.id
`;

/** Adds `issues.status`, gives each local issue one, and has the next poll read every published issue again. */
export function upgradeIssueStatus(db: Database): void {
  db.run(VERSION_43_SQL);
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const rows = db.query(STATUS_OF_LOCAL_ISSUES_SQL).all() as { id: string; updated_at: string; status: string }[];
  for (const row of rows) {
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, 'issue', ?, 'updated', ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, row.id, JSON.stringify({ status: row.status }), row.updated_at);
    db.query("UPDATE issues SET status = ? WHERE id = ?").run(row.status, row.id);
  }
  db.run("UPDATE sync_state SET full_pass_at = NULL WHERE list = 'issues'");
}

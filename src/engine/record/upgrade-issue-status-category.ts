// Schema version 49: an issue keeps the category GitHub puts its status in, in the nullable
// `issues.status_category`. Each local issue (no remote id) with a status gets one updated event setting
// only its `status_category`, stamped at the row's own last change so its updated_at stays as it was, and
// the same column value. A mirrored issue stays NULL, as GitHub holds its truth; the next poll reads every
// issue again to bring it in, so the `issues` list forgets when it last read them all. A rebuild from
// events gives the same rows. Nothing here reads today's projection code or lists, so a later change to
// either never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const VERSION_49_SQL = `ALTER TABLE issues ADD COLUMN status_category TEXT CHECK (status_category IS NULL OR length(trim(status_category)) > 0);`;

/** The category of each status a local issue can hold at this version, by GitHub's answer of 2026-12-22. */
const CATEGORIES: Readonly<Record<string, string>> = {
  draft: "backlog",
  backlog: "backlog",
  todo: "planned",
  in_progress: "started",
  in_review: "started",
  done: "completed",
  not_planned: "not_planned",
  duplicate: "duplicate",
};

/** Adds `issues.status_category`, gives each local issue its status's, and has the next poll read every mirrored issue again. */
export function upgradeIssueStatusCategory(db: Database): void {
  db.run(VERSION_49_SQL);
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const rows = db.query("SELECT id, status, updated_at FROM issues WHERE remote_id IS NULL AND status IS NOT NULL ORDER BY id").all() as { id: string; status: string; updated_at: string }[];
  for (const row of rows) {
    const category = CATEGORIES[row.status];
    if (category === undefined) continue;
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, 'issue', ?, 'updated', ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, row.id, JSON.stringify({ status_category: category }), row.updated_at);
    db.query("UPDATE issues SET status_category = ? WHERE id = ?").run(category, row.id);
  }
  db.run("UPDATE sync_state SET full_pass_at = NULL WHERE list = 'issues'");
}

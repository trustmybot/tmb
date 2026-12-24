// Schema version 53: a pull request linked to a feature branch or a task says how the link was made, in
// `link_source`: NULL exactly when it has none. Until this version tmb linked a pull request only as the
// one that delivers the work, so each linked row is marked `tmb`, by one updated event stamped at the
// row's own last change: its times stay as they were, and a rebuild from the events gives the same rows.
// Nothing here reads today's projection code or lists, so a later change to either never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

/** Adds `link_source` to `pull_requests` and marks each link already there. */
export function upgradeLinkSource(db: Database): void {
  db.run("ALTER TABLE pull_requests ADD COLUMN link_source TEXT");
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const linked = db.query("SELECT id, updated_at AS at FROM pull_requests WHERE feature_id IS NOT NULL OR task_id IS NOT NULL ORDER BY id").all() as { id: string; at: string }[];
  for (const row of linked) {
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, 'pull_request', ?, 'updated', ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, row.id, JSON.stringify({ link_source: "tmb" }), row.at);
    db.query("UPDATE pull_requests SET link_source = 'tmb' WHERE id = ?").run(row.id);
  }
}

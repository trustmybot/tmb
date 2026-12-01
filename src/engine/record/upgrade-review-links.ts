// Schema version 24 (trustmybot/tmb#406): a review names its task or its feature branch and the
// commit it judged, and `target_kind` and `target` go; a guard decision names its session and run;
// a run names the tmb that served it; and the word search reads tasks' titles and specs.
//
// `reviews` is rebuilt with every row and its id. A `branch` row keeps its feature branch and
// commit. A `commit` row names a task's id in `target` when tmb's truest review wrote it, and that
// task becomes its `task_id`; otherwise its target is the SHA it judged, which becomes its
// `commit_sha`, and its task is the one whose events ever set `commit_sha` to that SHA, the one that
// still holds it first. A commit no task ever held leaves both links empty: the one row shape the
// engine never writes. A row with no SHA anywhere keeps the empty text, as `commit_sha` is now NOT
// NULL. Each changed row gets an `updated` event made by tmb, stamped at the review's own time, so a
// rebuild from events gives the same rows; the fold reads the older events' `commit_sha` as empty
// until that event sets it. The links are checked when their transaction ends. Nothing here reads
// today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const REVIEWS_SQL = `
CREATE TABLE reviews_v24 (
  id           TEXT PRIMARY KEY,
  run_id       TEXT REFERENCES runs(id),
  feature_id   TEXT REFERENCES features(id),
  task_id      TEXT REFERENCES tasks(id) DEFERRABLE INITIALLY DEFERRED,
  carried_from TEXT REFERENCES reviews(id),
  commit_sha   TEXT NOT NULL,
  verdict      TEXT NOT NULL,
  findings     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(findings)),
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  CHECK (task_id IS NULL OR feature_id IS NULL)
);
INSERT INTO reviews_v24 (id, run_id, feature_id, task_id, carried_from, commit_sha, verdict, findings, created_by, created_at)
  SELECT id, run_id, feature_id, task_id, carried_from, commit_sha, verdict, findings, created_by, created_at FROM reviews;
DROP TABLE reviews;
ALTER TABLE reviews_v24 RENAME TO reviews;
CREATE INDEX idx_reviews_feature ON reviews(feature_id, id);
CREATE INDEX idx_reviews_task ON reviews(task_id, id);
`;

const OTHER_SQL = `
ALTER TABLE guard_decisions ADD COLUMN session_id TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE guard_decisions ADD COLUMN run_id TEXT REFERENCES runs(id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX idx_guard_decisions_session ON guard_decisions(session_id, id);
CREATE INDEX idx_guard_decisions_run ON guard_decisions(run_id, id);
ALTER TABLE runs ADD COLUMN tmb_version TEXT;
DELETE FROM search WHERE record_kind = 'task';
INSERT INTO search (record_kind, record_id, issue_id, title, body) SELECT 'task', id, issue_id, title, spec FROM tasks ORDER BY id;
`;

type ReviewRow = { id: string; target_kind: string; target: string; feature_id: string | null; commit_sha: string | null; at: string };

/** Links each review to its task or feature branch and the commit it judged, then reshapes the tables of v24. */
export function upgradeReviewLinks(db: Database): void {
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  db.run("ALTER TABLE reviews ADD COLUMN task_id TEXT");
  const isTask = (id: string): boolean => db.query("SELECT 1 FROM tasks WHERE id = ?").get(id) !== null;
  // The task that still holds the commit, else the newest one whose events ever set it.
  const taskHolding = (sha: string): string | null => {
    const holder = db.query("SELECT id FROM tasks WHERE commit_sha = ? ORDER BY id LIMIT 1").get(sha) as { id: string } | null;
    if (holder !== null) return holder.id;
    const held = db
      .query(
        `SELECT e.record_id AS id FROM events e JOIN tasks t ON t.id = e.record_id
          WHERE e.record_kind = 'task' AND e.type IN ('created', 'updated') AND json_extract(e.data, '$.commit_sha') = ?
          ORDER BY e.id DESC LIMIT 1`,
      )
      .get(sha) as { id: string } | null;
    return held?.id ?? null;
  };

  const reviews = db.query("SELECT id, target_kind, target, feature_id, commit_sha, created_at AS at FROM reviews ORDER BY id").all() as ReviewRow[];
  for (const review of reviews) {
    const change: { task_id?: string; commit_sha?: string } = {};
    if (review.target_kind === "commit") {
      const truest = isTask(review.target);
      const sha = review.commit_sha ?? (truest ? "" : review.target);
      if (sha !== review.commit_sha) change.commit_sha = sha;
      // A row that names a feature branch keeps it: a review names one of the two.
      const task = review.feature_id !== null ? null : truest ? review.target : sha === "" ? null : taskHolding(sha);
      if (task !== null) change.task_id = task;
    } else if (review.commit_sha === null) {
      change.commit_sha = "";
    }
    if (Object.keys(change).length === 0) continue;
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, 'review', ?, 'updated', ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, review.id, JSON.stringify(change), review.at);
    db.query("UPDATE reviews SET task_id = coalesce(?, task_id), commit_sha = coalesce(?, commit_sha) WHERE id = ?").run(change.task_id ?? null, change.commit_sha ?? null, review.id);
  }
  db.run(REVIEWS_SQL);
  db.run(OTHER_SQL);
}

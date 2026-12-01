// Schema version 23: a `sessions` table, one row per host session, and the records an agent writes
// name the session it acted in (trustmybot/tmb#63): `events.actor_session`, `tasks.session_id` and
// `runs.session_id`, NULL on every row written before. `freezes.session_id` was a free text and
// becomes a foreign key to `sessions`: the table is rebuilt with every row and its id, and a value
// no session row matches, as every one does here since the table starts empty, is set to NULL by an
// `updated` event made by tmb, stamped at the freeze's own time, so a rebuild from events gives the
// same rows. The links are checked when their transaction ends, as a rebuild replays the freeze's
// created event before the event that clears it. Nothing here reads today's projection code, so a
// later change to a table never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const SESSIONS_SQL = `
CREATE TABLE sessions (
  id              TEXT PRIMARY KEY,
  host            TEXT NOT NULL CHECK (length(trim(host)) > 0),
  host_session_id TEXT NOT NULL CHECK (length(trim(host_session_id)) > 0),
  role            TEXT NOT NULL CHECK (length(trim(role)) > 0),
  parent_id       TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  started_at      TEXT NOT NULL,
  ended_at        TEXT,
  cost            TEXT CHECK (cost IS NULL OR json_valid(cost)),
  tmb_version     TEXT NOT NULL CHECK (length(trim(tmb_version)) > 0),
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (host, host_session_id)
);
ALTER TABLE events ADD COLUMN actor_session TEXT CHECK (actor_session IS NULL OR actor_kind = 'agent');
ALTER TABLE tasks ADD COLUMN session_id TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE runs ADD COLUMN session_id TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX idx_tasks_session ON tasks(session_id, id);
CREATE INDEX idx_runs_session ON runs(session_id, id);
`;

const FREEZES_SQL = `
CREATE TABLE freezes_v23 (
  id         TEXT PRIMARY KEY,
  reason     TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  session_id TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  lifted_by  TEXT CHECK (lifted_by IS NULL OR json_valid(lifted_by)),
  lifted_at  TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
INSERT INTO freezes_v23 (id, reason, session_id, lifted_by, lifted_at, created_by, created_at)
  SELECT id, reason, session_id, lifted_by, lifted_at, created_by, created_at FROM freezes;
DROP TABLE freezes;
ALTER TABLE freezes_v23 RENAME TO freezes;
`;

/** Adds `sessions` and the nullable session columns, and makes `freezes.session_id` a link, keeping every row. */
export function upgradeSessions(db: Database): void {
  db.run(SESSIONS_SQL);
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const unmatched = db
    .query("SELECT id, created_at AS at FROM freezes WHERE session_id IS NOT NULL AND session_id NOT IN (SELECT id FROM sessions) ORDER BY id")
    .all() as { id: string; at: string }[];
  for (const freeze of unmatched) {
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, 'freeze', ?, 'updated', ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, freeze.id, JSON.stringify({ session_id: null }), freeze.at);
    db.query("UPDATE freezes SET session_id = NULL WHERE id = ?").run(freeze.id);
  }
  db.run(FREEZES_SQL);
}

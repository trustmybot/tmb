// The schema step that lets a notice come from the user (trustmybot/tmb#1198): `messages.from_session` may be NULL, on a notice alone and
// only when the user made it. The table is rebuilt with every row, its id and its indexes, as SQLite cannot drop a NOT NULL in place;
// `deliveries` and the thread links point at it by name, so they hold as they were. No row changes, so no event is written.
// Nothing here reads today's projection code or lists, so a later change to either never changes this step.
import type { Database } from "bun:sqlite";

const REBUILD_SQL = `
CREATE TABLE messages_rebuilt (
  id           TEXT PRIMARY KEY,
  thread_id    TEXT NOT NULL REFERENCES messages(id) DEFERRABLE INITIALLY DEFERRED,
  kind         TEXT NOT NULL,
  from_session TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  to_session   TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  body         TEXT,
  about_event  TEXT REFERENCES events(id) DEFERRABLE INITIALLY DEFERRED,
  issue_id     TEXT REFERENCES issues(id) DEFERRABLE INITIALLY DEFERRED,
  state        TEXT,
  held_by      TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  CHECK (from_session IS NOT NULL OR (kind = 'notice' AND json_extract(created_by, '$.kind') IS 'human')),
  CHECK ((body IS NULL) <> (about_event IS NULL)),
  CHECK (about_event IS NULL OR kind = 'request'),
  CHECK (kind <> 'answer' OR to_session IS NOT NULL),
  CHECK (held_by IS NULL OR kind = 'request'),
  CHECK (state IS NOT 'working' OR held_by IS NOT NULL),
  CHECK (CASE kind
    WHEN 'notice' THEN coalesce(state, '') IN ('active', 'lifted')
    WHEN 'request' THEN coalesce(state, '') IN ('submitted', 'working', 'completed', 'canceled', 'failed', 'rejected')
    WHEN 'answer' THEN state IS NULL
    ELSE 0 END)
);
INSERT INTO messages_rebuilt (id, thread_id, kind, from_session, to_session, body, about_event, issue_id, state, held_by, created_by, created_at, updated_at)
  SELECT id, thread_id, kind, from_session, to_session, body, about_event, issue_id, state, held_by, created_by, created_at, updated_at FROM messages ORDER BY id;
DROP TABLE messages;
ALTER TABLE messages_rebuilt RENAME TO messages;
CREATE UNIQUE INDEX idx_messages_about_event ON messages(about_event) WHERE about_event IS NOT NULL AND state NOT IN ('canceled', 'rejected', 'failed');
CREATE INDEX idx_messages_thread ON messages(thread_id, id);
`;

/** Rebuilds `messages` with a nullable `from_session`, NULL only on a notice the user made, keeping every row. */
export function upgradeUserNotices(db: Database): void {
  db.run(REBUILD_SQL);
}

// Schema version 69: what planner sessions need to hear of the news and to talk to each other (trustmybot/tmb#1146). A session
// keeps its name, which no other session has in any case, where it came from, the name its host gave last and the session it took over from, each NULL on every older row. A `messages` table holds the
// notices, requests and answers between sessions, and a `deliveries` table what each session is to be told of, both empty.
// No row changes, so no event is written. The meta keys `planner_told_through` and `pending_told_through` stay as they are.
// The links are checked when their transaction ends, as a rebuild empties `sessions` and `messages` while `deliveries` keeps its rows.
// Nothing here reads today's projection code or lists, so a later change to either never changes this step.
import type { Database } from "bun:sqlite";

const MESSAGES_SQL = `
ALTER TABLE sessions ADD COLUMN name TEXT;
ALTER TABLE sessions ADD COLUMN name_source TEXT;
ALTER TABLE sessions ADD COLUMN host_name TEXT;
ALTER TABLE sessions ADD COLUMN continues_id TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX idx_sessions_name ON sessions(name COLLATE NOCASE) WHERE name IS NOT NULL;
CREATE UNIQUE INDEX idx_sessions_continues ON sessions(continues_id) WHERE continues_id IS NOT NULL;
CREATE TABLE messages (
  id           TEXT PRIMARY KEY,
  thread_id    TEXT NOT NULL REFERENCES messages(id) DEFERRABLE INITIALLY DEFERRED,
  kind         TEXT NOT NULL,
  from_session TEXT NOT NULL REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  to_session   TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  body         TEXT,
  about_event  TEXT REFERENCES events(id) DEFERRABLE INITIALLY DEFERRED,
  issue_id     TEXT REFERENCES issues(id) DEFERRABLE INITIALLY DEFERRED,
  state        TEXT,
  held_by      TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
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
CREATE UNIQUE INDEX idx_messages_about_event ON messages(about_event) WHERE about_event IS NOT NULL AND state NOT IN ('canceled', 'rejected', 'failed');
CREATE INDEX idx_messages_thread ON messages(thread_id, id);
CREATE TABLE deliveries (
  session_id TEXT NOT NULL REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  event_id   TEXT NOT NULL REFERENCES events(id) DEFERRABLE INITIALLY DEFERRED,
  message_id TEXT REFERENCES messages(id) DEFERRABLE INITIALLY DEFERRED,
  rule       TEXT,
  created_at TEXT NOT NULL,
  told_at    TEXT,
  UNIQUE (session_id, event_id),
  CHECK ((rule IS NULL) <> (message_id IS NULL))
);
CREATE INDEX idx_deliveries_untold ON deliveries(session_id) WHERE told_at IS NULL;
CREATE INDEX idx_deliveries_event ON deliveries(event_id, told_at);
CREATE INDEX idx_deliveries_message ON deliveries(message_id);
CREATE INDEX idx_events_actor_session ON events(actor_session, at);
`;

/** Adds the four nullable columns to `sessions`, the `messages` and `deliveries` tables, empty, and the index that finds when a session last wrote. */
export function upgradeMessages(db: Database): void {
  db.run(MESSAGES_SQL);
}

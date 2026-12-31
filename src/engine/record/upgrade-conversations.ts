// Schema version 79: a `conversations` table, one row per conversation the user has with a planner, above the sessions its host keeps
// of it. The address, the shown name and the labels move there from `sessions`, whose rows name their conversation in its place. The
// sessions that `continues_id` links are one conversation, with what its newest session holds; every other planner session has its own.
// `sessions.apart` says whether a session is in use on its own, which nothing says of an older one.
// Each row and each link is made by one event, so a rebuild from the events gives the same rows. A session that is no planner's gets
// none; one whose older events set a column that goes gets an event too, as a rebuild no longer counts those events as its changes.
// Nothing here reads today's projection code or lists, so a later change to either never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const ADDED_SQL = `
CREATE TABLE conversations (
  id                   TEXT PRIMARY KEY,
  host                 TEXT NOT NULL,
  host_conversation_id TEXT,
  name                 TEXT,
  name_source          TEXT,
  host_name            TEXT,
  areas                TEXT CHECK (areas IS NULL OR json_valid(areas)),
  created_by           TEXT NOT NULL,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_conversations_name ON conversations(name COLLATE NOCASE) WHERE name IS NOT NULL;
CREATE UNIQUE INDEX idx_conversations_host ON conversations(host, host_conversation_id) WHERE host_conversation_id IS NOT NULL;
ALTER TABLE sessions ADD COLUMN conversation_id TEXT REFERENCES conversations(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE sessions ADD COLUMN apart INTEGER CHECK (apart IN (0, 1));
CREATE INDEX idx_sessions_conversation ON sessions(conversation_id);
`;

const DROPPED_SQL = `
DROP INDEX idx_sessions_name;
DROP INDEX idx_sessions_continues;
ALTER TABLE sessions DROP COLUMN name;
ALTER TABLE sessions DROP COLUMN name_source;
ALTER TABLE sessions DROP COLUMN host_name;
ALTER TABLE sessions DROP COLUMN areas;
ALTER TABLE sessions DROP COLUMN continues_id;
`;

const PLANNERS_SQL = `
SELECT id, host, name, name_source, host_name, areas, continues_id FROM sessions
WHERE role = 'planner' AND NOT EXISTS (
  SELECT 1 FROM events WHERE events.record_id = sessions.id AND events.type = 'created'
    AND coalesce(json_extract(events.data, '$.started_in_task'), json_extract(events.data, '$.started_in_review')) IS NOT NULL
) ORDER BY id`;

const OTHERS_CHANGED_SQL = `
SELECT id FROM sessions WHERE conversation_id IS NULL AND EXISTS (
  SELECT 1 FROM events, json_each(events.data) AS field WHERE events.record_id = sessions.id AND events.type = 'updated'
    AND field.key IN ('name', 'name_source', 'host_name', 'areas', 'continues_id')
) ORDER BY id`;

type Planner = { id: string; host: string; name: string | null; name_source: string | null; host_name: string | null; areas: string | null; continues_id: string | null };

/** The planner sessions `newest` carries on, one after another, with itself. */
function chainOf(newest: Planner, byId: ReadonlyMap<string, Planner>): Planner[] {
  const chain: Planner[] = [];
  for (let session: Planner | undefined = newest; session !== undefined; session = session.continues_id === null ? undefined : byId.get(session.continues_id)) chain.unshift(session);
  return chain;
}

/** Adds the `conversations` table of v78 with a row for each chain of planner sessions, links the sessions to it and drops the columns that moved. */
export function upgradeConversations(db: Database): void {
  db.run(ADDED_SQL);
  const planners = db.query(PLANNERS_SQL).all() as Planner[];
  const byId = new Map(planners.map((session) => [session.id, session]));
  const continued = new Set(planners.map(({ continues_id }) => continues_id));
  const now = new Date().toISOString();
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const addEvent = (kind: string, record: string, type: string, data: Record<string, unknown>): void => {
    lastEvent = newId(lastEvent);
    db.query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, ?, ?, ?, ?, 'tmb', NULL, NULL, 'upgrade', ?)").run(lastEvent, kind, record, type, JSON.stringify(data), now);
  };
  const link = (session: string, conversation: string | null): void => {
    addEvent("session", session, "updated", { conversation_id: conversation });
    db.query("UPDATE sessions SET conversation_id = ?, updated_at = ? WHERE id = ?").run(conversation, now, session);
  };

  for (const newest of planners.filter(({ id }) => !continued.has(id))) {
    const id = newId(lastEvent);
    lastEvent = id;
    const { host, name, name_source, host_name } = newest;
    const areas = newest.areas === null ? null : (JSON.parse(newest.areas) as unknown);
    addEvent("conversation", id, "created", { host, name, name_source, host_name, areas });
    db.query("INSERT INTO conversations (id, host, name, name_source, host_name, areas, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
      id, host, name, name_source, host_name, areas === null ? null : JSON.stringify(areas), JSON.stringify({ kind: "tmb", source: "upgrade" }), now, now,
    );
    for (const session of chainOf(newest, byId)) link(session.id, id);
  }
  for (const { id } of db.query(OTHERS_CHANGED_SQL).all() as { id: string }[]) link(id, null);
  db.run(DROPPED_SQL);
}

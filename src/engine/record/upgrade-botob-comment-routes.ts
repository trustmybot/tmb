// Schema version 80: a `botob_comment_routes` table, one row per comment on the remote and session whose wake goes through BoToB, empty on
// an upgraded record. No row changes, so no event is written. Its link to a session is checked when its transaction ends, as a rebuild
// empties `sessions` while this table keeps its rows.
import type { Database } from "bun:sqlite";

const BOTOB_COMMENT_ROUTES_SQL = `
CREATE TABLE botob_comment_routes (
  event_id    TEXT NOT NULL REFERENCES events(id) DEFERRABLE INITIALLY DEFERRED,
  session_id  TEXT NOT NULL REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  name        TEXT NOT NULL,
  binding_ref TEXT NOT NULL,
  scope       TEXT NOT NULL,
  event_key   TEXT NOT NULL,
  claimed_at  TEXT,
  enqueue     TEXT,
  delivery    TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (event_id, session_id),
  UNIQUE (event_key, scope, name),
  CHECK (claimed_at IS NOT NULL OR (enqueue IS NULL AND delivery IS NULL))
);
CREATE INDEX idx_botob_comment_routes_session ON botob_comment_routes(session_id, event_id);
CREATE INDEX idx_botob_comment_routes_claimed ON botob_comment_routes(claimed_at) WHERE claimed_at IS NOT NULL;
`;

/** Adds the empty `botob_comment_routes` table. */
export function upgradeBotobCommentRoutes(db: Database): void {
  db.run(BOTOB_COMMENT_ROUTES_SQL);
}

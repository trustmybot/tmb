// Schema version 77: a `message_routes` table, one row per request whose wake goes through another program than tmb, empty on an
// upgraded record. No row changes, so no event is written. Its links are checked when their transaction ends, as a rebuild empties
// `messages` and `sessions` while this table keeps its rows.
import type { Database } from "bun:sqlite";

const MESSAGE_ROUTES_SQL = `
CREATE TABLE message_routes (
  message_id TEXT PRIMARY KEY NOT NULL REFERENCES messages(id) DEFERRABLE INITIALLY DEFERRED,
  session_id TEXT NOT NULL REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  transport  TEXT NOT NULL,
  outcome    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

/** Adds the empty `message_routes` table. */
export function upgradeMessageRoutes(db: Database): void {
  db.run(MESSAGE_ROUTES_SQL);
}

import type { Database } from "bun:sqlite";

const BOTOB_DELIVERY_SQL = `
CREATE TABLE botob_bindings (
  session_id      TEXT PRIMARY KEY NOT NULL REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  host_session_id TEXT NOT NULL,
  name            TEXT NOT NULL,
  binding_ref     TEXT NOT NULL,
  scope           TEXT NOT NULL,
  verified_at     TEXT NOT NULL
);

CREATE TABLE botob_wake_routes (
  message_id  TEXT NOT NULL REFERENCES messages(id) DEFERRABLE INITIALLY DEFERRED,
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
  PRIMARY KEY (message_id, session_id),
  UNIQUE (event_key, scope, name),
  CHECK (claimed_at IS NOT NULL OR (enqueue IS NULL AND delivery IS NULL))
);
CREATE INDEX idx_botob_wake_routes_session ON botob_wake_routes(session_id, message_id);
CREATE INDEX idx_botob_wake_routes_claimed ON botob_wake_routes(claimed_at) WHERE claimed_at IS NOT NULL;
`;

export function upgradeBotobDelivery(db: Database): void {
  db.run(BOTOB_DELIVERY_SQL);
}

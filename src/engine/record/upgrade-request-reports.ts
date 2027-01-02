// Schema version 86: a `request_reports` table, one row per request that the provider itself reported on after it was answered, empty on
// an upgraded record. It is not folded from events, for the reason `model_requests` is not (upgrade-model-requests.ts), so a rebuild
// leaves it alone and its link to `runs` is checked when a transaction ends. `request_id` has no text type of its own, as in
// `model_requests`: request-ids.ts keeps an id the same way in both, so that the two join on plain equality.
// `provider_request_id` is the id the provider itself gives the request, which a host may keep beside the one it is held by.
import type { Database } from "bun:sqlite";

const REQUEST_REPORTS_SQL = `
CREATE TABLE request_reports (
  provider             TEXT NOT NULL,
  request_id           BLOB NOT NULL,
  provider_request_id  TEXT NOT NULL,
  run_id               TEXT NOT NULL REFERENCES runs(id) DEFERRABLE INITIALLY DEFERRED,
  served_by            TEXT,
  model                TEXT,
  upstream_id          TEXT,
  tier                 TEXT,
  region               TEXT,
  cost_usd             REAL,
  input_tokens         INTEGER,
  output_tokens        INTEGER,
  reasoning_tokens     INTEGER,
  cache_read_tokens    INTEGER,
  first_token_ms       INTEGER,
  generation_ms        INTEGER,
  finish_reason        TEXT,
  native_finish_reason TEXT,
  quantization         TEXT,
  attempts             INTEGER,
  made_at              INTEGER,
  details              TEXT CHECK (details IS NULL OR json_valid(details)),
  PRIMARY KEY (provider, request_id)
) WITHOUT ROWID;
CREATE INDEX idx_request_reports_run ON request_reports(run_id);
`;

/** Adds the empty `request_reports` table. */
export function upgradeRequestReports(db: Database): void {
  db.run(REQUEST_REPORTS_SQL);
}

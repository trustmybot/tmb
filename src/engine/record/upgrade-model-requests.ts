// Schema version 80 (trustmybot/tmb#1436): one row per request a model answered, so that a usage can be traced to its requests and none
// is counted twice.
// - `model_requests`: one row per request, under its source and its id there. The key is the table itself (WITHOUT ROWID), which takes
//   less space than a rowid table with a unique index beside it. `request_id` has no text type of its own, as model-requests.ts keeps an
//   id of a known form packed in bytes.
// - `usage_groups`: what many requests share, each combination once: a NULL is a value like any other there, so the unique indexes read
//   it as an empty text or -1. There is one index per kind of owner, which also finds an owner's groups when a rebuild empties `runs`
//   and `sessions`.
// - `request_sources`: where an id is unique, a host or one transcript of it, so that a request names both in one small number.
// None is folded from events, as `prices` is not: a request never changes once it is answered, and an event for each would take about ten
// times its row. So a rebuild leaves them alone, and their links to `runs` and `sessions` are checked when their transaction ends. All
// three start empty. Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const SHARED = "host, model, coalesce(provider, ''), coalesce(billing, ''), coalesce(tier, ''), coalesce(region, ''), coalesce(prompt_over, -1), coalesce(prompt_up_to, -1)";

const MODEL_REQUESTS_SQL = `
CREATE TABLE request_sources (
  id         INTEGER PRIMARY KEY,
  host       TEXT NOT NULL,
  transcript TEXT
);
CREATE UNIQUE INDEX idx_request_sources_host ON request_sources(host, coalesce(transcript, ''));

CREATE TABLE usage_groups (
  id           INTEGER PRIMARY KEY,
  run_id       TEXT REFERENCES runs(id) DEFERRABLE INITIALLY DEFERRED,
  session_id   TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  host         TEXT NOT NULL,
  model        TEXT NOT NULL,
  provider     TEXT,
  billing      TEXT,
  tier         TEXT,
  region       TEXT,
  prompt_over  INTEGER,
  prompt_up_to INTEGER,
  CHECK ((run_id IS NULL) <> (session_id IS NULL))
);
CREATE UNIQUE INDEX idx_usage_groups_run ON usage_groups(run_id, ${SHARED}) WHERE run_id IS NOT NULL;
CREATE UNIQUE INDEX idx_usage_groups_session ON usage_groups(session_id, ${SHARED}) WHERE session_id IS NOT NULL;

CREATE TABLE model_requests (
  source_id             INTEGER NOT NULL REFERENCES request_sources(id),
  request_id            BLOB NOT NULL,
  group_id              INTEGER NOT NULL REFERENCES usage_groups(id),
  first_at              INTEGER,
  last_at               INTEGER,
  input_tokens          INTEGER NOT NULL,
  output_tokens         INTEGER NOT NULL,
  cache_read_tokens     INTEGER NOT NULL,
  cache_write_tokens    INTEGER NOT NULL,
  cache_write_5m_tokens INTEGER,
  cache_write_1h_tokens INTEGER,
  is_total              INTEGER NOT NULL DEFAULT 0 CHECK (is_total IN (0, 1)),
  PRIMARY KEY (source_id, request_id)
) WITHOUT ROWID;
CREATE INDEX idx_model_requests_group ON model_requests(group_id);
`;

/** Adds the empty `request_sources`, `usage_groups` and `model_requests`. */
export function upgradeModelRequests(db: Database): void {
  db.run(MODEL_REQUESTS_SQL);
}

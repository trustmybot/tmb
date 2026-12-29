// Schema version 76: three tables for the models that ran (trustmybot/tmb#1348).
// - `models`: one row per model ID a run or a session names. It is a reference table outside the events, as `prices` is: its names
//   come from the running tmb's own table of names, which a rebuild by an older build would lose. The write path adds a row in the
//   transaction of the event that first names the ID, and a rebuild leaves the table alone.
// - `model_builds`: one row per exact build of a local model. It is reference too: a fact about a file a server holds, not state of the
//   project. A rebuild leaves it alone, so the ids the events name stay valid.
// - `local_runs`: what is known of one run a local server served. It is state of that run, so it is a projection: `local_run` in a run's
//   updated event, folded in projections.ts.
// Every ID the runs and sessions held name gets a row with no names, which the open that ran this step fills (models.ts). The other two
// tables start empty, as no older tmb knew a build. No projection held changes, so no event is written. Nothing here reads today's
// names, lists or projection code, so a later change to any of them never changes this step.
import type { Database } from "bun:sqlite";

const MODELS_SQL = `
CREATE TABLE models (
  id      TEXT PRIMARY KEY NOT NULL CHECK (trim(id) <> ''),
  family  TEXT,
  model   TEXT,
  version TEXT
);

CREATE TABLE model_builds (
  id             TEXT PRIMARY KEY,
  model_id       TEXT NOT NULL REFERENCES models(id),
  digest         TEXT,
  quantization   TEXT,
  format         TEXT,
  size_bytes     INTEGER,
  parameter_size TEXT,
  architecture   TEXT,
  max_context    INTEGER
);
CREATE INDEX idx_model_builds_model ON model_builds(model_id, id);

CREATE TABLE local_runs (
  run_id                  TEXT PRIMARY KEY NOT NULL REFERENCES runs(id),
  build_id                TEXT REFERENCES model_builds(id),
  server                  TEXT,
  server_version          TEXT,
  server_engine           TEXT,
  server_address          TEXT,
  context_window          INTEGER,
  sampling                TEXT CHECK (sampling IS NULL OR (json_valid(sampling) AND json_type(sampling) = 'object')),
  gpu_share               REAL CHECK (gpu_share IS NULL OR gpu_share BETWEEN 0 AND 1),
  chip                    TEXT,
  memory_bytes            INTEGER,
  os                      TEXT,
  read_tokens_per_second  REAL,
  write_tokens_per_second REAL,
  load_ms                 REAL,
  server_answer           TEXT CHECK (server_answer IS NULL OR json_valid(server_answer))
);
CREATE INDEX idx_local_runs_build ON local_runs(build_id, run_id);

WITH costs AS (
  SELECT CASE WHEN json_valid(cost) THEN cost END AS cost FROM runs
  UNION ALL SELECT CASE WHEN json_valid(cost) THEN cost END FROM sessions
), named AS (
  SELECT model AS id FROM runs
  UNION SELECT CASE
    WHEN json_type(costs.cost) = 'array' AND entry.type = 'object' THEN json_extract(entry.value, '$.model')
    WHEN json_type(costs.cost) = 'object' AND entry.key = 'model' THEN entry.value END
  FROM costs, json_each(costs.cost) AS entry
)
INSERT INTO models (id) SELECT id FROM named WHERE typeof(id) = 'text' AND trim(id) <> '' AND id <> '<synthetic>' ORDER BY id;
`;

/** Adds `models` with a row for each ID the runs and sessions held name, and the empty `model_builds` and `local_runs`. */
export function upgradeModels(db: Database): void {
  db.run(MODELS_SQL);
}

// Schema version 82: a gate decision in the log is a refusal, a call allowed without judging it or an allow that turned down the claim of a start line, and what else is known of the gate's calls is kept outside it. A
// `pending_gate_calls` table holds each call the gate has not answered yet, and an `allowed_gate_calls` table the newest allowed call of
// each kind, both empty on an upgraded record. Every decision recorded before, allowed ones and pending ones too, stays as it is, so no
// event is written. The links to a session and a run are checked when their transaction ends, as a rebuild empties `sessions` and `runs`
// while these tables keep their rows.
import type { Database } from "bun:sqlite";

const GATE_CALLS_SQL = `
CREATE TABLE pending_gate_calls (
  id         TEXT PRIMARY KEY NOT NULL,
  event      TEXT NOT NULL,
  session_id TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE allowed_gate_calls (
  session_id    TEXT REFERENCES sessions(id) DEFERRABLE INITIALLY DEFERRED,
  type          TEXT NOT NULL,
  run_id        TEXT REFERENCES runs(id) DEFERRABLE INITIALLY DEFERRED,
  role          TEXT,
  task_id       TEXT,
  host_agent_id TEXT,
  last_at       TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_allowed_gate_calls_kind ON allowed_gate_calls(type, coalesce(session_id, ''), coalesce(run_id, ''), coalesce(role, ''), coalesce(task_id, ''), coalesce(host_agent_id, ''));
CREATE INDEX idx_allowed_gate_calls_session ON allowed_gate_calls(session_id, type);
CREATE INDEX idx_allowed_gate_calls_run ON allowed_gate_calls(run_id);
`;

/** Adds the empty `pending_gate_calls` and `allowed_gate_calls` tables. */
export function upgradeGateCalls(db: Database): void {
  db.run(GATE_CALLS_SQL);
}

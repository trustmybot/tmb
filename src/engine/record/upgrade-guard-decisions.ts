// Schema version 22: a guard decision is written `asked` before the gate's work and answered once
// (trustmybot/tmb#445), so `guard_decisions.reason` is empty while it is asked and the row keeps an
// `updated_at`. The table is rebuilt with every row and its id; each row's `updated_at` is its
// `created_at`, as a rebuild from its one created event gives, so no event is written. Nothing here
// reads today's projection code, so a later change to the table never changes this step.
import type { Database } from "bun:sqlite";

const REBUILD_SQL = `
CREATE TABLE guard_decisions_v22 (
  id         TEXT PRIMARY KEY,
  event      TEXT NOT NULL,
  decision   TEXT NOT NULL,
  reason     TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
INSERT INTO guard_decisions_v22 (id, event, decision, reason, created_by, created_at, updated_at)
  SELECT id, event, decision, reason, created_by, created_at, created_at FROM guard_decisions;
DROP TABLE guard_decisions;
ALTER TABLE guard_decisions_v22 RENAME TO guard_decisions;
`;

/** Rebuilds `guard_decisions` with a nullable `reason` and an `updated_at`, keeping every row. */
export function upgradeGuardDecisions(db: Database): void {
  db.run(REBUILD_SQL);
}

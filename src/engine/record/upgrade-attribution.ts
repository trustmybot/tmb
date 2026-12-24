// Schema version 51: a mirrored issue, comment and pull request keep whose decision their remote
// post's last line says it is, in `decided_by`, and the planner's family in `agent_family`. Both are
// nullable and stay NULL on older rows until the post next changes on the remote, so no row changes
// and no event is written. Nothing here reads today's projection code or lists, so a later change to
// either never changes this step.
import type { Database } from "bun:sqlite";

/** Adds `decided_by` and `agent_family` to `issues`, `comments` and `pull_requests`. */
export function upgradeAttribution(db: Database): void {
  for (const table of ["issues", "comments", "pull_requests"]) {
    db.run(`ALTER TABLE ${table} ADD COLUMN decided_by TEXT CHECK (decided_by IS NULL OR decided_by IN ('human', 'planner'));`);
    db.run(`ALTER TABLE ${table} ADD COLUMN agent_family TEXT CHECK (agent_family IS NULL OR length(trim(agent_family)) > 0);`);
  }
}

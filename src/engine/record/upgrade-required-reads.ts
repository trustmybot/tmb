// Schema version 44: the record reads what an issue or a pull request may be required to carry. An issue
// keeps its GitHub issue fields in `issues.fields`, a JSON object of field name to value as text; a pull
// request keeps its `labels` and `assignees`, JSON lists, and its `milestone_id`; a session keeps the
// `areas` it owns, a JSON list of labels. A pull request also
// keeps `closes_read`, 1 once a read gave its closing issues, since `closes` is an empty list until then,
// and `remote_created_at`, when it was opened on the remote. Each column is nullable: NULL means not read yet, so no row
// changes and no event is written. The next poll reads every issue and pull request again to fill the
// existing rows, so those two lists forget when they were last read in full. Nothing here reads today's
// projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";

const VERSION_44_SQL = `
ALTER TABLE issues ADD COLUMN fields TEXT CHECK (fields IS NULL OR json_valid(fields));
ALTER TABLE pull_requests ADD COLUMN labels TEXT CHECK (labels IS NULL OR json_valid(labels));
ALTER TABLE pull_requests ADD COLUMN assignees TEXT CHECK (assignees IS NULL OR json_valid(assignees));
ALTER TABLE pull_requests ADD COLUMN milestone_id TEXT REFERENCES milestones(id);
ALTER TABLE pull_requests ADD COLUMN closes_read INTEGER CHECK (closes_read IN (0, 1));
ALTER TABLE pull_requests ADD COLUMN remote_created_at TEXT;
ALTER TABLE sessions ADD COLUMN areas TEXT CHECK (areas IS NULL OR json_valid(areas));
`;

/** Adds the columns of what an item carries, and has the next poll read every issue and pull request again. */
export function upgradeRequiredReads(db: Database): void {
  db.run(VERSION_44_SQL);
  db.run("UPDATE sync_state SET full_pass_at = NULL WHERE list IN ('issues', 'pull_requests')");
}

// The milestones as every read of the dashboard lists them.
import type { Milestone, Row } from "../answers/index.ts";
import { CHOSEN_ID, PROJECT_FOLDER, type RecordReader } from "./record-reader.ts";

export const MILESTONE_SQL = `
SELECT m.id, m.title, m.description, m.due_on, m.state, m.updated_at, m.remote_id IS NOT NULL AS mirrored, r.url AS remote, nullif(p.path, '${PROJECT_FOLDER}') AS repo,
  COALESCE(n.open_issues, 0) AS open_issues, COALESCE(n.closed_issues, 0) AS closed_issues
FROM milestones m JOIN repos p ON p.id = m.repo_id LEFT JOIN remotes r ON r.id = m.remote
LEFT JOIN (
  SELECT milestone_id, count(*) FILTER (WHERE state = 'open') AS open_issues, count(*) FILTER (WHERE state <> 'open') AS closed_issues
  FROM issues WHERE milestone_id IS NOT NULL GROUP BY milestone_id
) n ON n.milestone_id = m.id`;
export const milestoneRow = (row: Row): Milestone => ({ ...(row as Milestone), mirrored: row.mirrored === 1 });
const MILESTONE_IN_REPO = `m.repo_id = ${CHOSEN_ID}`;
/** A milestone deleted on its remote stays in the record, marked gone, and no page shows it. */
export const MILESTONE_PRESENT = "m.remote_gone_at IS NULL";

/** The milestones of `repo`, or of every repo, by title. */
export const listedMilestones = (reader: RecordReader, repo?: string): Milestone[] =>
  reader.allIn(repo, MILESTONE_SQL, MILESTONE_IN_REPO, [MILESTONE_PRESENT], "ORDER BY m.title COLLATE NOCASE, m.id").map(milestoneRow);

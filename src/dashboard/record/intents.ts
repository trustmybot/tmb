// An issue's intent is the top-level issue its live parent links lead to, and every other row takes the intents of the
// issues it belongs to. Every page filters and groups by intent through this read alone.
import type { Database } from "bun:sqlite";

/** The top-level parent issue: why the issues below it are done. */
export type Intent = { id: string; title: string; state: string };

/** What a row belongs to, by the ids it names; none of them for a row that belongs to no issue. */
export type WorkRef = { issue?: unknown; feature?: unknown; pullRequest?: unknown };

export type WorkIntents = {
  /** Every intent of the record, by title. */
  all: Intent[];
  /** The intents of the issues a row belongs to, each once; empty for "No intent". */
  of: (work: WorkRef) => Intent[];
};

/**
 * Each linked issue with the last issue its walk up the parents reaches. An issue with several live parents follows its
 * oldest link, as the engine's `parentsOf` does; the walk never visits an issue twice, so a cycle ends it, and a link to an
 * issue the record does not hold counts as none. An issue in no live parent link has no row.
 */
const INTENT_SQL = `
WITH RECURSIVE parent_of AS (
  SELECT l.issue_id, l.target_id, min(l.id) FROM issue_links l JOIN issues child ON child.id = l.issue_id JOIN issues parent ON parent.id = l.target_id
  WHERE l.kind = 'parent' AND l.removed_at IS NULL GROUP BY l.issue_id
), walk(issue_id, at, depth, seen) AS (
  SELECT id, id, 0, json_array(id) FROM (SELECT issue_id AS id FROM parent_of UNION SELECT target_id FROM parent_of)
  UNION ALL
  SELECT w.issue_id, p.target_id, w.depth + 1, json_insert(w.seen, '$[#]', p.target_id)
  FROM walk w JOIN parent_of p ON p.issue_id = w.at
  WHERE NOT EXISTS (SELECT 1 FROM json_each(w.seen) s WHERE s.value = p.target_id)
), top AS (
  SELECT issue_id, at, max(depth) FROM walk GROUP BY issue_id
)
SELECT top.issue_id, i.id, i.title, i.state FROM top JOIN issues i ON i.id = top.at ORDER BY i.title COLLATE NOCASE, i.id`;

const FEATURE_ISSUES_SQL = "SELECT DISTINCT feature_id AS of, issue_id FROM tasks WHERE feature_id IS NOT NULL ORDER BY issue_id";

/** `numbered`: each mirrored issue with its remote and its number there, for the numbers a pull request closes. */
export const NUMBERED_ISSUES_SQL = `numbered AS MATERIALIZED (
  SELECT id, remote, CAST(substr(remote_url, instr(remote_url, '/issues/') + length('/issues/')) AS INTEGER) AS number FROM issues WHERE remote_url LIKE '%/issues/%'
)`;

/** A pull request's issues: its task's, its feature branch's tasks' and those it closes by their number on its remote. */
const PULL_REQUEST_ISSUES_SQL = `
WITH ${NUMBERED_ISSUES_SQL}
SELECT p.id AS of, t.issue_id FROM pull_requests p JOIN tasks t ON t.id = p.task_id
UNION SELECT p.id, t.issue_id FROM pull_requests p JOIN tasks t ON t.feature_id = p.feature_id
UNION SELECT p.id, n.id FROM pull_requests p, json_each(p.closes) c JOIN numbered n ON n.remote = p.remote AND n.number = c.value
ORDER BY 1, 2`;

/** Reads the intent of every issue; those of feature branches and pull requests are read when first asked for. */
export function workIntents(db: Database): WorkIntents {
  const rows = db.query(INTENT_SQL).all() as Array<Intent & { issue_id: string }>;
  const all = [...new Map(rows.map(({ issue_id: _, ...intent }) => [intent.id, intent])).values()];
  const byId = new Map(all.map((intent) => [intent.id, intent]));
  const ofIssue = new Map(rows.map((row) => [row.issue_id, byId.get(row.id)!]));
  const issuesIn = (sql: string) => {
    let read: Map<string, string[]> | undefined;
    return (id: unknown): string[] => {
      if (typeof id !== "string") return [];
      if (read === undefined) {
        read = new Map();
        for (const { of, issue_id } of db.query(sql).all() as Array<{ of: string; issue_id: string }>) read.set(of, [...(read.get(of) ?? []), issue_id]);
      }
      return read.get(id) ?? [];
    };
  };
  const issuesOfFeature = issuesIn(FEATURE_ISSUES_SQL);
  const issuesOfPullRequest = issuesIn(PULL_REQUEST_ISSUES_SQL);
  return {
    all,
    of: ({ issue, feature, pullRequest }) => [...new Set([...(typeof issue === "string" ? [issue] : []), ...issuesOfFeature(feature), ...issuesOfPullRequest(pullRequest)].flatMap((id) => ofIssue.get(id) ?? []))],
  };
}

/** Whether a row with these intents is among those chosen, null for "No intent"; an empty choice keeps every row. */
export const keepsIntents = (intents: readonly Intent[], chosen: ReadonlyArray<string | null>): boolean =>
  chosen.length === 0 || (intents.length === 0 ? chosen.includes(null) : intents.some(({ id }) => chosen.includes(id)));

/** Whether a choice of intents keeps the row that belongs to `work`; it reads nothing while none is chosen. */
export function intentFilter(db: Database, chosen: ReadonlyArray<string | null>): (work: WorkRef) => boolean {
  if (chosen.length === 0) return () => true;
  const intents = workIntents(db);
  return (work) => keepsIntents(intents.of(work), chosen);
}

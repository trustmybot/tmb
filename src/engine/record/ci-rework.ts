import type { EventLog } from "./event-log.ts";

export type ReviewedCIRework = {
  eventId: string;
  eventAt: string;
  taskId: string;
  branch: string | null;
  taskBranch: string | null;
  cause: "failed_check";
  pullRequestId: string;
  pullRequestUrl: string;
  checkId: string;
  remoteRunId: string;
  attempt: number;
  headCommit: string;
  checkName: string;
  conclusion: string;
  endedAt: string;
  checkUrl: string;
  reviewId: string;
  reviewAt: string;
  reviewVerdict: "pass";
  reviewFindings: unknown[];
  reviewTaskId: string | null;
  reviewFeatureId: string | null;
};

/** Explicit CI rework whose owning branch had a passing review of the failed head before the check finished. */
export function reviewedCIRework(log: EventLog): ReviewedCIRework[] {
  const rows = log.db.query(`
    WITH rework AS (
      SELECT e.id AS event_id, e.at AS event_at, e.record_id AS task_id,
        json_extract(e.data, '$.cause_ref') AS check_id
      FROM events e
      WHERE e.record_kind = 'task' AND json_extract(e.data, '$.cause') = 'failed_check'
        AND (e.type = 'created' OR (e.type = 'updated' AND json_extract(e.data, '$.state') = 'in_progress'))
    ), evidence AS (
      SELECT r.*, c.*, p.url AS pr_url, p.task_id AS owner_task, p.feature_id AS owner_feature,
        (SELECT v.id FROM reviews v
          WHERE v.commit_sha = c.head_commit
            AND ((p.task_id IS NOT NULL AND v.task_id = p.task_id)
              OR (p.feature_id IS NOT NULL AND v.feature_id = p.feature_id))
            AND julianday(v.created_at) <= julianday(c.ended_at)
          ORDER BY julianday(v.created_at) DESC, v.id DESC LIMIT 1) AS review_id
      FROM rework r JOIN failed_pull_request_checks c ON c.id = r.check_id
        JOIN pull_requests p ON p.id = c.pull_request_id
        JOIN tasks target ON target.id = r.task_id
        LEFT JOIN tasks owner ON owner.id = p.task_id
      WHERE p.task_id = target.id OR p.feature_id = target.feature_id
        OR (target.feature_id IS NULL AND owner.issue_id = target.issue_id AND owner.repo_id = target.repo_id)
    )
    SELECT e.event_id AS eventId, e.event_at AS eventAt, e.task_id AS taskId, coalesce(f.name, owner.branch) AS branch, t.branch AS taskBranch,
      'failed_check' AS cause, e.pull_request_id AS pullRequestId, e.pr_url AS pullRequestUrl,
      e.id AS checkId, e.remote_run_id AS remoteRunId, e.attempt, e.head_commit AS headCommit,
      e.name AS checkName, e.conclusion, e.ended_at AS endedAt, e.url AS checkUrl,
      v.id AS reviewId, v.created_at AS reviewAt, v.verdict AS reviewVerdict, v.findings AS reviewFindings, v.task_id AS reviewTaskId, v.feature_id AS reviewFeatureId
    FROM evidence e JOIN tasks t ON t.id = e.task_id JOIN reviews v ON v.id = e.review_id
      LEFT JOIN features f ON f.id = e.owner_feature
      LEFT JOIN tasks owner ON owner.id = e.owner_task
    WHERE v.verdict = 'pass'
    ORDER BY julianday(e.event_at), e.event_id
  `).all() as (Omit<ReviewedCIRework, "reviewFindings"> & { reviewFindings: string })[];
  return rows.map((row) => ({ ...row, reviewFindings: JSON.parse(row.reviewFindings) as unknown[] }));
}

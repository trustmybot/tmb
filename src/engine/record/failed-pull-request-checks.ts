import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";

export type NewFailedPullRequestCheck = {
  pullRequestId: string;
  remoteRunId: string;
  attempt: number;
  headCommit: string;
  name: string;
  conclusion: string;
  endedAt: string;
  url: string;
};

export type FailedPullRequestCheck = NewFailedPullRequestCheck & {
  id: string;
  createdAt: string;
};

const SELECT_CHECK = `SELECT id, pull_request_id AS pullRequestId, remote_run_id AS remoteRunId,
  attempt, head_commit AS headCommit, name, conclusion, ended_at AS endedAt, url, created_at AS createdAt
  FROM failed_pull_request_checks`;

export class FailedPullRequestCheckRepository {
  constructor(private readonly log: EventLog) {}

  ingest(actor: Actor, check: NewFailedPullRequestCheck): string {
    if (!Number.isSafeInteger(check.attempt) || check.attempt < 1) throw new Error("a check attempt must be a positive integer");
    for (const field of ["pullRequestId", "remoteRunId", "headCommit", "name", "conclusion", "endedAt", "url"] as const) {
      if (typeof check[field] !== "string" || check[field].trim().length === 0) throw new Error(`a check's ${field} must be a nonempty string`);
    }
    if (["success", "neutral", "skipped"].includes(check.conclusion.trim().toLowerCase())) throw new Error("a failed check cannot have a passing or neutral conclusion");
    return this.log.transaction(() => {
      const held = this.log.db.query(`${SELECT_CHECK} WHERE pull_request_id = ? AND remote_run_id = ? AND attempt = ? AND head_commit = ?`)
        .get(check.pullRequestId, check.remoteRunId, check.attempt, check.headCommit) as FailedPullRequestCheck | null;
      if (held !== null) return held.id;
      return this.log.create(actor, "failed_pull_request_check", {
        pull_request_id: check.pullRequestId,
        remote_run_id: check.remoteRunId,
        attempt: check.attempt,
        head_commit: check.headCommit,
        name: check.name,
        conclusion: check.conclusion,
        ended_at: check.endedAt,
        url: check.url,
      });
    });
  }

  get(id: string): FailedPullRequestCheck | null {
    return this.log.db.query(`${SELECT_CHECK} WHERE id = ?`).get(id) as FailedPullRequestCheck | null;
  }

  list(pullRequestId: string): FailedPullRequestCheck[] {
    return this.log.db.query(`${SELECT_CHECK} WHERE pull_request_id = ? ORDER BY id`).all(pullRequestId) as FailedPullRequestCheck[];
  }
}

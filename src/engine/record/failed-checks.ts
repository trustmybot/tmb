// The failed checks of tmb's own pull requests (trustmybot/tmb#864): one row per failed attempt, written
// by the syncer and only ever added, so a failure stays in the record when the pull request later passes.
import type { Actor } from "./actor.ts";
import { type EventLog, actorOf } from "./event-log.ts";

/** One failed attempt of a check, as the remote gives it. */
export type NewFailedCheck = {
  /** The remote's own id for the attempt: each attempt has its own. */
  remoteId: string;
  name: string;
  /** The commit it ran on. */
  headCommit: string;
  /** The remote's word for how it ended, in lowercase, such as `failure` or `timed_out`. */
  conclusion: string;
  /** When it ended, or null when the remote names no time. */
  endedAt: string | null;
  /** Its page, or null when the remote gives none. */
  url: string | null;
};

export type FailedCheck = NewFailedCheck & { id: string; pullRequestId: string; createdBy: Actor; createdAt: string };

type FailedCheckRow = {
  id: string;
  pull_request_id: string;
  remote_id: string;
  name: string;
  head_commit: string;
  conclusion: string;
  ended_at: string | null;
  url: string | null;
  created_by: string;
  created_at: string;
};

const toFailedCheck = (row: FailedCheckRow): FailedCheck => ({
  id: row.id,
  pullRequestId: row.pull_request_id,
  remoteId: row.remote_id,
  name: row.name,
  headCommit: row.head_commit,
  conclusion: row.conclusion,
  endedAt: row.ended_at,
  url: row.url,
  createdBy: actorOf(row.created_by),
  createdAt: row.created_at,
});

export class FailedCheckRepository {
  constructor(private readonly log: EventLog) {}

  /** Adds the failed attempts the record does not hold yet, found by their remote id, and returns how many; one it holds writes nothing. */
  recordFailedChecks(actor: Actor, pullRequestId: string, checks: readonly NewFailedCheck[]): number {
    return this.log.transaction(() => {
      let added = 0;
      for (const check of checks) {
        if (this.log.db.query("SELECT 1 FROM failed_checks WHERE remote_id = ?").get(check.remoteId) !== null) continue;
        this.log.create(actor, "failed_check", {
          pull_request_id: pullRequestId,
          remote_id: check.remoteId,
          name: check.name,
          head_commit: check.headCommit,
          conclusion: check.conclusion,
          ended_at: check.endedAt,
          url: check.url,
        });
        added += 1;
      }
      return added;
    });
  }

  getFailedCheck(id: string): FailedCheck | null {
    const row = this.log.db.query("SELECT * FROM failed_checks WHERE id = ?").get(id) as FailedCheckRow | null;
    return row === null ? null : toFailedCheck(row);
  }

  /** A pull request's failed checks, in the order they were recorded; only those on `headCommit` when given. */
  listFailedChecks(pullRequestId: string, headCommit?: string): FailedCheck[] {
    const rows = (
      headCommit === undefined
        ? this.log.db.query("SELECT * FROM failed_checks WHERE pull_request_id = ? ORDER BY id").all(pullRequestId)
        : this.log.db.query("SELECT * FROM failed_checks WHERE pull_request_id = ? AND head_commit = ? ORDER BY id").all(pullRequestId, headCommit)
    ) as FailedCheckRow[];
    return rows.map(toFailedCheck);
  }
}

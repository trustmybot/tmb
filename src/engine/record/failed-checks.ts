// The failed checks of pull requests (trustmybot/tmb#864): one row per failed attempt, written by the
// syncer and never removed, so a failure stays in the record when the pull request later passes.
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

/** Which failed checks a page holds: one by its id, some by theirs, those of some pull requests, or all. */
export type FailedCheckFilter = { id?: string; ids?: readonly string[]; pullRequestIds?: readonly string[]; limit: number; offset: number };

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

  /**
   * Adds the failed attempts the record does not hold yet, found by their remote id, and returns how many;
   * one it holds writes nothing. Two pull requests can hold one commit, and its attempt is one row: it moves
   * to this pull request only when this one is tied closer to the commit's local work.
   */
  recordFailedChecks(actor: Actor, pullRequestId: string, checks: readonly NewFailedCheck[]): number {
    return this.log.transaction(() => {
      let added = 0;
      for (const check of checks) {
        const held = this.log.db.query("SELECT id, pull_request_id FROM failed_checks WHERE remote_id = ?").get(check.remoteId) as Pick<FailedCheckRow, "id" | "pull_request_id"> | null;
        if (held !== null) {
          if (held.pull_request_id !== pullRequestId && this.tieOf(pullRequestId, check.headCommit) > this.tieOf(held.pull_request_id, check.headCommit)) {
            this.log.update(actor, "failed_check", held.id, { pull_request_id: pullRequestId });
          }
          continue;
        }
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

  /** How closely a pull request ties a commit to local work: 2 when tmb made the commit a tip of its feature branch or task, 1 when it only has one of them, 0 with neither. */
  private tieOf(pullRequestId: string, commit: string): number {
    const row = this.log.db
      .query(
        `SELECT CASE
           WHEN pr.feature_id IS NULL AND pr.task_id IS NULL THEN 0
           WHEN EXISTS (SELECT 1 FROM tasks JOIN events ON events.record_id = tasks.id
                         WHERE (tasks.id = pr.task_id OR tasks.feature_id = pr.feature_id) AND json_extract(events.data, '$.commit_sha') = $commit)
             OR EXISTS (SELECT 1 FROM events WHERE events.record_id = pr.feature_id AND json_extract(events.data, '$.to') = $commit) THEN 2
           ELSE 1 END AS tie
         FROM pull_requests pr WHERE pr.id = $id`,
      )
      .get({ $id: pullRequestId, $commit: commit }) as { tie: number } | null;
    return row?.tie ?? 0;
  }

  /** The ids of the pull requests opened for a feature branch, oldest first. */
  pullRequestsOfFeature(featureId: string): string[] {
    return (this.log.db.query("SELECT id FROM pull_requests WHERE feature_id = ? ORDER BY id").all(featureId) as { id: string }[]).map((row) => row.id);
  }

  /** The ids of the pull requests opened for a task or for its feature branch, oldest first. */
  pullRequestsOfTask(taskId: string, featureId: string | null): string[] {
    return (this.log.db.query("SELECT id FROM pull_requests WHERE task_id = ? OR feature_id = ? ORDER BY id").all(taskId, featureId) as { id: string }[]).map((row) => row.id);
  }

  /** One page of the failed checks the filter matches, the newest failure first, and how many it matches in all. */
  pageFailedChecks({ id, ids, pullRequestIds, limit, offset }: FailedCheckFilter): { checks: FailedCheck[]; total: number } {
    const matching = "FROM failed_checks WHERE ($id IS NULL OR id = $id) AND ($ids IS NULL OR id IN (SELECT value FROM json_each($ids))) AND ($pullRequests IS NULL OR pull_request_id IN (SELECT value FROM json_each($pullRequests)))";
    const filter = { $id: id ?? null, $ids: ids === undefined ? null : JSON.stringify(ids), $pullRequests: pullRequestIds === undefined ? null : JSON.stringify(pullRequestIds) };
    // By time and not by id: the past is read newest pull request first, so an older failure can be recorded later.
    const rows = this.log.db
      .query(`SELECT * ${matching} ORDER BY julianday(coalesce(ended_at, created_at)) DESC, id DESC LIMIT $limit OFFSET $offset`)
      .all({ ...filter, $limit: limit, $offset: offset }) as FailedCheckRow[];
    const { total } = this.log.db.query(`SELECT count(*) AS total ${matching}`).get(filter) as { total: number };
    return { checks: rows.map(toFailedCheck), total };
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

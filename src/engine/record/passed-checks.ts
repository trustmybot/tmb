// The passed checks of pull requests linked to local work (trustmybot/tmb#1005): one row per run that passed, written
// by the syncer and never changed, and the checks of a commit in order, where a pass after a failure is a rerun.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";
import { copiedFrom } from "./failed-checks.ts";

/** One run of a check that passed, as the remote gives it. */
export type NewPassedCheck = {
  /** The remote's own id for the run. */
  remoteId: string;
  name: string;
  /** The workflow it belongs to, or the app that made it when it has none; null for a commit status. */
  workflow: string | null;
  /** The commit it ran on. */
  headCommit: string;
  /** The remote's word for how it ended, in lowercase: `success`, `neutral` or `skipped`. */
  conclusion: string;
  /** The newest attempt of its workflow run when it was read, in the remote's count; null for one that is no workflow's. */
  suiteAttempt: number | null;
  startedAt: string | null;
  endedAt: string;
  /** Its page, or null when the remote gives none. */
  url: string | null;
};

/** A check on a commit, passed or failed. `rerunOfFailure`: it passed after a failure of the same check on that commit. */
export type CommitCheck = Omit<NewPassedCheck, "suiteAttempt" | "startedAt" | "endedAt"> & {
  id: string;
  passed: boolean;
  rerunOfFailure: boolean;
  /** Null on a failure, whose row holds none. */
  suiteAttempt: number | null;
  /** Null on a failure, whose row holds none. */
  startedAt: string | null;
  /** Null for a failure whose end the remote does not name. */
  endedAt: string | null;
};

type CommitCheckRow = {
  id: string;
  remote_id: string;
  name: string;
  workflow: string | null;
  head_commit: string;
  conclusion: string;
  suite_attempt: number | null;
  started_at: string | null;
  ended_at: string | null;
  url: string | null;
  passed: number;
  created_at: string;
};

export class PassedCheckRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Adds the passes the record does not hold yet, found by their remote id or as a copy of one it holds, and returns how
   * many; one it holds writes nothing. None is kept for a pull request with no link to local work. A run on a commit two
   * pull requests hold is one row, on the first read.
   */
  recordPassedChecks(actor: Actor, pullRequestId: string, checks: readonly NewPassedCheck[]): number {
    return this.log.transaction(() => {
      if (!this.isLinked(pullRequestId)) return 0;
      let added = 0;
      for (const check of checks) {
        if (this.log.db.query("SELECT 1 FROM passed_checks WHERE remote_id = ?").get(check.remoteId) !== null || copiedFrom(this.log.db, "passed_checks", check) !== null) continue;
        this.log.create(actor, "passed_check", {
          pull_request_id: pullRequestId,
          remote_id: check.remoteId,
          name: check.name,
          workflow: check.workflow,
          head_commit: check.headCommit,
          conclusion: check.conclusion,
          suite_attempt: check.suiteAttempt,
          started_at: check.startedAt,
          ended_at: check.endedAt,
          url: check.url,
        });
        added += 1;
      }
      return added;
    });
  }

  /** Whether a pull request is linked to local work: to a task, by a commit it holds too, or as a feature branch's own. */
  private isLinked(pullRequestId: string): boolean {
    return (
      this.log.db
        .query(
          `SELECT 1 FROM pull_requests pr WHERE pr.id = ?
           AND ((pr.feature_id IS NOT NULL AND pr.link_source = 'tmb') OR EXISTS (SELECT 1 FROM pull_request_tasks WHERE pull_request_id = pr.id))`,
        )
        .get(pullRequestId) !== null
    );
  }

  /**
   * The checks held on a commit of a repo, passed and failed, in the order they ended; a failure whose end the remote
   * does not name is placed by when it was recorded. The order is the record's own, not the remote's attempt number:
   * canceled runs are never read. A failure with no workflow is matched to a pass by its name alone.
   */
  checksOfCommit(repoId: string, commit: string): CommitCheck[] {
    const heldIn = (table: "failed_checks" | "passed_checks", more: string): CommitCheckRow[] =>
      this.log.db
        .query(
          `SELECT ${table}.id, ${table}.remote_id, name, workflow, ${table}.head_commit, conclusion, ended_at, ${table}.url, ${table}.created_at, ${more}
           FROM ${table} JOIN pull_requests pr ON pr.id = ${table}.pull_request_id WHERE pr.repo_id = ? AND ${table}.head_commit = ? ORDER BY ${table}.id`,
        )
        .all(repoId, commit) as CommitCheckRow[];
    const endOf = (row: CommitCheckRow): number => Date.parse(row.ended_at ?? row.created_at);
    const failures = heldIn("failed_checks", "NULL AS suite_attempt, NULL AS started_at, 0 AS passed");
    const rows = [...failures, ...heldIn("passed_checks", "suite_attempt, started_at, 1 AS passed")].sort((a, b) => endOf(a) - endOf(b));
    const isRerun = (row: CommitCheckRow): boolean =>
      row.passed === 1 && failures.some((failure) => failure.name === row.name && (failure.workflow === null || failure.workflow === row.workflow) && endOf(failure) < endOf(row));
    return rows.map((row) => ({
      id: row.id,
      remoteId: row.remote_id,
      name: row.name,
      workflow: row.workflow,
      headCommit: row.head_commit,
      conclusion: row.conclusion,
      passed: row.passed === 1,
      rerunOfFailure: isRerun(row),
      suiteAttempt: row.suite_attempt,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      url: row.url,
    }));
  }
}

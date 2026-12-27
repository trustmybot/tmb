// The failed checks of pull requests (trustmybot/tmb#864): one row per failed attempt, written by the
// syncer and never removed, so a failure stays in the record when the pull request later passes.
import type { Database } from "bun:sqlite";
import type { Actor } from "./actor.ts";
import { type EventLog, actorOf } from "./event-log.ts";
import type { FailedCheckEnding } from "./values.ts";

/** The most characters of each name of what failed inside a check: a name of this length may be cut. */
export const FAILURE_NAME_CHARS_MAX = 300;

/** One failed attempt of a check, as the remote gives it. */
export type NewFailedCheck = {
  /** The remote's own id for the attempt: each attempt has its own. */
  remoteId: string;
  name: string;
  /** The workflow it belongs to, or the app that made it when it has none; null for a commit status, and on a row older than schema version 57. */
  workflow?: string | null;
  /** The commit it ran on. */
  headCommit: string;
  /** The remote's word for how it ended, in lowercase, such as `failure` or `timed_out`. */
  conclusion: string;
  /** When it ended, or null when the remote names no time. */
  endedAt: string | null;
  /** Its page, or null when the remote gives none. */
  url: string | null;
  /** True when it ended before failed checks were first read here: kept in its event only, so it is not told as new. */
  past?: boolean;
  /** Set when what failed inside it is known without an ask, as for a commit status, which names nothing; else it is read later. */
  failures?: readonly string[];
};

/** A passed attempt of a check: the commit it ran on and when it ended. */
export type CheckPass = { commit: string; at: string };

/** The passes of the same check on the same pull request around a failure. `noPass`: the pull request had ended when they were read, and none came after the failure. */
export type PassesAround = { nextPass: CheckPass | null; lastPass: CheckPass | null; noPass: boolean };

export type FailedCheck = Omit<NewFailedCheck, "past" | "failures" | "workflow"> &
  PassesAround & {
    id: string;
    workflow: string | null;
    pullRequestId: string;
    /** What failed inside it: the names of its failed tests, or a code scan's alert titles. Null when not read yet; empty when it names none, or can no longer be read. */
    failures: string[] | null;
    createdBy: Actor;
    createdAt: string;
  };

/**
 * Another pull request on which the same check failed the same way (repeatsOf); its newest such failure. `ending` is
 * null when that pull request merged and its last read is still to come. `sharedFailures` are the names both hold.
 */
export type RepeatedFailure = { id: string; pullRequestUrl: string; ending: FailedCheckEnding | null; endedAt: string | null; sharedFailures: string[] };

/** How a failed check ended, from its passes and its pull request's state; null when the pull request ended and its last read is still to come. */
export function endingOf(check: PassesAround & { headCommit: string }, pullRequestState: unknown): FailedCheckEnding | null {
  if (check.nextPass !== null) return check.nextPass.commit === check.headCommit ? "rerun" : "fixed";
  if (pullRequestState === "open") return "open";
  if (!check.noPass) return null;
  return pullRequestState === "merged" ? "merged_red" : "closed";
}

/** Which failed checks a page holds: one by its id, some by theirs, those of some pull requests, those that ended from `since` on and before `until`, ISO times, or all. */
export type FailedCheckFilter = { id?: string; ids?: readonly string[]; pullRequestIds?: readonly string[]; since?: string; until?: string; limit: number; offset: number };

type FailedCheckRow = {
  id: string;
  pull_request_id: string;
  remote_id: string;
  name: string;
  head_commit: string;
  conclusion: string;
  ended_at: string | null;
  url: string | null;
  next_pass_commit: string | null;
  next_pass_at: string | null;
  last_pass_commit: string | null;
  last_pass_at: string | null;
  no_pass: number;
  failures: string | null;
  workflow: string | null;
  created_by: string;
  created_at: string;
};

const passOf = (commit: string | null, at: string | null): CheckPass | null => (commit === null || at === null ? null : { commit, at });

const toFailedCheck = (row: FailedCheckRow): FailedCheck => ({
  id: row.id,
  pullRequestId: row.pull_request_id,
  remoteId: row.remote_id,
  name: row.name,
  workflow: row.workflow,
  headCommit: row.head_commit,
  conclusion: row.conclusion,
  endedAt: row.ended_at,
  url: row.url,
  nextPass: passOf(row.next_pass_commit, row.next_pass_at),
  lastPass: passOf(row.last_pass_commit, row.last_pass_at),
  noPass: row.no_pass === 1,
  failures: row.failures === null ? null : (JSON.parse(row.failures) as string[]),
  createdBy: actorOf(row.created_by),
  createdAt: row.created_at,
});

/** The GitHub Actions run a check's page belongs to, as its repo's address and the run's number, which is unique only within the repo; null when it names none. */
const actionsRunOf = (url: string | null): string | null =>
  /^https?:\/\/([^/?#]+\/[^/?#]+\/[^/?#]+\/actions\/runs\/\d+)(?![^/?#])/i.exec(url ?? "")?.[1]?.toLowerCase() ?? null;

type HeldCheck = Pick<FailedCheckRow, "id" | "pull_request_id">;

/**
 * The held check of `table` that a check is a copy of, under another remote id on any pull request, or null: when one job of an
 * Actions run is run again, GitHub copies the run's other finished jobs into the new attempt. A copy keeps its
 * run, name, commit and end; a job that ran again has a later end.
 */
export function copiedFrom(db: Database, table: "failed_checks" | "passed_checks", check: Pick<NewFailedCheck, "name" | "headCommit" | "endedAt" | "url">): HeldCheck | null {
  const run = actionsRunOf(check.url);
  if (run === null || check.endedAt === null) return null;
  const alike = db
    .query(`SELECT id, pull_request_id, url FROM ${table} WHERE name = ? AND head_commit = ? AND ended_at = ? ORDER BY id`)
    .all(check.name, check.headCommit, check.endedAt) as (HeldCheck & Pick<FailedCheckRow, "url">)[];
  return alike.find((held) => actionsRunOf(held.url) === run) ?? null;
}

export class FailedCheckRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Adds the failed attempts the record does not hold yet, found by their remote id or as a copy of one it
   * holds (copiedFrom), and returns how many; one it holds writes nothing. Two pull requests can hold one
   * commit, and its attempt is one row: it moves to this pull request only when this one is tied closer to
   * the commit's local work.
   */
  recordFailedChecks(actor: Actor, pullRequestId: string, checks: readonly NewFailedCheck[]): number {
    return this.log.transaction(() => {
      let added = 0;
      for (const check of checks) {
        const held = (this.log.db.query("SELECT id, pull_request_id FROM failed_checks WHERE remote_id = ?").get(check.remoteId) as HeldCheck | null) ?? copiedFrom(this.log.db, "failed_checks", check);
        if (held !== null) {
          if (held.pull_request_id !== pullRequestId && this.tieOf(pullRequestId, check.headCommit) > this.tieOf(held.pull_request_id, check.headCommit)) {
            this.log.update(actor, "failed_check", held.id, { pull_request_id: pullRequestId });
          }
          continue;
        }
        const id = this.log.create(actor, "failed_check", {
          pull_request_id: pullRequestId,
          remote_id: check.remoteId,
          name: check.name,
          head_commit: check.headCommit,
          conclusion: check.conclusion,
          ended_at: check.endedAt,
          url: check.url,
          ...((check.workflow ?? null) === null ? {} : { workflow: check.workflow }),
          ...(check.past === true ? { past: true } : {}),
        });
        if (check.failures !== undefined) this.recordFailures(actor, id, check.failures);
        added += 1;
      }
      return added;
    });
  }

  /** The failed checks of a pull request whose passes are still to be read: no later pass is known, and it is open or was not read since it ended. */
  unendedFailedChecks(pullRequestId: string): FailedCheck[] {
    const rows = this.log.db
      .query(
        `SELECT failed_checks.* FROM failed_checks JOIN pull_requests pr ON pr.id = failed_checks.pull_request_id
         WHERE pull_request_id = ? AND next_pass_commit IS NULL AND (no_pass = 0 OR pr.state = 'open') ORDER BY failed_checks.id`,
      )
      .all(pullRequestId) as FailedCheckRow[];
    return rows.map(toFailedCheck);
  }

  /** Keeps the passes found around a failed check; a pass already known stays when none is found now, and no change writes nothing. */
  recordPasses(actor: Actor, id: string, found: PassesAround): void {
    this.log.transaction(() => {
      const held = this.log.db.query("SELECT * FROM failed_checks WHERE id = ?").get(id) as FailedCheckRow;
      const next = {
        ...(found.nextPass === null ? {} : { next_pass_commit: found.nextPass.commit, next_pass_at: found.nextPass.at }),
        ...(found.lastPass === null ? {} : { last_pass_commit: found.lastPass.commit, last_pass_at: found.lastPass.at }),
        no_pass: Number(found.noPass),
      };
      const changed = Object.fromEntries(Object.entries(next).filter(([column, value]) => held[column as keyof FailedCheckRow] !== value));
      if (Object.keys(changed).length > 0) this.log.update(actor, "failed_check", id, changed);
    });
  }

  /** The failed checks of one remote's pull requests whose `failures` are still to be read, the newest failure first; only those of `pullRequest`, a remote id, when given. */
  unreadFailures(remote: string, pullRequest: string | null = null): FailedCheck[] {
    const rows = this.log.db
      .query(
        `SELECT failed_checks.* FROM failed_checks JOIN pull_requests pr ON pr.id = failed_checks.pull_request_id JOIN remotes ON remotes.id = pr.remote
         WHERE remotes.url = $remote AND failed_checks.failures IS NULL AND ($pullRequest IS NULL OR pr.remote_id = $pullRequest)
         ORDER BY julianday(coalesce(failed_checks.ended_at, failed_checks.created_at)) DESC, failed_checks.id DESC`,
      )
      .all({ $remote: remote, $pullRequest: pullRequest }) as FailedCheckRow[];
    return rows.map(toFailedCheck);
  }

  /** Keeps the names of what failed inside a failed check, once: names already read stay. */
  recordFailures(actor: Actor, id: string, names: readonly string[]): void {
    this.log.transaction(() => {
      const held = this.log.db.query("SELECT failures FROM failed_checks WHERE id = ?").get(id) as Pick<FailedCheckRow, "failures">;
      if (held.failures === null) this.log.update(actor, "failed_check", id, { failures: JSON.stringify(names) });
    });
  }

  /**
   * The other pull requests of the same repo on which the same check failed the same way, the newest failure
   * first, one failure each. When both failures name what failed inside them, they must share a name, and it counts
   * however it ended, fixed included. Else it counts when it was merged red or is still red. A pull request closed unmerged is none, nor is an open one with no
   * feature branch or task: what is red there is its author's own work.
   */
  repeatsOf(check: FailedCheck): RepeatedFailure[] {
    const rows = this.log.db
      .query(
        `SELECT failed_checks.*, pr.url AS pull_request_url, pr.state AS pull_request_state
         FROM failed_checks JOIN pull_requests pr ON pr.id = failed_checks.pull_request_id
         WHERE failed_checks.name = $name AND pr.id <> $pullRequest AND pr.repo_id = (SELECT repo_id FROM pull_requests WHERE id = $pullRequest)
           AND (pr.state = 'merged' OR (pr.state = 'open' AND (pr.feature_id IS NOT NULL OR pr.task_id IS NOT NULL)))
         ORDER BY julianday(coalesce(failed_checks.ended_at, failed_checks.created_at)) DESC, failed_checks.id DESC`,
      )
      .all({ $name: check.name, $pullRequest: check.pullRequestId }) as (FailedCheckRow & { pull_request_url: string; pull_request_state: string })[];
    const names = new Set(check.failures);
    const newest = new Map<string, RepeatedFailure>();
    for (const row of rows) {
      if (newest.has(row.pull_request_id)) continue;
      const other = toFailedCheck(row);
      const ending = endingOf(other, row.pull_request_state);
      const sharedFailures = (other.failures ?? []).filter((name) => names.has(name));
      const bothNamed = names.size > 0 && other.failures !== null && other.failures.length > 0;
      if (bothNamed ? sharedFailures.length === 0 : ending !== "merged_red" && ending !== "open") continue;
      newest.set(row.pull_request_id, { id: row.id, pullRequestUrl: row.pull_request_url, ending, endedAt: row.ended_at, sharedFailures });
    }
    return [...newest.values()];
  }

  /**
   * How closely a pull request ties a commit to local work: 0 with no feature branch or task; else 1, and 1 more when tmb
   * made the commit a tip of that work; and 2 more when tmb linked it, so one linked by evidence never takes a row from it.
   */
  private tieOf(pullRequestId: string, commit: string): number {
    const row = this.log.db
      .query(
        `SELECT CASE
           WHEN pr.feature_id IS NULL AND pr.task_id IS NULL THEN 0
           WHEN EXISTS (SELECT 1 FROM tasks JOIN events ON events.record_id = tasks.id
                         WHERE (tasks.id = pr.task_id OR tasks.feature_id = pr.feature_id) AND json_extract(events.data, '$.commit_sha') = $commit)
             OR EXISTS (SELECT 1 FROM events WHERE events.record_id = pr.feature_id AND json_extract(events.data, '$.to') = $commit) THEN 2
           ELSE 1 END + CASE WHEN pr.link_source = 'tmb' THEN 2 ELSE 0 END AS tie
         FROM pull_requests pr WHERE pr.id = $id`,
      )
      .get({ $id: pullRequestId, $commit: commit }) as { tie: number } | null;
    return row?.tie ?? 0;
  }

  /** The pull requests linked to a feature branch, oldest first; `own` is false for one linked by evidence, which only traces. */
  pullRequestsOfFeature(featureId: string): { id: string; own: boolean }[] {
    const rows = this.log.db.query("SELECT id, link_source = 'tmb' AS own FROM pull_requests WHERE feature_id = ? ORDER BY id").all(featureId) as { id: string; own: number }[];
    return rows.map(({ id, own }) => ({ id, own: own === 1 }));
  }

  /** The ids of the pull requests linked to a task or to its feature branch, by evidence too, or that hold a commit of the task, oldest first. */
  pullRequestsOfTask(taskId: string, featureId: string | null): string[] {
    return (this.log.db.query("SELECT id FROM pull_requests WHERE task_id = ? OR feature_id = ? OR id IN (SELECT pull_request_id FROM pull_request_tasks WHERE task_id = ?) ORDER BY id").all(taskId, featureId, taskId) as { id: string }[]).map((row) => row.id);
  }

  /** One page of the failed checks the filter matches, the newest failure first, and how many it matches in all. */
  pageFailedChecks({ id, ids, pullRequestIds, since, until, limit, offset }: FailedCheckFilter): { checks: FailedCheck[]; total: number } {
    // A check with no end is in no period: its comparison is NULL.
    const matching = `FROM failed_checks WHERE ($id IS NULL OR id = $id) AND ($ids IS NULL OR id IN (SELECT value FROM json_each($ids))) AND ($pullRequests IS NULL OR pull_request_id IN (SELECT value FROM json_each($pullRequests)))
      AND ($since IS NULL OR julianday(ended_at) >= julianday($since)) AND ($until IS NULL OR julianday(ended_at) < julianday($until))`;
    const filter = { $id: id ?? null, $ids: ids === undefined ? null : JSON.stringify(ids), $pullRequests: pullRequestIds === undefined ? null : JSON.stringify(pullRequestIds), $since: since ?? null, $until: until ?? null };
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

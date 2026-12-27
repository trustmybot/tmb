// The failed checks of pull requests (trustmybot/tmb#864), of base branches after a merge and of merge queues: one row per
// failed attempt, written by the syncer and never removed, so a failure stays in the record when the check later passes.
import type { Database } from "bun:sqlite";
import type { Actor } from "./actor.ts";
import { type EventLog, actorOf } from "./event-log.ts";
import type { FailedCheckEnding, FailedCheckPlace } from "./values.ts";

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

/** A base branch of a repository on a remote, named by the remote's text, host/owner/name. */
export type RemoteBranch = { remote: string; branch: string };

/**
 * One failed attempt on a base branch or on a merge queue's combined commit, with its pull requests by their record ids: those merged since the
 * check last passed on the branch, up to the failing commit, or those the queue dropped with that commit.
 */
export type NewBranchFailure = NewFailedCheck & { pullRequestIds: readonly string[] };

/** A passed attempt of a check: the commit it ran on and when it ended. */
export type CheckPass = { commit: string; at: string };

/** The passes of the same check around a failure, on the same pull request or base branch; the next one after a merge queue's is on the commit that merged. `noPass`: the pull request, or each of a merge queue's, had ended when they were read, and none came after the failure. */
export type PassesAround = { nextPass: CheckPass | null; lastPass: CheckPass | null; noPass: boolean };

export type FailedCheck = Omit<NewFailedCheck, "past" | "failures" | "workflow"> &
  PassesAround & {
    id: string;
    workflow: string | null;
    ranOn: FailedCheckPlace;
    repoId: string;
    /** The pull request it ran on; null for one on a base branch or a merge queue, whose pull requests `pullRequestsTiedTo` gives. */
    pullRequestId: string | null;
    /** The base branch it ran on, or that its merge queue merges into; null for one on a pull request. */
    branch: string | null;
    /** What failed inside it: the names of its failed tests, or a code scan's alert titles. Null when not read yet; empty when it names none, or can no longer be read. */
    failures: string[] | null;
    createdBy: Actor;
    createdAt: string;
  };

/**
 * Another pull request, or a red stretch of a base branch, on which the same check failed the same way (repeatsOf); its newest such failure.
 * One of them is null: `branch` for a pull request, `pullRequestUrl` for a base branch. `ending` is
 * null when that pull request merged and its last read is still to come. `sharedFailures` are the names both hold.
 */
export type RepeatedFailure = { id: string; pullRequestUrl: string | null; branch: string | null; ending: FailedCheckEnding | null; endedAt: string | null; sharedFailures: string[] };

/**
 * How a failed check ended, from its passes and the states of its pull requests: the one it ran on, or those a merge queue dropped with its
 * commit. A base branch does not end, so a failure there is open until the check passes. Null when the pull requests ended and the last read is
 * still to come; a merge queue's that all closed unmerged has none to come, as no commit of them merged.
 */
export function endingOf(check: PassesAround & Pick<FailedCheck, "headCommit" | "ranOn">, pullRequestStates: readonly unknown[]): FailedCheckEnding | null {
  if (check.nextPass !== null) return check.nextPass.commit === check.headCommit ? "rerun" : "fixed";
  if (check.ranOn === "base_branch" || pullRequestStates.includes("open")) return "open";
  if (pullRequestStates.includes("merged")) return check.noPass ? "merged_red" : null;
  return pullRequestStates.length > 0 && (check.noPass || check.ranOn === "merge_queue") ? "closed" : null;
}

/**
 * How a failure on a base branch stands in its red stretch: the failures of one check, by its repo, branch, workflow and name, with no pass
 * between them. A past failure is never told, so it does not count here: `isFirst` says that no earlier one but past ones is in the stretch, and
 * `newFailures` are its `failures` that no earlier failure but a past one names, null while its own are not read.
 */
export type RedStretch = { isFirst: boolean; newFailures: string[] | null };

const timeOf = (check: FailedCheck): number => Date.parse(check.endedAt ?? check.createdAt);

/**
 * Whether the check passed between two failures of it on one branch, `earlier` the one that ended first. The passes read around each say so
 * first, as they are placed by commit: a pass on an older commit that ended late lies between none. Where one side's are not read, the time decides.
 */
function passedBetween(earlier: FailedCheck, later: FailedCheck): boolean {
  const [next, last] = [earlier.nextPass, later.lastPass];
  if (next !== null) return Date.parse(next.at) <= (last === null ? timeOf(later) : Date.parse(last.at));
  if (last === null || (last.commit === earlier.lastPass?.commit && last.at === earlier.lastPass.at)) return false;
  return Date.parse(last.at) > timeOf(earlier);
}

/**
 * The red stretch each of these failures on base branches is in, by the failure's id: its failures, the first that ended first. An older commit's
 * check can end after a newer one's, so a failure is compared with every one of a stretch, and in both orders: it joins the newest stretch that
 * holds one with no pass between the two.
 */
function redStretches(failures: readonly FailedCheck[]): Map<string, FailedCheck[]> {
  const stretches = new Map<string, FailedCheck[]>();
  for (const held of Map.groupBy(failures, ({ repoId, branch, workflow, name }) => JSON.stringify([repoId, branch, workflow, name])).values()) {
    const found: FailedCheck[][] = [];
    for (const failure of held.toSorted((a, b) => timeOf(a) - timeOf(b) || (a.id < b.id ? -1 : 1))) {
      let stretch = found.findLast((each) => each.some((other) => !passedBetween(other, failure) && !passedBetween(failure, other)));
      if (stretch === undefined) found.push((stretch = []));
      stretch.push(failure);
      stretches.set(failure.id, stretch);
    }
  }
  return stretches;
}

/** Which failed checks a page holds: one by its id, some by theirs, those of a repo, those that ran on or are tied to some pull requests, those that ran in some places, those that ended from `since` on and before `until`, ISO times, or all. */
export type FailedCheckFilter = { id?: string; ids?: readonly string[]; repoId?: string; pullRequestIds?: readonly string[]; ranOn?: readonly FailedCheckPlace[]; since?: string; until?: string; limit: number; offset: number };

type FailedCheckRow = {
  id: string;
  ran_on: FailedCheckPlace;
  pull_request_id: string | null;
  repo_id: string;
  branch: string | null;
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
  ranOn: row.ran_on,
  repoId: row.repo_id,
  pullRequestId: row.pull_request_id,
  branch: row.branch,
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

type HeldCheck = { id: string };

/**
 * The held check of `table` that a check is a copy of, under another remote id wherever it ran, or null: when one job of an
 * Actions run is run again, GitHub copies the run's other finished jobs into the new attempt. A copy keeps its
 * run, name, commit and end; a job that ran again has a later end.
 */
export function copiedFrom(db: Database, table: "failed_checks" | "passed_checks", check: Pick<NewFailedCheck, "name" | "headCommit" | "endedAt" | "url">): HeldCheck | null {
  const run = actionsRunOf(check.url);
  if (run === null || check.endedAt === null) return null;
  const alike = db
    .query(`SELECT id, url FROM ${table} WHERE name = ? AND head_commit = ? AND ended_at = ? ORDER BY id`)
    .all(check.name, check.headCommit, check.endedAt) as (HeldCheck & Pick<FailedCheckRow, "url">)[];
  return alike.find((held) => actionsRunOf(held.url) === run) ?? null;
}

export class FailedCheckRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Adds the failed attempts the record does not hold yet, found by their remote id or as a copy of one it
   * holds (copiedFrom), and returns how many; one it holds writes nothing. Two pull requests can hold one
   * commit, and its attempt is one row: it moves to this pull request only when this one is tied closer to
   * the commit's local work. One held as a base branch's or a merge queue's stays that.
   */
  recordFailedChecks(actor: Actor, pullRequestId: string, checks: readonly NewFailedCheck[]): number {
    return this.log.transaction(() => {
      let added = 0;
      for (const check of checks) {
        const held = this.heldAs(check);
        if (held !== null) {
          if (held.pull_request_id !== null && held.pull_request_id !== pullRequestId && this.tieOf(pullRequestId, check.headCommit) > this.tieOf(held.pull_request_id, check.headCommit)) {
            this.log.update(actor, "failed_check", held.id, { pull_request_id: pullRequestId });
          }
          continue;
        }
        this.add(actor, { pull_request_id: pullRequestId }, check);
        added += 1;
      }
      return added;
    });
  }

  /**
   * Adds the failed attempts on commits of a base branch that the record does not hold yet, each with the pull requests merged since the check
   * last passed there, and returns how many. One it holds, by the rule of recordFailedChecks, writes nothing, wherever it ran.
   */
  recordBaseFailures(actor: Actor, on: RemoteBranch, checks: readonly NewBranchFailure[]): number {
    return this.recordOnBranch(actor, "base_branch", on, checks);
  }

  /**
   * Adds the failed attempts on a merge queue's combined commits that the record does not hold yet, `on` the branch the queue merges into, each
   * with the pull requests dropped with its commit, and returns how many. One it holds as a merge queue's takes in the pull requests it does not
   * name yet; one held as another place's stays as it is.
   */
  recordQueueFailures(actor: Actor, on: RemoteBranch, checks: readonly NewBranchFailure[]): number {
    return this.recordOnBranch(actor, "merge_queue", on, checks);
  }

  private recordOnBranch(actor: Actor, ranOn: "base_branch" | "merge_queue", { remote, branch }: RemoteBranch, checks: readonly NewBranchFailure[]): number {
    return this.log.transaction(() => {
      const remoteRow = this.log.db.query("SELECT id, repo_id FROM remotes WHERE url = ?").get(remote) as { id: string; repo_id: string } | null;
      if (remoteRow === null) throw new Error(`the record holds no remote ${JSON.stringify(remote)}: record it before the failed checks of its branches`);
      let added = 0;
      for (const check of checks) {
        const held = this.heldAs(check);
        if (held === null) {
          this.add(actor, { ran_on: ranOn, repo_id: remoteRow.repo_id, remote: remoteRow.id, branch, pull_requests: [...new Set(check.pullRequestIds)].sort() }, check);
          added += 1;
        } else if (ranOn === "merge_queue" && held.ran_on === "merge_queue") {
          this.tiePullRequests(actor, held.id, check.pullRequestIds);
        }
      }
      return added;
    });
  }

  /** Ties more pull requests to a failure on a base branch or a merge queue, as those merged since a pass that was read after the failure; those tied already write nothing. */
  tiePullRequests(actor: Actor, id: string, pullRequestIds: readonly string[]): void {
    const tied = this.pullRequestsTiedTo(id);
    const all = [...new Set([...tied, ...pullRequestIds])].sort();
    if (all.length > tied.length) this.log.update(actor, "failed_check", id, { pull_requests: all });
  }

  /** Whether the record holds a failed attempt already, wherever it ran, by the rule of recordFailedChecks. */
  isHeld(check: NewFailedCheck): boolean {
    return this.heldAs(check) !== null;
  }

  /**
   * The pull requests merged into a branch that brought these commits: each held under one of `remoteIds`, or whose merge made one of `commits`.
   * One merged into another branch, or not known as merged, is left out.
   */
  mergedInto({ remote, branch }: RemoteBranch, { remoteIds, commits }: { remoteIds: readonly string[]; commits: readonly string[] }): { id: string; remoteId: string | null; mergeCommit: string | null }[] {
    return this.log.db
      .query(
        `SELECT pr.id, pr.remote_id AS remoteId, pr.merge_commit AS mergeCommit FROM pull_requests pr JOIN remotes ON remotes.id = pr.remote
         WHERE remotes.url = $remote AND pr.state = 'merged' AND coalesce(pr.base_branch, $branch) = $branch
           AND (pr.remote_id IN (SELECT value FROM json_each($remoteIds)) OR pr.merge_commit IN (SELECT value FROM json_each($commits))) ORDER BY pr.id`,
      )
      .all({ $remote: remote, $branch: branch, $remoteIds: JSON.stringify(remoteIds), $commits: JSON.stringify(commits) }) as { id: string; remoteId: string | null; mergeCommit: string | null }[];
  }

  /** The row that holds a failed attempt already, by its remote id or as the one it is a copy of; null when none does. */
  private heldAs(check: NewFailedCheck): Pick<FailedCheckRow, "id" | "ran_on" | "pull_request_id"> | null {
    const id = (this.log.db.query("SELECT id FROM failed_checks WHERE remote_id = ?").get(check.remoteId) as HeldCheck | null)?.id ?? copiedFrom(this.log.db, "failed_checks", check)?.id;
    return id === undefined ? null : (this.log.db.query("SELECT id, ran_on, pull_request_id FROM failed_checks WHERE id = ?").get(id) as FailedCheckRow);
  }

  /** Makes the row of a failed attempt; `place` holds what its event says of where it ran. */
  private add(actor: Actor, place: Record<string, unknown>, check: NewFailedCheck): void {
    const id = this.log.create(actor, "failed_check", {
      ...place,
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
  }

  /** The pull requests tied to a failure on a base branch or a merge queue, by their record ids, the last merged or made first; none for one on a pull request. */
  pullRequestsTiedTo(id: string): string[] {
    const rows = this.log.db
      .query(
        `SELECT pr.id FROM failed_check_pull_requests tie JOIN pull_requests pr ON pr.id = tie.pull_request_id
         WHERE tie.failed_check_id = ? ORDER BY julianday(coalesce(pr.remote_merged_at, pr.created_at)) DESC, pr.id DESC`,
      )
      .all(id) as { id: string }[];
    return rows.map((row) => row.id);
  }

  /** The remote repository whose branch a failure ran on, as host/owner/name; null for one on a pull request, which names its own. */
  remoteOf(id: string): string | null {
    return (this.log.db.query("SELECT remotes.url FROM failed_checks JOIN remotes ON remotes.id = failed_checks.remote WHERE failed_checks.id = ?").get(id) as { url: string } | null)?.url ?? null;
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

  /** The failures on a base branch with no later pass known, whose passes are still to be read. */
  unendedBaseFailures({ remote, branch }: RemoteBranch): FailedCheck[] {
    const rows = this.log.db
      .query(
        `SELECT failed_checks.* FROM failed_checks JOIN remotes ON remotes.id = failed_checks.remote
         WHERE ran_on = 'base_branch' AND remotes.url = ? AND branch = ? AND next_pass_commit IS NULL ORDER BY failed_checks.id`,
      )
      .all(remote, branch) as FailedCheckRow[];
    return rows.map(toFailedCheck);
  }

  /** The failures on one remote's merge queues whose passes are still to be read: no later pass is known, and one of its pull requests is open, or merged and was not read since. */
  unendedQueueFailures(remote: string): FailedCheck[] {
    const rows = this.log.db
      .query(
        `SELECT failed_checks.* FROM failed_checks JOIN remotes ON remotes.id = failed_checks.remote
         WHERE ran_on = 'merge_queue' AND remotes.url = ? AND next_pass_commit IS NULL
           AND EXISTS (SELECT 1 FROM failed_check_pull_requests tie JOIN pull_requests pr ON pr.id = tie.pull_request_id
                        WHERE tie.failed_check_id = failed_checks.id AND (pr.state = 'open' OR (pr.state = 'merged' AND no_pass = 0)))
         ORDER BY failed_checks.id`,
      )
      .all(remote) as FailedCheckRow[];
    return rows.map(toFailedCheck);
  }

  /** The red stretch a failure on a base branch is in, itself included, the first that ended first; empty for one that ran elsewhere, or that the record does not hold. */
  failuresOfStretch(id: string): FailedCheck[] {
    const check = this.getFailedCheck(id);
    if (check?.ranOn !== "base_branch") return [];
    const rows = this.log.db.query("SELECT * FROM failed_checks WHERE ran_on = 'base_branch' AND repo_id = ? AND branch = ? AND name = ?").all(check.repoId, check.branch, check.name) as FailedCheckRow[];
    return redStretches(rows.map(toFailedCheck)).get(id)!;
  }

  /** Whether a failed check was recorded as past, so that nobody is told of it. */
  isPast(id: string): boolean {
    return this.log.history(id)[0]?.data.past === true;
  }

  /** The failures of `failuresOfStretch` that may be told: all but the past ones. */
  tellableOfStretch(id: string): FailedCheck[] {
    return this.failuresOfStretch(id).filter((each) => !this.isPast(each.id));
  }

  /** How a failure on a base branch stands in its red stretch; null for a past one, one that ran elsewhere, or one that the record does not hold. */
  redStretchOf(id: string): RedStretch | null {
    const stretch = this.tellableOfStretch(id);
    const at = stretch.findIndex((each) => each.id === id);
    if (at === -1) return null;
    const named = new Set(stretch.slice(0, at).flatMap(({ failures }) => failures ?? []));
    return { isFirst: at === 0, newFailures: stretch[at]!.failures?.filter((name) => !named.has(name)) ?? null };
  }

  /** The failures of one check on one commit of a merge queue, by their ids: the one given and its other attempts there. */
  sameQueueFailure(id: string): string[] {
    const rows = this.log.db
      .query(
        `SELECT other.id FROM failed_checks held JOIN failed_checks other
           ON other.ran_on = held.ran_on AND other.repo_id = held.repo_id AND other.head_commit = held.head_commit AND other.name = held.name AND other.workflow IS held.workflow
         WHERE held.id = ? AND held.ran_on = 'merge_queue' ORDER BY other.id`,
      )
      .all(id) as { id: string }[];
    return rows.map((row) => row.id);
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

  /** The failed checks of one remote, wherever they ran, whose `failures` are still to be read, the newest failure first; only those that ran on `pullRequest`, a remote id, or are tied to it, when given. */
  unreadFailures(remote: string, pullRequest: string | null = null): FailedCheck[] {
    const rows = this.log.db
      .query(
        `SELECT failed_checks.* FROM failed_checks LEFT JOIN pull_requests pr ON pr.id = failed_checks.pull_request_id JOIN remotes ON remotes.id = coalesce(failed_checks.remote, pr.remote)
         WHERE remotes.url = $remote AND failed_checks.failures IS NULL AND ($pullRequest IS NULL OR pr.remote_id = $pullRequest
             OR EXISTS (SELECT 1 FROM failed_check_pull_requests tie JOIN pull_requests tied ON tied.id = tie.pull_request_id
                         WHERE tie.failed_check_id = failed_checks.id AND tied.remote_id = $pullRequest))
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
   * The other pull requests of the same repo on which the same check failed the same way, on their own commits or in a merge queue, and the red
   * stretches of its base branches that did: the newest failure first, one failure each. A failure's own pull requests, or its own stretch, are none.
   * When both failures name what failed inside them, they must share a name, and it counts
   * however it ended, fixed included. Else it counts when it was merged red or is still red. A pull request closed unmerged is none, nor is an open one with no
   * feature branch or task: what is red there is its author's own work.
   */
  repeatsOf(check: FailedCheck): RepeatedFailure[] {
    type Alike = FailedCheckRow & { on_id: string | null; on_url: string | null; on_state: string | null; on_work: number };
    const rows = this.log.db
      .query(
        `SELECT failed_checks.*, pr.id AS on_id, pr.url AS on_url, pr.state AS on_state, pr.feature_id IS NOT NULL OR pr.task_id IS NOT NULL AS on_work
         FROM failed_checks
         LEFT JOIN failed_check_pull_requests tie ON tie.failed_check_id = failed_checks.id AND failed_checks.ran_on = 'merge_queue'
         LEFT JOIN pull_requests pr ON pr.id = coalesce(failed_checks.pull_request_id, tie.pull_request_id)
         WHERE failed_checks.name = $name AND failed_checks.repo_id = $repo
         ORDER BY julianday(coalesce(failed_checks.ended_at, failed_checks.created_at)) DESC, failed_checks.id DESC, pr.id DESC`,
      )
      .all({ $name: check.name, $repo: check.repoId }) as Alike[];
    const stretches = redStretches(rows.filter((row) => row.ran_on === "base_branch").map(toFailedCheck));
    const stretchOf = (id: string): string | undefined => stretches.get(id)?.[0]!.id;
    const own = new Set(check.ranOn === "base_branch" ? [stretchOf(check.id)] : check.pullRequestId === null ? this.pullRequestsTiedTo(check.id) : [check.pullRequestId]);
    const placesOf = (held: readonly Alike[]): { key: string; pullRequestUrl: string | null; branch: string | null }[] => {
      const { id, ran_on, branch } = held[0]!;
      if (ran_on === "base_branch") return [{ key: stretchOf(id)!, pullRequestUrl: null, branch }];
      return held.filter((row) => row.on_state === "merged" || (row.on_state === "open" && row.on_work === 1)).map((row) => ({ key: row.on_id!, pullRequestUrl: row.on_url, branch: null }));
    };
    const names = new Set(check.failures);
    const newest = new Map<string, RepeatedFailure>();
    for (const held of Map.groupBy(rows, (row) => row.id).values()) {
      const places = placesOf(held).filter(({ key }) => !own.has(key) && !newest.has(key));
      if (places.length === 0) continue;
      const other = toFailedCheck(held[0]!);
      const ending = endingOf(other, held.map((row) => row.on_state));
      const sharedFailures = (other.failures ?? []).filter((name) => names.has(name));
      const bothNamed = names.size > 0 && other.failures !== null && other.failures.length > 0;
      if (bothNamed ? sharedFailures.length === 0 : ending !== "merged_red" && ending !== "open") continue;
      for (const { key, ...place } of places) newest.set(key, { id: other.id, ...place, ending, endedAt: other.endedAt, sharedFailures });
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
  pageFailedChecks({ id, ids, repoId, pullRequestIds, ranOn, since, until, limit, offset }: FailedCheckFilter): { checks: FailedCheck[]; total: number } {
    // A check with no end is in no period: its comparison is NULL.
    const matching = `FROM failed_checks WHERE ($id IS NULL OR id = $id) AND ($ids IS NULL OR id IN (SELECT value FROM json_each($ids))) AND ($repo IS NULL OR repo_id = $repo)
      AND ($ranOn IS NULL OR ran_on IN (SELECT value FROM json_each($ranOn)))
      AND ($pullRequests IS NULL OR pull_request_id IN (SELECT value FROM json_each($pullRequests))
        OR id IN (SELECT failed_check_id FROM failed_check_pull_requests WHERE pull_request_id IN (SELECT value FROM json_each($pullRequests))))
      AND ($since IS NULL OR julianday(ended_at) >= julianday($since)) AND ($until IS NULL OR julianday(ended_at) < julianday($until))`;
    const listed = (values: readonly string[] | undefined): string | null => (values === undefined ? null : JSON.stringify(values));
    const filter = { $id: id ?? null, $ids: listed(ids), $repo: repoId ?? null, $ranOn: listed(ranOn), $pullRequests: listed(pullRequestIds), $since: since ?? null, $until: until ?? null };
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

  /** The failed checks that ran on a pull request's own commits, in the order they were recorded; only those on `headCommit` when given. */
  listFailedChecks(pullRequestId: string, headCommit?: string): FailedCheck[] {
    const rows = (
      headCommit === undefined
        ? this.log.db.query("SELECT * FROM failed_checks WHERE pull_request_id = ? ORDER BY id").all(pullRequestId)
        : this.log.db.query("SELECT * FROM failed_checks WHERE pull_request_id = ? AND head_commit = ? ORDER BY id").all(pullRequestId, headCommit)
    ) as FailedCheckRow[];
    return rows.map(toFailedCheck);
  }
}

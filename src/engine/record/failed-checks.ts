// The failed checks of pull requests (trustmybot/tmb#864), of base branches after a merge and of merge queues: one row per
// failed attempt, written by the syncer and never removed, so a failure stays in the record when the check later passes.
import type { Database } from "bun:sqlite";
import { DAY_MS } from "../platform/index.ts";
import type { Actor } from "./actor.ts";
import { type EventLog, actorOf } from "./event-log.ts";
import type { FailedCheckEnding, FailedCheckPlace } from "./values.ts";

/** The most characters of each name of what failed inside a check: a name of this length may be cut. */
export const FAILURE_NAME_CHARS_MAX = 300;
/** The most names one failed check keeps, the first in its log: a check with this many may have failed in more. */
export const FAILURE_NAMES_MAX = 100;
/**
 * Stands first among those names when something failed outside any test, such as an error while a test file loads. It says nothing of what failed,
 * so it counts as never seen before: a red stretch with it neither looks flaky nor makes a later one look so, and two failures never share it.
 */
export const OUTSIDE_ANY_TEST = "(outside any test)";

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

/**
 * On how many commits after its newest failure a check of a base branch must be seen not to have run before it counts as gone: enough that one a path
 * filter skips on a few commits does not, and few enough to be reached where merge commits bring the commits of their pull requests into the history read.
 */
const GONE_AFTER_COMMITS = 10;

/** A base branch of a repository on a remote, named by the remote's text, host/owner/name. */
export type RemoteBranch = { remote: string; branch: string };

/**
 * One failed attempt on a base branch or on a merge queue's combined commit, with its pull requests by their record ids: those merged since the
 * check last passed on the branch, up to the failing commit, or those the queue dropped with that commit.
 */
export type NewBranchFailure = NewFailedCheck & { pullRequestIds: readonly string[]; commitPlace?: number };

/** A passed attempt of a check: the commit it ran on and when it ended. */
export type CheckPass = { commit: string; at: string };

/**
 * Where a result of a check stands among those on its base branch: the place of its commit, a whole number that grows with each newer commit,
 * and when it ended. A place that is not known counts as the first, and a result with no end as the first on its commit.
 */
export type BranchPosition = { place: number | null; at: string | null };
/** A pass of a check on a base branch. */
export type BranchPass = CheckPass & { place: number | null };

/** The one order of a check's results on a base branch, negative when `a` comes first: the place of the commit, and the time only on one commit. */
export const compareOnBranch = (a: BranchPosition, b: BranchPosition): number => (a.place ?? 0) - (b.place ?? 0) || Date.parse(a.at ?? EARLIEST) - Date.parse(b.at ?? EARLIEST);
const EARLIEST = new Date(0).toISOString();

/** Where a red stretch ends that no pass ended, as its check no longer runs: right after its last failure, on the commit at this place. */
const endWithoutPassAt = (place: number | null): BranchPosition => ({ place, at: LATEST });
const LATEST = new Date(8.64e15).toISOString();

/** The passes of these next to a result on a base branch: the first after it, and the last before it. */
export function passesAroundOnBranch<Pass extends BranchPosition>(result: BranchPosition, passes: readonly Pass[]): { nextPass: Pass | null; lastPass: Pass | null } {
  let nextPass: Pass | null = null;
  let lastPass: Pass | null = null;
  for (const pass of passes) {
    if (compareOnBranch(pass, result) > 0) {
      if (nextPass === null || compareOnBranch(pass, nextPass) < 0) nextPass = pass;
    } else if (lastPass === null || compareOnBranch(pass, lastPass) > 0) lastPass = pass;
  }
  return { nextPass, lastPass };
}

/** The passes of the same check around a failure, on the same pull request or base branch; the next one after a merge queue's is on the commit that merged. `noPass`: the pull request, or each of a merge queue's, had ended when they were read, and none came after the failure; on a base branch, that the check did not run on the newest commits read since. */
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
    /** The places on the base branch (BranchPosition) of its commit and of those of its next and last pass; null where not known, and for one that ran elsewhere. With `noPass` on a base branch the next one's is that of the last failure of its red stretch. With no next pass and no `noPass` it is that of the newest commit whose order to this failure is not known (recordUnordered). */
    commitPlace: number | null;
    nextPassPlace: number | null;
    lastPassPlace: number | null;
    /** What failed inside it: the names of its failed tests, or a code scan's alert titles. Null when not read yet; empty when it names none, or can no longer be read. */
    failures: string[] | null;
    createdBy: Actor;
    createdAt: string;
  };

/**
 * Another pull request, or a red stretch of a base branch, on which the same check failed the same way (repeatsOf); its newest such failure.
 * One of them is null: `branch` for a pull request, `pullRequestUrl` for a base branch. `ending` is
 * null when that pull request merged and its last read is still to come. `sharedFailures` are the names both hold, never OUTSIDE_ANY_TEST.
 */
export type RepeatedFailure = { id: string; pullRequestUrl: string | null; branch: string | null; ending: FailedCheckEnding | null; endedAt: string | null; sharedFailures: string[] };

/**
 * How a failed check ended, from its passes and the states of its pull requests: the one it ran on, or those a merge queue dropped with its
 * commit. A base branch does not end, so a failure there is open until the check passes, or is found to run no more: that is `closed`. Null when the pull requests ended and the last read is
 * still to come; a merge queue's that all closed unmerged has none to come, as no commit of them merged.
 */
export function endingOf(check: PassesAround & Pick<FailedCheck, "headCommit" | "ranOn">, pullRequestStates: readonly unknown[]): FailedCheckEnding | null {
  if (check.nextPass !== null) return check.nextPass.commit === check.headCommit ? "rerun" : "fixed";
  if (check.ranOn === "base_branch") return check.noPass ? "closed" : "open";
  if (pullRequestStates.includes("open")) return "open";
  if (pullRequestStates.includes("merged")) return check.noPass ? "merged_red" : null;
  return pullRequestStates.length > 0 && (check.noPass || check.ranOn === "merge_queue") ? "closed" : null;
}

/**
 * How a failure on a base branch stands in its red stretch: the failures of one check, by its repo, branch, workflow and name, with no pass
 * between them. A past failure is never told, so it does not count here: `isFirst` says that no earlier one but past ones is in the stretch, and
 * `newFailures` are its `failures` that no earlier failure but a past one names, null while its own are not read.
 */
export type RedStretch = { isFirst: boolean; newFailures: string[] | null };

/** A red stretch's failures in the order of their branch, and the first known pass after them, null when there is none. `end` is where it ends, at that pass or as its check no longer runs; null while it stands. */
export type RedStretchFailures = { failures: FailedCheck[]; pass: BranchPass | null; end: BranchPosition | null };

/** How long before a red stretch began an earlier one may have ended to make it look flaky. */
export const FLAKY_WITHIN_MS = 14 * DAY_MS;
/** How many such earlier stretches keep one that looks flaky quiet while it failed on fewer than FLAKY_TOLD_AT_COMMITS commits. */
export const FLAKY_QUIET_FROM = 2;
export const FLAKY_TOLD_AT_COMMITS = 2;

/** How often the failure of a red stretch that looks flaky came and passed again before, and when the first of those times began. */
export type Flakiness = { times: number; since: string };

/** A red stretch with how it looks beside the earlier ones of its check: `flaky` is null for one that does not look flaky, and one that `isQuiet` is told to nobody, nor is its pass, unless it was told before. */
export type JudgedStretch = RedStretchFailures & { flaky: Flakiness | null; isQuiet: boolean };

/** Where a failure on a base branch stands there. */
export const positionOf = ({ commitPlace, endedAt }: Pick<FailedCheck, "commitPlace" | "endedAt">): BranchPosition => ({ place: commitPlace, at: endedAt });

/** The passes a failure on a base branch holds. */
export const passesHeldBy = ({ nextPass, nextPassPlace, lastPass, lastPassPlace }: FailedCheck): BranchPass[] => [
  ...(nextPass === null ? [] : [{ ...nextPass, place: nextPassPlace }]),
  ...(lastPass === null ? [] : [{ ...lastPass, place: lastPassPlace }]),
];

/**
 * The first pass after a failure on a base branch: the one it holds, else the nearest of these, but for those on commits whose order to it is not known
 * (recordUnordered).
 */
function firstPassAfter(failure: FailedCheck, passes: readonly BranchPass[]): BranchPass | null {
  if (failure.nextPass !== null) return { ...failure.nextPass, place: failure.nextPassPlace };
  const own = positionOf(failure);
  const from = endWithoutPassAt(failure.nextPassPlace);
  return passesAroundOnBranch(failure.nextPassPlace !== null && compareOnBranch(from, own) > 0 ? from : own, passes).nextPass;
}

/** The red stretches of these failures on base branches, those of one check in the order of their ends, the one that stands last: failures with the same first pass after them have none between them. Those that ended as their check no longer ran are one with none but each other. */
function redStretches(failures: readonly FailedCheck[]): RedStretchFailures[] {
  return [...Map.groupBy(failures, ({ repoId, branch, workflow, name }) => JSON.stringify([repoId, branch, workflow, name])).values()].flatMap((held) => {
    const passes = held.flatMap(passesHeldBy);
    const stretches = new Map<string, RedStretchFailures>();
    for (const failure of held.toSorted((a, b) => compareOnBranch(positionOf(a), positionOf(b)) || (a.id < b.id ? -1 : 1))) {
      const pass = failure.noPass ? null : firstPassAfter(failure, passes);
      const end = failure.noPass ? endWithoutPassAt(failure.nextPassPlace) : pass;
      const key = end === null ? "" : `${end.place ?? 0} ${Date.parse(end.at!)}`;
      const stretch = stretches.get(key);
      if (stretch === undefined) stretches.set(key, { failures: [failure], pass, end });
      else stretch.failures.push(failure);
    }
    return [...stretches.values()].sort((a, b) => (a.end === null || b.end === null ? Number(a.end === null) - Number(b.end === null) : compareOnBranch(a.end, b.end)));
  });
}

/**
 * These stretches of one check, in the order of its branch, each judged by the ones before it. One looks flaky when the names of what failed are read
 * for each of its failures, none of which holds so many that more may be missing, and at least one earlier stretch that ended up to FLAKY_WITHIN_MS before it began names them all. One with no known pass
 * before it is no such earlier stretch, as nothing says when its failure came. One with OUTSIDE_ANY_TEST neither looks flaky nor is such an earlier stretch. Past failures count like any other.
 */
function judged(stretches: readonly RedStretchFailures[]): JudgedStretch[] {
  const [opening] = stretches;
  const passes = opening === undefined ? [] : stretches.flatMap(({ failures }) => failures.flatMap(passesHeldBy));
  const isStartKnown = opening !== undefined && passesAroundOnBranch(positionOf(opening.failures[0]!), passes).lastPass !== null;
  const known = stretches.map(({ failures, pass }, at) => ({
    names: new Set(failures.flatMap((failure) => failure.failures ?? [])),
    began: at > 0 || isStartKnown ? failures[0]!.endedAt : null,
    ended: pass?.at ?? null,
  }));
  return stretches.map((stretch, at) => {
    const { failures } = stretch;
    const began = failures[0]!.endedAt;
    const isNamed = !known[at]!.names.has(OUTSIDE_ANY_TEST) && failures.every((failure) => failure.failures !== null && failure.failures.length > 0 && failure.failures.length < FAILURE_NAMES_MAX);
    const isAlike = (earlier: (typeof known)[number]): boolean => {
      if (began === null || earlier.began === null || earlier.ended === null || earlier.names.has(OUTSIDE_ANY_TEST)) return false;
      const gap = Date.parse(began) - Date.parse(earlier.ended);
      return gap >= 0 && gap <= FLAKY_WITHIN_MS && [...known[at]!.names].every((name) => earlier.names.has(name));
    };
    const alike = isNamed ? known.slice(0, at).filter(isAlike) : [];
    const isQuiet = alike.length >= FLAKY_QUIET_FROM && new Set(failures.map(({ headCommit }) => headCommit)).size < FLAKY_TOLD_AT_COMMITS;
    return { ...stretch, flaky: alike.length === 0 ? null : { times: alike.length, since: alike[0]!.began! }, isQuiet };
  });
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
  commit_place: number | null;
  next_pass_place: number | null;
  last_pass_place: number | null;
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
  commitPlace: row.commit_place,
  nextPassPlace: row.next_pass_place,
  lastPassPlace: row.last_pass_place,
  noPass: row.no_pass === 1,
  failures: row.failures === null ? null : (JSON.parse(row.failures) as string[]),
  createdBy: actorOf(row.created_by),
  createdAt: row.created_at,
});

/** The address of the GitHub Actions run a check's page belongs to; null when it names none. */
const runPageOf = (url: string | null): string | null => /^(https?:\/\/[^/?#]+\/[^/?#]+\/[^/?#]+\/actions\/runs\/\d+)(?![^/?#])/i.exec(url ?? "")?.[1] ?? null;

/** That run as its repo's address and the run's number, which is unique only within the repo. */
const actionsRunOf = (url: string | null): string | null => runPageOf(url)?.replace(/^https?:\/\//i, "").toLowerCase() ?? null;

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

/** A pull request or a red stretch of a base branch that a failure is on, by the pull request's id or that of the stretch's first failure. */
type FailurePlace = { key: string; pullRequestUrl: string | null; branch: string | null };
/** The failures of one check name in one repo, prepared to compare each with the others: those on a place that can count as a repeat, newest first, and the keys of the places each failure is on, whether they can count or not. */
type FailuresOfName = { ownKeys: Map<string, string[]>; failures: { failure: FailedCheck; places: FailurePlace[]; ending: FailedCheckEnding | null }[] };

/** The repeats of a check among the failures of its name and repo, by the rule of repeatsOf. */
function repeatsAmong({ ownKeys, failures }: FailuresOfName, check: FailedCheck): RepeatedFailure[] {
  const own = new Set(ownKeys.get(check.id));
  const names = new Set(check.failures);
  const newest = new Map<string, RepeatedFailure>();
  for (const { failure: other, places: on, ending } of failures) {
    const places = on.filter(({ key }) => !own.has(key) && !newest.has(key));
    if (places.length === 0) continue;
    const sharedFailures = (other.failures ?? []).filter((name) => name !== OUTSIDE_ANY_TEST && names.has(name));
    const bothNamed = names.size > 0 && other.failures !== null && other.failures.length > 0;
    if (bothNamed ? sharedFailures.length === 0 : ending !== "merged_red" && ending !== "open") continue;
    for (const { key, ...place } of places) newest.set(key, { id: other.id, ...place, ending, endedAt: other.endedAt, sharedFailures });
  }
  return [...newest.values()];
}

export class FailedCheckRepository {
  /** The one order of a check's results on a base branch, for the syncer, which finds the passes by it, and what planners are told of a check that no longer runs there. */
  readonly onBranch = { compare: compareOnBranch, passesAround: passesAroundOnBranch, passesHeldBy, endWithoutPassAt, goneAfterCommits: GONE_AFTER_COMMITS };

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
          this.add(actor, { ran_on: ranOn, repo_id: remoteRow.repo_id, remote: remoteRow.id, branch, pull_requests: [...new Set(check.pullRequestIds)].sort(), ...(ranOn === "base_branch" && check.commitPlace !== undefined ? { commit_place: check.commitPlace } : {}) }, check);
          added += 1;
        } else if (ranOn === "merge_queue" && held.ran_on === "merge_queue") {
          this.tiePullRequests(actor, held.id, check.pullRequestIds);
        }
      }
      return added;
    });
  }

  /** Ties more pull requests to a failure in a merge queue; those tied already write nothing. */
  private tiePullRequests(actor: Actor, id: string, pullRequestIds: readonly string[]): void {
    this.setPullRequests(actor, id, [...this.pullRequestsTiedTo(id), ...pullRequestIds]);
  }

  /** Ties a failure to these pull requests in the place of those held, as those merged since a last pass that was read after it; the same ones write nothing. */
  setPullRequests(actor: Actor, id: string, pullRequestIds: readonly string[]): void {
    const all = [...new Set(pullRequestIds)].sort();
    if (JSON.stringify(all) !== JSON.stringify(this.pullRequestsTiedTo(id).sort())) this.log.update(actor, "failed_check", id, { pull_requests: all });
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
    return this.pullRequestsTiedToEach([id]).get(id) ?? [];
  }

  /** `pullRequestsTiedTo` for many failures in one read; one with none is left out. */
  pullRequestsTiedToEach(ids: readonly string[]): Map<string, string[]> {
    const rows = this.log.db
      .query(
        `SELECT tie.failed_check_id AS checkId, pr.id FROM failed_check_pull_requests tie JOIN pull_requests pr ON pr.id = tie.pull_request_id
         WHERE tie.failed_check_id IN (SELECT value FROM json_each(?)) ORDER BY julianday(coalesce(pr.remote_merged_at, pr.created_at)) DESC, pr.id DESC`,
      )
      .all(JSON.stringify(ids)) as { checkId: string; id: string }[];
    return new Map([...Map.groupBy(rows, (row) => row.checkId)].map(([checkId, tied]) => [checkId, tied.map((row) => row.id)]));
  }

  /** The remote repository whose branch a failure ran on, as host/owner/name; null for one on a pull request, which names its own. */
  remoteOf(id: string): string | null {
    return this.remotesOf([id]).get(id) ?? null;
  }

  /** `remoteOf` for many failures in one read; one on a pull request is left out. */
  remotesOf(ids: readonly string[]): Map<string, string> {
    const rows = this.log.db
      .query("SELECT failed_checks.id, remotes.url FROM failed_checks JOIN remotes ON remotes.id = failed_checks.remote WHERE failed_checks.id IN (SELECT value FROM json_each(?))")
      .all(JSON.stringify(ids)) as { id: string; url: string }[];
    return new Map(rows.map(({ id, url }) => [id, url]));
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

  /** Every failure held on a base branch. */
  baseFailures({ remote, branch }: RemoteBranch): FailedCheck[] {
    const rows = this.log.db
      .query(
        `SELECT failed_checks.* FROM failed_checks JOIN remotes ON remotes.id = failed_checks.remote
         WHERE ran_on = 'base_branch' AND remotes.url = ? AND branch = ? ORDER BY failed_checks.id`,
      )
      .all(remote, branch) as FailedCheckRow[];
    return rows.map(toFailedCheck);
  }

  /** The failures on a base branch with no later pass known, but for those whose check no longer runs. */
  unendedBaseFailures(on: RemoteBranch): FailedCheck[] {
    return this.baseFailures(on).filter(({ nextPass, noPass }) => nextPass === null && !noPass);
  }

  /** Ends failures of one check on a base branch, all those that stand, as the check no longer runs there: no pass of it is known. */
  endWithoutPass(actor: Actor, ids: readonly string[]): void {
    this.log.transaction(() => {
      const places = ids.map((id) => this.getFailedCheck(id)!).map(({ commitPlace, nextPassPlace }) => Math.max(commitPlace ?? 0, nextPassPlace ?? 0));
      for (const id of ids) this.log.update(actor, "failed_check", id, { no_pass: 1, next_pass_place: Math.max(...places) });
    });
  }

  /** Keeps that the order of a standing failure on a base branch to the commits up to the one at `place` is not known: no pass on those ends it. */
  recordUnordered(actor: Actor, id: string, place: number): void {
    this.log.transaction(() => {
      if (this.getFailedCheck(id)!.nextPassPlace !== place) this.log.update(actor, "failed_check", id, { next_pass_place: place });
    });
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

  /** The red stretches of a base branch failure's own check, in the order of the branch; none for one that ran elsewhere, or that the record does not hold. */
  private stretchesOfCheck(id: string): JudgedStretch[] {
    const check = this.getFailedCheck(id);
    if (check?.ranOn !== "base_branch") return [];
    const rows = this.log.db.query("SELECT * FROM failed_checks WHERE ran_on = 'base_branch' AND repo_id = ? AND branch = ? AND name = ? AND workflow IS ?").all(check.repoId, check.branch, check.name, check.workflow) as FailedCheckRow[];
    return judged(redStretches(rows.map(toFailedCheck)));
  }

  /** The failures of the red stretch a failure on a base branch is in, itself included, in the order of the branch; none for one that ran elsewhere, or that the record does not hold. */
  failuresOfStretch(id: string): FailedCheck[] {
    return this.stretchesOfCheck(id).find(({ failures }) => failures.some((each) => each.id === id))?.failures ?? [];
  }

  /** The failures of `failuresOfStretch` that may be told: all but the past ones. */
  tellableOfStretch(id: string): FailedCheck[] {
    return this.failuresOfStretch(id).filter((each) => !this.isPast(each.id));
  }

  /** The stretches of `stretchesOfCheck` with only the failures that may be told, all but the past ones; one with none is left out. */
  tellableStretches(id: string): JudgedStretch[] {
    return this.stretchesOfCheck(id)
      .map((stretch) => ({ ...stretch, failures: stretch.failures.filter((each) => !this.isPast(each.id)) }))
      .filter(({ failures }) => failures.length > 0);
  }

  /** Whether a failed check was recorded as past, so that nobody is told of it. */
  isPast(id: string): boolean {
    return this.log.history(id)[0]?.data.past === true;
  }

  /** How a failure on a base branch stands in its red stretch, among all its failures that may be told or only those `counted` and itself; null for a past one, one that ran elsewhere, or one that the record does not hold. */
  redStretchOf(id: string, counted?: ReadonlySet<string>): RedStretch | null {
    const stretch = this.tellableOfStretch(id).filter((each) => counted === undefined || each.id === id || counted.has(each.id));
    const at = stretch.findIndex((each) => each.id === id);
    if (at === -1) return null;
    const named = new Set(stretch.slice(0, at).flatMap(({ failures }) => failures ?? []));
    return { isFirst: at === 0, newFailures: stretch[at]!.failures?.filter((name) => !named.has(name)) ?? null };
  }

  /** The failures on base branches that no later pass ended, nor that their check no longer runs, that some session was given and this one was not, oldest first. A turn with nothing new asks this, so it starts from the few failures that ran on no pull request. */
  redNotGivenTo(sessionId: string): string[] {
    const given = "SELECT 1 FROM events JOIN deliveries ON deliveries.event_id = events.id WHERE events.record_id = failed_checks.id";
    const rows = this.log.db
      .query(
        `SELECT id FROM failed_checks WHERE pull_request_id IS NULL AND ran_on = 'base_branch' AND next_pass_commit IS NULL AND no_pass = 0
           AND EXISTS (${given}) AND NOT EXISTS (${given} AND deliveries.session_id = ?) ORDER BY id`,
      )
      .all(sessionId) as { id: string }[];
    return rows.map(({ id }) => id);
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

  /**
   * The events of the failed checks of one workflow at one place, by the check they are of, oldest first. The place is that of the failed check
   * `id`: its pull request, or its branch and whether the merge queue ran it. With `passCommit` they are those that tell of a pass on that
   * commit, else all others of the failures on the commit of `id`: on a base branch those that tell that a check no longer runs there with
   * `isGone`, or all but those. None for a check with no workflow.
   */
  eventsOfWorkflow(id: string, passCommit: string | null, isGone = false): { id: string; checkId: string }[] {
    return this.log.db
      .query(
        `SELECT events.id, other.id AS checkId FROM failed_checks held
         JOIN failed_checks other ON other.workflow = held.workflow AND other.repo_id = held.repo_id AND other.ran_on = held.ran_on
           AND other.pull_request_id IS held.pull_request_id AND other.remote IS held.remote AND other.branch IS held.branch
           AND ($passCommit IS NOT NULL OR other.head_commit = held.head_commit)
         JOIN events ON events.record_id = other.id AND json_extract(events.data, '$.next_pass_commit') IS $passCommit
           AND (held.ran_on <> 'base_branch' OR coalesce(json_extract(events.data, '$.no_pass'), 0) = $isGone)
         WHERE held.id = $id ORDER BY events.id`,
      )
      .all({ $id: id, $passCommit: passCommit, $isGone: Number(isGone) }) as { id: string; checkId: string }[];
  }

  /** The ids of the requests ever made about these events of failed checks, those that ended included, oldest first. */
  requestsAbout(eventIds: readonly string[]): string[] {
    return (this.log.db.query("SELECT id FROM messages WHERE kind = 'request' AND about_event IN (SELECT value FROM json_each(?)) ORDER BY id").all(JSON.stringify(eventIds)) as { id: string }[]).map(({ id }) => id);
  }

  /** The page of the GitHub Actions run that all these checks belong to; null when they share none. */
  runPageOf(checks: readonly Pick<FailedCheck, "url">[]): string | null {
    const [first = null, ...others] = new Set(checks.map(({ url }) => actionsRunOf(url)));
    return first === null || others.length > 0 ? null : runPageOf(checks[0]!.url);
  }

  /** Keeps the passes found around a failed check, with their places on a base branch; a pass already known stays when none is found now, and no change writes nothing. */
  recordPasses(actor: Actor, id: string, found: { nextPass: (CheckPass & { place?: number | null }) | null; lastPass: (CheckPass & { place?: number | null }) | null; noPass: boolean }): void {
    this.log.transaction(() => {
      const held = this.log.db.query("SELECT * FROM failed_checks WHERE id = ?").get(id) as FailedCheckRow;
      const facts: Record<string, unknown>[] = [
        ...(found.nextPass === null ? [] : [{ next_pass_commit: found.nextPass.commit, next_pass_at: found.nextPass.at, next_pass_place: found.nextPass.place ?? null }]),
        ...(found.lastPass === null ? [] : [{ last_pass_commit: found.lastPass.commit, last_pass_at: found.lastPass.at, last_pass_place: found.lastPass.place ?? null }]),
        { no_pass: Number(found.noPass) },
      ];
      // A pass that changed is written whole, so its event says which pass it is; a place that is not known is left out.
      const changed = Object.assign({}, ...facts.filter((fact) => Object.entries(fact).some(([column, value]) => held[column as keyof FailedCheckRow] !== value)));
      for (const column of ["next_pass_place", "last_pass_place"] as const) if (changed[column] === null && held[column] === null) delete changed[column];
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
   * When both failures name what failed inside them, they must share a name, for which OUTSIDE_ANY_TEST does not count, and it counts
   * however it ended, fixed included. Else it counts when it was merged red or is still red. A pull request closed unmerged is none, nor is an open one with no
   * feature branch or task: what is red there is its author's own work.
   */
  repeatsOf(check: FailedCheck): RepeatedFailure[] {
    return this.repeatsReader()(check);
  }

  /** `repeatsOf` for many checks: the failures of one name and repo are read once, at the first check that has them. It answers from what it read then, so keep it for one read only. */
  repeatsReader(): (check: FailedCheck) => RepeatedFailure[] {
    const read = new Map<string, FailuresOfName>();
    return (check) => {
      const key = JSON.stringify([check.repoId, check.name]);
      let failures = read.get(key);
      if (failures === undefined) read.set(key, (failures = this.failuresOfName(check)));
      return repeatsAmong(failures, check);
    };
  }

  private failuresOfName({ name, repoId }: Pick<FailedCheck, "name" | "repoId">): FailuresOfName {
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
      .all({ $name: name, $repo: repoId }) as Alike[];
    const held = [...Map.groupBy(rows, (row) => row.id).values()].map((on) => ({ failure: toFailedCheck(on[0]!), on }));
    const stretches = new Map(redStretches(held.flatMap(({ failure }) => (failure.ranOn === "base_branch" ? [failure] : []))).flatMap(({ failures }) => failures.map(({ id }) => [id, failures[0]!.id])));
    const placesOf = (failure: FailedCheck, on: readonly Alike[]): FailurePlace[] =>
      failure.ranOn === "base_branch"
        ? [{ key: stretches.get(failure.id)!, pullRequestUrl: null, branch: failure.branch }]
        : on.filter((row) => row.on_state === "merged" || (row.on_state === "open" && row.on_work === 1)).map((row) => ({ key: row.on_id!, pullRequestUrl: row.on_url, branch: null }));
    return {
      ownKeys: new Map(held.map(({ failure: { id, ranOn }, on }) => [id, ranOn === "base_branch" ? [stretches.get(id)!] : on.flatMap((row) => row.on_id ?? [])])),
      failures: held.map(({ failure, on }) => ({ failure, places: placesOf(failure, on), ending: endingOf(failure, on.map((row) => row.on_state)) })).filter(({ places }) => places.length > 0),
    };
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

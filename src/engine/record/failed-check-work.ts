// What a failed check belongs to (trustmybot/tmb#886): the tasks it may come from, their worker runs and
// the review that had passed its commit. Worked out from the record on each read and never stored. The
// tasks are candidates, not blame: the remote does not say which task of a branch broke a check. The tasks
// a branch review covers are worked out here too, by the same order of the branch's commits.
import { endOf, fixTasks, passesBefore, pullRequestsOf } from "./ci-rework.ts";
import { endingOf, type FailedCheck, type FailedCheckFilter, type RepeatedFailure } from "./failed-checks.ts";
import type { MirroredRow } from "./mirror.ts";
import type { Review } from "./reviews.ts";
import type { Run } from "./runs.ts";
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";
import { DONE, type FailedCheckEnding, MERGED } from "./values.ts";
import { WORKER } from "./actor.ts";

/** The remote's word for checks that all passed. */
export const CHECKS_PASSED = "success";

export type CandidateTask = { task: Task; workerRuns: Run[] };
/** A passing review of the failing commit, or of the head commit of a pull request tied to the failure; `run` is the reviewer's, through the review a rebase carried, or null when the record names none. */
export type PassedReview = { id: string; at: string; pullRequestId: string; commit: string; run: Run | null };
/** A pull request a failed check is of; `author` is the remote account that opened it, `headCommit` the commit the failure is judged by (pullRequestsOf), each null when the record names none. */
export type PullRequestOfCheck = { id: string; url: string; author: string | null; headCommit: string | null };

export type FailedCheckWork = {
  check: FailedCheck;
  /** The pull request it ran on; null for one on a base branch or a merge queue. */
  pullRequestUrl: string | null;
  /** The pull request it ran on, or those tied to it, the last merged first. */
  pullRequests: PullRequestOfCheck[];
  /** How it ended; null when its pull requests ended and were not read since. */
  ending: FailedCheckEnding | null;
  /** The other pull requests, and red stretches of base branches, of its repo on which the same check failed the same way (repeatsOf), newest first. */
  repeats: RepeatedFailure[];
  /** False when none of its pull requests has a feature branch or task or holds a task's commit: it is not tied to local work. */
  linked: boolean;
  /**
   * The tasks folded after `passedAt`, up to the failing commit, oldest fold first; a task's own pull request gives that task, and one linked to no single work each task it holds a commit of.
   * Of one on a base branch or a merge queue, all the tasks of its pull requests, the first merged first: of a feature branch's, those folded in the round its head commit is of.
   */
  mayComeFrom: CandidateTask[];
  /** The last tip up to the failing one on which this check is known to have passed, else the last before it on which all checks were; null when none is, and for one on a base branch or a merge queue, whose `lastPass` says it. */
  passedAt: string | null;
  /** The reviews that had passed the failing commit, or the head commit of each pull request tied to it (passesBefore); empty when none had. */
  passedReviews: PassedReview[];
  /** The tasks started or reopened to fix it, by their recorded cause: certain, unlike `mayComeFrom`. */
  fixedBy: CandidateTask[];
};

export type FailedCheckPage = { checks: FailedCheckWork[]; total: number };

/** One tip a feature branch had: a task's fold, a move feature_start or the former feature_update made, or a commit a fold was put on that tmb did not make. */
type TipMove = { commit: string; at: string; eventId: string; task: Task | null; newRound: boolean };

/**
 * The tips of a feature branch in order, from the events. Each fold is one commit put on the tip before it,
 * so this order is the branch's own: a commit holds every task folded up to it. A fold records that tip
 * (`from`); one that is no known move was made by hand, and comes right before the fold.
 */
function tipMoves(store: Store, featureId: string): TipMove[] {
  const moves: TipMove[] = [];
  for (const { id, at, data } of store.history(featureId)) {
    if (typeof data.to === "string") moves.push({ commit: data.to, at, eventId: id, task: null, newRound: data.reopened_from === MERGED });
  }
  const from = new Map<TipMove, string>();
  for (const task of store.listFeatureTasks(featureId)) {
    for (const { id, at, data } of store.history(task.id)) {
      if (data.state !== DONE || typeof data.commit_sha !== "string") continue;
      const fold = { commit: data.commit_sha, at, eventId: id, task, newRound: false };
      moves.push(fold);
      if (typeof data.from === "string") from.set(fold, data.from);
    }
  }
  const known = new Set(moves.map((move) => move.commit));
  return moves
    .sort((a, b) => (a.eventId < b.eventId ? -1 : 1))
    .flatMap((move) => {
      const tip = from.get(move);
      return tip === undefined || known.has(tip) ? [move] : [{ ...move, commit: tip, task: null }, move];
    });
}

/**
 * What the record holds of a feature branch: its tips in order, the commits on which the checks of the pull requests
 * tmb linked to it are recorded as passed as a whole, and when any pull request linked to it, by evidence too, first showed each
 * commit, as a head or with a failed check ended on it, or a panel reviewer reported on it.
 */
type Branch = { moves: TipMove[]; passed: Set<string>; shown: Map<string, number> };

function readBranch(store: Store, featureId: string): Branch {
  const passed = new Set<string>();
  const shown = new Map<string, number>();
  const show = (commit: string, at: number) => shown.set(commit, Math.min(at, shown.get(commit) ?? at));
  for (const { id: pullRequestId, own } of store.failedChecks.pullRequestsOfFeature(featureId)) {
    let head: unknown = null;
    for (const { at, data } of store.history(pullRequestId)) {
      if (typeof data.head_commit === "string") show(data.head_commit, Date.parse(at));
      head = data.head_commit ?? head;
      if (own && data.checks === CHECKS_PASSED && typeof head === "string") passed.add(head);
    }
    for (const check of store.listFailedChecks(pullRequestId)) show(check.headCommit, endOf(check));
  }
  for (const report of store.listPanelReports(featureId)) show(report.commitSha, Date.parse(report.createdAt));
  return { moves: tipMoves(store, featureId), passed, shown };
}

/**
 * Where a commit stands among the branch's moves, -1 for before them all. A known tip stands at the first move to it,
 * so the tip a merged branch was reopened at is still the merged round's. Any other commit is a later one than the
 * moves recorded by the time the record first shows it: on any of the branch's pull requests, or reviewed.
 */
function placeOf(store: Store, { moves, shown }: Branch, commit: string): { place: number; known: boolean } {
  const tip = moves.findIndex((move) => move.commit === commit);
  if (tip !== -1) return { place: tip, known: true };
  const seen = Math.min(shown.get(commit) ?? Infinity, ...store.listCommitReviews(commit).map((review) => Date.parse(review.createdAt)));
  return { place: moves.findLastIndex((move) => Date.parse(move.at) <= seen), known: false };
}

/** The move that started the round the move at `place` is in; -1 in the branch's first round. */
const roundStart = (moves: TipMove[], place: number): number => moves.findLastIndex((move, index) => index <= place && move.newRound);

/** The tasks folded after the move at `after`, up to the one at `place`, each once, oldest fold first. */
function tasksFolded(moves: TipMove[], after: number, place: number): Task[] {
  const tasks = new Map<string, Task>();
  for (const { task } of moves.slice(after + 1, place + 1)) if (task !== null) tasks.set(task.id, task);
  return [...tasks.values()];
}

/** A review of a feature branch, and the tasks it covers. */
export type BranchReviewTasks = { review: Review; tasks: Task[] };

/**
 * Each review of a feature branch with the tasks folded into the branch up to the reviewed commit, in the review's own
 * round: a merged round's tasks are on the base branch already, so a review of the next round does not cover them.
 */
export function tasksOfBranchReviews(store: Store): BranchReviewTasks[] {
  const branches = new Map<string, Branch>();
  return store.listReviews().flatMap((review) => {
    if (review.featureId === null) return [];
    let branch = branches.get(review.featureId);
    if (branch === undefined) branches.set(review.featureId, (branch = readBranch(store, review.featureId)));
    const { place } = placeOf(store, branch, review.commitSha);
    return [{ review, tasks: tasksFolded(branch.moves, roundStart(branch.moves, place), place) }];
  });
}

/** FailedCheckWork before its runs are read: a page reads those of all its checks at once. */
type WorkWithoutRuns = Omit<FailedCheckWork, "mayComeFrom" | "passedReviews" | "fixedBy"> & { mayComeFrom: Task[]; passedReviews: (Omit<PassedReview, "run"> & { runId: string | null })[]; fixedBy: Task[] };

function passedReviewsOf(store: Store, check: FailedCheck): WorkWithoutRuns["passedReviews"] {
  return passesBefore(store, check).map(({ pullRequestId, review }) => {
    let judged = review;
    while (judged.runId === null && judged.carriedFrom !== null) {
      const from = store.getReview(judged.carriedFrom);
      if (from === null) break;
      judged = from;
    }
    return { id: review.id, at: review.createdAt, pullRequestId, commit: review.commitSha, runId: judged.runId };
  });
}

/** Reads the work behind failed checks; a branch's tips and passes are read once for all of its checks. */
class WorkReader {
  private readonly branches = new Map<string, Branch>();

  private readonly fixes: Map<string, Task[]>;

  constructor(private readonly store: Store) {
    this.fixes = fixTasks(store);
  }

  worksOf(checks: readonly FailedCheck[]): FailedCheckWork[] {
    const works = checks.map((check) => this.workOf(check));
    const workerRuns = Map.groupBy(this.store.runs.listRunsOfTasks(works.flatMap((work) => [...work.mayComeFrom, ...work.fixedBy].map((task) => task.id))).filter((run) => run.role === WORKER), (run) => run.taskId);
    const reviewerRuns = new Map(this.store.runs.runsWithIds(works.flatMap((work) => work.passedReviews.flatMap(({ runId }) => runId ?? []))).map((run) => [run.id, run]));
    const withRuns = (task: Task): CandidateTask => ({ task, workerRuns: workerRuns.get(task.id) ?? [] });
    return works.map((work) => ({
      ...work,
      mayComeFrom: work.mayComeFrom.map(withRuns),
      passedReviews: work.passedReviews.map(({ runId, ...review }) => ({ ...review, run: (runId === null ? undefined : reviewerRuns.get(runId)) ?? null })),
      fixedBy: work.fixedBy.map(withRuns),
    }));
  }

  private workOf(check: FailedCheck): WorkWithoutRuns {
    const { store } = this;
    const held = pullRequestsOf(store, check).map(({ id, commit }) => ({ commit, row: store.mirror.rowOf("pull_request", id)! }));
    const own = check.pullRequestId === null ? undefined : held[0]?.row;
    const { tasks, passedAt } =
      typeof own?.feature_id === "string" && typeof own.task_id !== "string"
        ? this.candidates(own.feature_id, check)
        : { tasks: [...new Map(held.toReversed().flatMap(({ row, commit }) => this.tasksOf(row, commit)).map((task) => [task.id, task])).values()], passedAt: null };
    const linked = held.some(({ row }) => typeof row.feature_id === "string") || tasks.length > 0;
    return {
      check,
      pullRequestUrl: own === undefined ? null : String(own.url),
      pullRequests: held.map(({ row, commit }) => ({ id: row.id, url: String(row.url), author: typeof row.author === "string" ? row.author : null, headCommit: commit })),
      ending: endingOf(check, held.map(({ row }) => row.state)),
      repeats: store.failedChecks.repeatsOf(check),
      linked,
      mayComeFrom: tasks,
      passedAt,
      passedReviews: linked ? passedReviewsOf(store, check) : [],
      fixedBy: this.fixes.get(check.id) ?? [],
    };
  }

  private branchOf(featureId: string): Branch {
    let branch = this.branches.get(featureId);
    if (branch === undefined) this.branches.set(featureId, (branch = readBranch(this.store, featureId)));
    return branch;
  }

  /** The tasks of a pull request at its commit `head`: its own task, or those folded up to there in that round of its feature branch, or those it holds commits of. */
  private tasksOf({ id, task_id: taskId, feature_id: featureId }: MirroredRow, head: string | null): Task[] {
    const { store } = this;
    if (typeof taskId === "string") return [store.getTask(taskId)!];
    if (typeof featureId !== "string") return store.pullRequestTasks.list(id).map((link) => store.getTask(link.task)!);
    const branch = this.branchOf(featureId);
    const place = head === null ? branch.moves.length - 1 : placeOf(store, branch, head).place;
    return tasksFolded(branch.moves, roundStart(branch.moves, place), place);
  }

  /**
   * The branch's tasks folded after the last tip known to have passed, up to the failing commit: by this check's own last
   * pass when that was on a known tip, else by the pull request's whole result; a pass on any other
   * commit is not placed. A failing commit that is no known tip is later than the move it is placed at
   * (placeOf), so a pass on that move counts. A merged round's
   * tasks are on the base branch already, so a failure of the next round does not come from them.
   */
  private candidates(featureId: string, check: FailedCheck): { tasks: Task[]; passedAt: string | null } {
    const branch = this.branchOf(featureId);
    const { moves, passed } = branch;
    const { place: failing, known } = placeOf(this.store, branch, check.headCommit);
    const ownPass = moves.findLastIndex((move, index) => index <= failing && move.commit === check.lastPass?.commit);
    const passing = ownPass !== -1 ? ownPass : moves.findLastIndex((move, index) => index < (known ? failing : failing + 1) && passed.has(move.commit));
    const round = roundStart(moves, failing);
    return { tasks: tasksFolded(moves, Math.max(passing, round), failing), passedAt: passing > round ? moves[passing]!.commit : null };
  }
}

/** The failed checks of one task, newest first: those it was started or reopened to fix, and those it may have caused, as one of their `mayComeFrom`. */
export function failedChecksOfTask(store: Store, task: Task): { startedToFix: FailedCheckWork[]; mayHaveCaused: FailedCheckWork[] } {
  const all = { limit: Number.MAX_SAFE_INTEGER, offset: 0 };
  const ids = [...fixTasks(store)].filter(([, tasks]) => tasks.some((each) => each.id === task.id)).map(([id]) => id);
  const pullRequestIds = store.failedChecks.pullRequestsOfTask(task.id, task.featureId);
  return {
    startedToFix: pageFailedCheckWork(store, { ids, ...all }).checks,
    mayHaveCaused: pageFailedCheckWork(store, { pullRequestIds, ...all }).checks.filter((work) => work.mayComeFrom.some((each) => each.task.id === task.id)),
  };
}

/**
 * One page of failed checks with the work each belongs to, the newest failure first, and how many the filter
 * matches in all; with `escapedReview`, only those whose commit the review had passed (passesBefore), whether or not a
 * task names them. That rule reads each failure, so the page is cut after it.
 */
export function pageFailedCheckWork(store: Store, { escapedReview = false, ...filter }: FailedCheckFilter & { escapedReview?: boolean }): FailedCheckPage {
  let { checks, total } = store.failedChecks.pageFailedChecks(escapedReview ? { ...filter, limit: Number.MAX_SAFE_INTEGER, offset: 0 } : filter);
  if (escapedReview) {
    const escaped = checks.filter((check) => passesBefore(store, check).length > 0);
    checks = escaped.slice(filter.offset, filter.offset + filter.limit);
    total = escaped.length;
  }
  return { checks: new WorkReader(store).worksOf(checks), total };
}

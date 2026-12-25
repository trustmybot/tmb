// What a failed check belongs to (trustmybot/tmb#886): the tasks it may come from, their worker runs and
// the review that had passed its commit. Worked out from the record on each read and never stored. The
// tasks are candidates, not blame: the remote does not say which task of a branch broke a check. The tasks
// a branch review covers are worked out here too, by the same order of the branch's commits.
import { endOf, fixTasks, passBefore } from "./ci-rework.ts";
import { endingOf, type FailedCheck, type FailedCheckFilter, type RepeatedFailure } from "./failed-checks.ts";
import type { Review } from "./reviews.ts";
import type { Run } from "./runs.ts";
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";
import { DONE, type FailedCheckEnding, MERGED } from "./values.ts";
import { WORKER } from "./actor.ts";

/** The remote's word for checks that all passed. */
export const CHECKS_PASSED = "success";

export type CandidateTask = { task: Task; workerRuns: Run[] };
/** A passing review of the failing commit; `run` is the reviewer's, through the review a rebase carried, or null when the record names none. */
export type PassedReview = { id: string; at: string; run: Run | null };

export type FailedCheckWork = {
  check: FailedCheck;
  pullRequestUrl: string;
  /** How it ended; null when its pull request ended and was not read since. */
  ending: FailedCheckEnding | null;
  /** The other pull requests of its repo on which the same check failed the same way (repeatsOf), newest first. */
  repeats: RepeatedFailure[];
  /** The remote account that opened its pull request; null when the record names none. */
  author: string | null;
  /** False when its pull request has no feature branch or task and holds no task's commit: it is not tied to local work. */
  linked: boolean;
  /** The tasks folded after `passedAt`, up to the failing commit, oldest fold first; a task's own pull request gives that task, and one linked to no single work each task it holds a commit of. */
  mayComeFrom: CandidateTask[];
  /** The last tip up to the failing one on which this check is known to have passed, else the last before it on which all checks were; null when none is. */
  passedAt: string | null;
  /** The review that had passed the failing commit (passBefore); empty when none had. */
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

function passedReviewsOf(store: Store, check: FailedCheck): PassedReview[] {
  const review = passBefore(store, check);
  if (review === null) return [];
  let judged = review;
  while (judged.runId === null && judged.carriedFrom !== null) {
    const from = store.getReview(judged.carriedFrom);
    if (from === null) break;
    judged = from;
  }
  return [{ id: review.id, at: review.createdAt, run: judged.runId === null ? null : store.getRun(judged.runId) }];
}

/** Reads the work behind failed checks; a branch's tips and passes are read once for all of its checks. */
class WorkReader {
  private readonly branches = new Map<string, Branch>();

  private readonly fixes: Map<string, Task[]>;

  constructor(private readonly store: Store) {
    this.fixes = fixTasks(store);
  }

  private withRuns(task: Task): CandidateTask {
    return { task, workerRuns: this.store.listTaskRuns(task.id).filter((run) => run.role === WORKER) };
  }

  workOf(check: FailedCheck): FailedCheckWork {
    const { store } = this;
    const pullRequest = store.mirror.rowOf("pull_request", check.pullRequestId)!;
    const { task_id: taskId, feature_id: featureId } = pullRequest;
    let tasks: Task[] = [];
    let passedAt: string | null = null;
    if (typeof taskId === "string") tasks = [store.getTask(taskId)!];
    else if (typeof featureId === "string") ({ tasks, passedAt } = this.candidates(featureId, check));
    else tasks = store.pullRequestTasks.list(check.pullRequestId).map((link) => store.getTask(link.task)!);
    const linked = typeof featureId === "string" || tasks.length > 0;
    return {
      check,
      pullRequestUrl: String(pullRequest.url),
      ending: endingOf(check, pullRequest.state),
      repeats: store.failedChecks.repeatsOf(check),
      author: typeof pullRequest.author === "string" ? pullRequest.author : null,
      linked,
      mayComeFrom: tasks.map((task) => this.withRuns(task)),
      passedAt,
      passedReviews: linked ? passedReviewsOf(store, check) : [],
      fixedBy: (this.fixes.get(check.id) ?? []).map((task) => this.withRuns(task)),
    };
  }

  /**
   * The branch's tasks folded after the last tip known to have passed, up to the failing commit: by this check's own last
   * pass when that was on a known tip, else by the pull request's whole result; a pass on any other
   * commit is not placed. A failing commit that is no known tip is later than the move it is placed at
   * (placeOf), so a pass on that move counts. A merged round's
   * tasks are on the base branch already, so a failure of the next round does not come from them.
   */
  private candidates(featureId: string, check: FailedCheck): { tasks: Task[]; passedAt: string | null } {
    let branch = this.branches.get(featureId);
    if (branch === undefined) this.branches.set(featureId, (branch = readBranch(this.store, featureId)));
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
 * matches in all; with `escapedReview`, only those whose commit the review had passed (passBefore), whether or not a
 * task names them. That rule reads each failure, so the page is cut after it.
 */
export function pageFailedCheckWork(store: Store, { escapedReview = false, ...filter }: FailedCheckFilter & { escapedReview?: boolean }): FailedCheckPage {
  let { checks, total } = store.failedChecks.pageFailedChecks(escapedReview ? { ...filter, limit: Number.MAX_SAFE_INTEGER, offset: 0 } : filter);
  if (escapedReview) {
    const escaped = checks.filter((check) => passBefore(store, check) !== null);
    checks = escaped.slice(filter.offset, filter.offset + filter.limit);
    total = escaped.length;
  }
  const reader = new WorkReader(store);
  return { checks: checks.map((check) => reader.workOf(check)), total };
}

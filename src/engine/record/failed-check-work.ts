// What a failed check belongs to (trustmybot/tmb#886): the tasks it may come from, their worker runs and
// the review that had passed its commit. Worked out from the record on each read and never stored. The
// tasks are candidates, not blame: the remote does not say which task of a branch broke a check.
import { endOf, fixTasks, passBefore } from "./ci-rework.ts";
import { endingOf, type FailedCheck, type FailedCheckFilter, type RepeatedFailure } from "./failed-checks.ts";
import type { Run } from "./runs.ts";
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";
import { DONE, type FailedCheckEnding, MERGED } from "./values.ts";

/** The remote's word for checks that all passed. */
const CHECKS_PASSED = "success";
const WORKER = "worker";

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
  /** False when its pull request has no feature branch or task: it is not tied to local work. */
  linked: boolean;
  /** The tasks folded after `passedAt`, up to the failing commit, oldest fold first; a task's own pull request gives that task. */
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

/** The commits on which the checks of the feature branch's pull requests are recorded as passed, as a whole. */
function passedCommits(store: Store, featureId: string): Set<string> {
  const passed = new Set<string>();
  for (const pullRequestId of store.failedChecks.pullRequestsOfFeature(featureId)) {
    let head: unknown = null;
    for (const { data } of store.history(pullRequestId)) {
      head = data.head_commit ?? head;
      if (data.checks === CHECKS_PASSED && typeof head === "string") passed.add(head);
    }
  }
  return passed;
}

/** The first moment the record shows the failing commit at all: as a pull request's head, reviewed, or with its check ended. */
function firstSeen(store: Store, check: FailedCheck): number {
  const asHead = store.history(check.pullRequestId).filter((event) => event.data.head_commit === check.headCommit);
  return Math.min(endOf(check), ...[...asHead.map((event) => event.at), ...store.listCommitReviews(check.headCommit).map((review) => review.createdAt)].map((at) => Date.parse(at)));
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
  private readonly branches = new Map<string, { moves: TipMove[]; passed: Set<string> }>();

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
    const linked = typeof taskId === "string" || typeof featureId === "string";
    let tasks: Task[] = [];
    let passedAt: string | null = null;
    if (typeof taskId === "string") tasks = [store.getTask(taskId)!];
    else if (typeof featureId === "string") ({ tasks, passedAt } = this.candidates(featureId, check));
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
   * commit is not placed. A failing commit that is no known tip is a later one than the folds recorded
   * by the time it is first seen, so a pass on the last of them counts. A merged round's
   * tasks are on the base branch already, so a failure of the next round does not come from them.
   */
  private candidates(featureId: string, check: FailedCheck): { tasks: Task[]; passedAt: string | null } {
    let branch = this.branches.get(featureId);
    if (branch === undefined) this.branches.set(featureId, (branch = { moves: tipMoves(this.store, featureId), passed: passedCommits(this.store, featureId) }));
    const { moves, passed } = branch;
    let failing = moves.findIndex((move) => move.commit === check.headCommit);
    const known = failing !== -1;
    if (!known) {
      const seen = firstSeen(this.store, check);
      failing = moves.findLastIndex((move) => Date.parse(move.at) <= seen);
    }
    const ownPass = moves.findLastIndex((move, index) => index <= failing && move.commit === check.lastPass?.commit);
    const passing = ownPass !== -1 ? ownPass : moves.findLastIndex((move, index) => index < (known ? failing : failing + 1) && passed.has(move.commit));
    const round = moves.findLastIndex((move, index) => index <= failing && move.newRound);
    const tasks = new Map<string, Task>();
    for (const { task } of moves.slice(Math.max(passing, round) + 1, failing + 1)) if (task !== null) tasks.set(task.id, task);
    return { tasks: [...tasks.values()], passedAt: passing > round ? moves[passing]!.commit : null };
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

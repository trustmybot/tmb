// What a failed check belongs to (trustmybot/tmb#886): the tasks it may come from, their worker runs and
// the review that had passed its commit. Worked out from the record on each read and never stored. The
// tasks are candidates, not blame: the remote does not say which task of a branch broke a check.
import type { FailedCheck } from "./failed-checks.ts";
import type { Run } from "./runs.ts";
import type { Store } from "./store.ts";
import type { Task } from "./tasks.ts";
import { DONE, MERGED } from "./values.ts";

/** The verdict of a review that passed, and the remote's word for checks that all passed. */
const PASS = "pass";
const CHECKS_PASSED = "success";
const WORKER = "worker";

export type CandidateTask = { task: Task; workerRuns: Run[] };
/** A passing review of the failing commit; `run` is the reviewer's, through the review a rebase carried, or null when the record names none. */
export type PassedReview = { id: string; at: string; run: Run | null };

export type FailedCheckWork = {
  check: FailedCheck;
  pullRequestUrl: string;
  /** The remote account that opened its pull request; null when tmb opened it, or the record names none. */
  author: string | null;
  /** False when its pull request has no feature branch or task: it is not tied to local work. */
  linked: boolean;
  /** The tasks folded after `passedAt`, up to the failing commit, oldest fold first; a task's own pull request gives that task. */
  mayComeFrom: CandidateTask[];
  /** The last commit before the failing one on which the pull request's checks are known to have passed; null when none is. */
  passedAt: string | null;
  /** The reviews that had passed the failing commit before the check failed, oldest first. */
  passedReviews: PassedReview[];
};

export type FailedCheckFilter = { id?: string; pullRequestIds?: readonly string[]; limit: number; offset: number };
export type FailedCheckPage = { checks: FailedCheckWork[]; total: number };

/** One move of a feature branch's tip that tmb made: a task's fold, or a merge of the base branch. */
type TipMove = { commit: string; at: string; eventId: string; task: Task | null; newRound: boolean };

/**
 * The tips of a feature branch in the order tmb made them, from the events. Each fold is one commit put
 * on the tip before it, so this order is the branch's own: a commit holds every task folded up to it.
 */
function tipMoves(store: Store, featureId: string): TipMove[] {
  const moves: TipMove[] = [];
  for (const { id, at, data } of store.history(featureId)) {
    if (typeof data.to === "string") moves.push({ commit: data.to, at, eventId: id, task: null, newRound: data.reopened_from === MERGED });
  }
  for (const task of store.listFeatureTasks(featureId)) {
    for (const { id, at, data } of store.history(task.id)) {
      if (data.state === DONE && typeof data.commit_sha === "string") moves.push({ commit: data.commit_sha, at, eventId: id, task, newRound: false });
    }
  }
  return moves.sort((a, b) => (a.eventId < b.eventId ? -1 : 1));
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

const endOf = (check: FailedCheck): number => Date.parse(check.endedAt ?? check.createdAt);

/** The first moment the record shows the failing commit at all: as a pull request's head, reviewed, or with its check ended. */
function firstSeen(store: Store, check: FailedCheck): number {
  const asHead = store.history(check.pullRequestId).filter((event) => event.data.head_commit === check.headCommit);
  return Math.min(endOf(check), ...[...asHead.map((event) => event.at), ...store.listCommitReviews(check.headCommit).map((review) => review.createdAt)].map((at) => Date.parse(at)));
}

function passedReviewsOf(store: Store, check: FailedCheck): PassedReview[] {
  return store
    .listCommitReviews(check.headCommit)
    .filter((review) => review.verdict === PASS && Date.parse(review.createdAt) <= endOf(check))
    .map((review) => {
      let judged = review;
      while (judged.runId === null && judged.carriedFrom !== null) {
        const from = store.getReview(judged.carriedFrom);
        if (from === null) break;
        judged = from;
      }
      return { id: review.id, at: review.createdAt, run: judged.runId === null ? null : store.getRun(judged.runId) };
    });
}

/** Reads the work behind failed checks; a branch's tips and passes are read once for all of its checks. */
class WorkReader {
  private readonly branches = new Map<string, { moves: TipMove[]; passed: Set<string> }>();

  constructor(private readonly store: Store) {}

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
      author: typeof pullRequest.author === "string" ? pullRequest.author : null,
      linked,
      mayComeFrom: tasks.map((task) => ({ task, workerRuns: store.listTaskRuns(task.id).filter((run) => run.role === WORKER) })),
      passedAt,
      passedReviews: linked ? passedReviewsOf(store, check) : [],
    };
  }

  /**
   * The branch's tasks folded after the last tip known to have passed, up to the failing commit. A commit
   * that is no tip tmb made is placed after the folds recorded by the time it is first seen. A merged round's
   * tasks are on the base branch already, so a failure of the next round does not come from them.
   */
  private candidates(featureId: string, check: FailedCheck): { tasks: Task[]; passedAt: string | null } {
    let branch = this.branches.get(featureId);
    if (branch === undefined) this.branches.set(featureId, (branch = { moves: tipMoves(this.store, featureId), passed: passedCommits(this.store, featureId) }));
    const { moves, passed } = branch;
    let failing = moves.findIndex((move) => move.commit === check.headCommit);
    if (failing === -1) {
      const seen = firstSeen(this.store, check);
      failing = moves.findLastIndex((move) => Date.parse(move.at) <= seen);
    }
    const passing = moves.findLastIndex((move, index) => index < failing && passed.has(move.commit));
    const round = moves.findLastIndex((move, index) => index <= failing && move.newRound);
    const tasks = new Map<string, Task>();
    for (const { task } of moves.slice(Math.max(passing, round) + 1, failing + 1)) if (task !== null) tasks.set(task.id, task);
    return { tasks: [...tasks.values()], passedAt: passing > round ? moves[passing]!.commit : null };
  }
}

/** One page of failed checks with the work each belongs to, the newest failure first, and how many the filter matches in all. */
export function pageFailedCheckWork(store: Store, filter: FailedCheckFilter): FailedCheckPage {
  const { checks, total } = store.failedChecks.pageFailedChecks(filter);
  const reader = new WorkReader(store);
  return { checks: checks.map((check) => reader.workOf(check)), total };
}

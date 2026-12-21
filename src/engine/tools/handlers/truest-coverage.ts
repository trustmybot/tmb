// Truest mode's review coverage of a task: its reviews, the Human's waivers and the carries a
// rebase made, and which of the task's commits a pass or a waiver covers.
import type { Actor, Review, Store, Task } from "../../record/index.ts";
import { IN_PROGRESS, TRUEST } from "./common.ts";
import { type ReviewSummary, summaryOf } from "./review-inputs.ts";

/** A Human waiver of one task's review at a commit; `carriedFrom` names the waiver a rebase carried to it. */
/** A waiver of a truest task's review; `by` is who waived it: the Human, the planner on the Human's ask, or tmb carrying one over a rebase. */
export type TaskWaiver = { id: string; task: string; commit: string; reason: string; by: Actor; at: string; carriedFrom: string | null };
/** A rebase that kept the patch, so the review of `from` holds for `to`. */
export type ReviewCarry = { id: string; task: string; from: string; to: string; at: string };

export type TruestReview = {
  /** The diff to review: from the commit the task was cut from to the task's commit. */
  from: string | null;
  to: string | null;
  reviews: ReviewSummary[];
  waivers: TaskWaiver[];
  carries: ReviewCarry[];
  /** Whether a pass or a waiver covers the task's commit, so its pull request may open. */
  covered: boolean;
  coveredBy: "review" | "waiver" | null;
  prUrl: string | null;
  /** The line a reviewer's start prompt carries for this task. */
  reviewLine: string;
  /** The `task_name` to spawn the reviewer with, on a host that names a start by it; absent on any other. */
  spawnName?: string;
};

/** The line that names a truest task to the reviewer. */
export function taskReviewLine(id: string): string {
  return `review_task=${id}`;
}

/**
 * The waiver a carried one came from, through every rebase it was carried over, so the reason and
 * who waived are the original's; a waiver carried by no rebase is its own.
 */
export function firstOf(store: Store, waiver: TaskWaiver | undefined): TaskWaiver | undefined {
  const all = allTaskWaivers(store);
  let first = waiver;
  while (first?.carriedFrom != null) {
    const from: string = first.carriedFrom;
    const earlier = all.find((each) => each.id === from);
    if (earlier === undefined) break;
    first = earlier;
  }
  return first;
}

export function allTaskWaivers(store: Store): TaskWaiver[] {
  return store
    .listWaivers()
    .filter((waiver) => waiver.taskId !== null)
    .map((waiver) => ({ id: waiver.id, task: waiver.taskId!, commit: waiver.commitSha, reason: waiver.reason, by: waiver.createdBy, at: waiver.createdAt, carriedFrom: waiver.carriedFrom }));
}

/** The carries over rebases: each review or waiver a rebase carried, from the commit it was on to the rebased one. */
function carriesOf(taskId: string, reviews: readonly Review[], waivers: readonly TaskWaiver[]): ReviewCarry[] {
  const reviewCommits = new Map(reviews.map((review) => [review.id, review.commitSha]));
  const waiverCommits = new Map(waivers.map((waiver) => [waiver.id, waiver.commit]));
  const carries = new Map<string, ReviewCarry>();
  for (const review of reviews) {
    const from = review.carriedFrom === null ? undefined : reviewCommits.get(review.carriedFrom);
    if (from && review.commitSha !== null) carries.set(`${from} ${review.commitSha}`, { id: review.id, task: taskId, from, to: review.commitSha, at: review.createdAt });
  }
  for (const waiver of waivers) {
    const from = waiver.carriedFrom === null ? undefined : waiverCommits.get(waiver.carriedFrom);
    const key = `${from} ${waiver.commit}`;
    if (from && !carries.has(key)) carries.set(key, { id: waiver.id, task: taskId, from, to: waiver.commit, at: waiver.at });
  }
  return [...carries.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

type TaskCoverage = { reviews: Review[]; waivers: TaskWaiver[]; carries: ReviewCarry[] };

/** Every task waiver in the record, read once for many tasks. */
type AuditCoverage = { waivers: TaskWaiver[] };

function auditCoverage(store: Store): AuditCoverage {
  return { waivers: allTaskWaivers(store) };
}

function coverageRecords(store: Store, taskId: string, audits: AuditCoverage = auditCoverage(store)): TaskCoverage {
  const reviews = store.listTaskReviews(taskId);
  const waivers = audits.waivers.filter((waiver) => waiver.task === taskId);
  return { reviews, waivers, carries: carriesOf(taskId, reviews, waivers) };
}

/**
 * What lets one task's `commit` through: a Human waiver on it, the newest review on it being a
 * pass, or a waiver or a review a rebase carried to it. A waiver is the Human's call, so a later
 * fail does not undo it; a fail on a commit undoes a pass or a waiver carried to it.
 */
/** The id of the review or the waiver that covers the task's commit, the newest when several do; null when none does. */
export function coveringRecordOf(store: Store, task: Task): string | null {
  const commit = task.commitSha;
  const coveredBy = truestReviewOf(store, task).coveredBy;
  if (commit === null || coveredBy === null) return null;
  const records = coverageRecords(store, task.id);
  if (coveredBy === "waiver") return records.waivers.filter((waiver) => waiver.commit === commit).at(-1)?.id ?? null;
  return records.reviews.filter((review) => review.commitSha === commit && review.verdict === "pass").at(-1)?.id ?? null;
}

function coverageAt(records: TaskCoverage, commit: string): "review" | "waiver" | null {
  const onCommit = (carried: boolean) => ({
    waived: records.waivers.some((waiver) => waiver.commit === commit && (waiver.carriedFrom !== null) === carried),
    newest: records.reviews.filter((review) => review.commitSha === commit && (review.carriedFrom !== null) === carried).at(-1),
  });
  const own = onCommit(false);
  if (own.waived) return "waiver";
  if (own.newest !== undefined) return own.newest.verdict === "pass" ? "review" : null;
  const carried = onCommit(true);
  if (carried.waived) return "waiver";
  if (carried.newest !== undefined) return carried.newest.verdict === "pass" ? "review" : null;
  return null;
}

export function truestReviewOf(store: Store, task: Task): TruestReview {
  const records = coverageRecords(store, task.id);
  const coveredBy = task.commitSha === null || task.state === IN_PROGRESS ? null : coverageAt(records, task.commitSha);
  return {
    from: task.baseCommit,
    to: task.state === IN_PROGRESS ? null : task.commitSha,
    reviews: records.reviews.map(summaryOf),
    waivers: records.waivers,
    carries: records.carries,
    covered: coveredBy !== null,
    coveredBy,
    prUrl: task.prUrl,
    reviewLine: taskReviewLine(task.id),
  };
}

/** Every commit of a truest task that a pass, a waiver or a carried pass covers: the push gate lets these onto the base branch. */
export function truestCoveredCommits(store: Store): string[] {
  const commits = new Set<string>();
  const audits = auditCoverage(store);
  for (const task of store.listTasks()) {
    if (task.reviewMode !== TRUEST) continue;
    const records = coverageRecords(store, task.id, audits);
    const candidates = new Set([
      ...records.reviews.map((review) => review.commitSha).filter((sha): sha is string => sha !== null),
      ...records.waivers.map((waiver) => waiver.commit),
      ...records.carries.map((carry) => carry.to),
    ]);
    for (const commit of candidates) if (coverageAt(records, commit) !== null) commits.add(commit);
  }
  return [...commits];
}

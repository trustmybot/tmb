// How long a feature branch's newest review took since its code was finished, and which part took it. It is worked out
// from the record on each read and never stored; it is told, and refuses nothing.
import { keptOutcomesAt } from "../../gates/index.ts";
import type { Feature, RecordedSuiteRun, Store } from "../../record/index.ts";
import { ABANDONED, DONE } from "./common.ts";
import { takesReview } from "./review-brief.ts";
import type { ReviewTook } from "./review-inputs.ts";

/** The most minutes a review should take; a longer one says what took them. */
export const REVIEW_TARGET_MINUTES = 60;

/** A stretch of time, in milliseconds since the epoch. */
export type Span = { from: number; to: number };

/** The time within `within` that at least one of `spans` covers, overlaps counted once. */
function covered(spans: readonly Span[], within: Span): number {
  let total = 0;
  let reached = within.from;
  for (const { from, to } of [...spans].sort((a, b) => a.from - b.from)) {
    const end = Math.min(to, within.to);
    total += Math.max(0, end - Math.max(from, reached));
    reached = Math.max(reached, end);
  }
  return total;
}

const minutes = (ms: number): number => Math.round(ms / 60_000);

/** Shares out the time of `review` in whole minutes: to the test runs, to the reviewer outside of them, and the rest. The parts add up to the total. */
export function shareOut(review: Span, tests: readonly Span[], reviewer: readonly Span[]): { total: number; tests: number; reviewer: number; other: number } {
  const total = minutes(review.to - review.from);
  const inTests = minutes(covered(tests, review));
  // Rounded together, so that the parts add up.
  const inEither = minutes(covered([...tests, ...reviewer], review));
  return { total, tests: inTests, reviewer: inEither - inTests, other: total - inEither };
}

const runsText = (count: number): string => `${count} run${count === 1 ? "" : "s"}`;

/** The sentence that names the largest part of a review over the target; null for one within it. */
export function overTarget(shares: ReturnType<typeof shareOut>, runs: number): string | null {
  if (shares.total <= REVIEW_TARGET_MINUTES) return null;
  const parts = [
    { spent: shares.tests, on: `tests, in ${runsText(runs)}` },
    { spent: shares.reviewer, on: "the reviewer" },
    { spent: shares.other, on: "waiting" },
  ];
  const largest = parts.reduce((most, part) => (part.spent > most.spent ? part : most));
  return `over an hour: ${largest.spent} of ${shares.total} minutes went to ${largest.on}`;
}

/**
 * The span of the branch's newest review and the commit it judges, or null before its code was first finished. A review is open
 * when the tip is not the commit of the last verdict or waiver, no task is left, and the tip holds a commit the base lacks: a
 * merged branch started again has nothing to review yet.
 */
function newestReviewOf(store: Store, feature: Feature, tip: string, holdsOwnCommit: () => boolean, now: number): { span: Span; commit: string; isOpen: boolean } | null {
  const tasks = store.listFeatureTasks(feature.id);
  const verdicts = store.listFeatureReviews(feature.id);
  const closes = tasks.flatMap((task) => store.history(task.id)).filter((event) => event.data.state === DONE).map((event) => Date.parse(event.at));
  const judged = [...verdicts, ...store.listWaivers().filter((waiver) => waiver.featureId === feature.id)].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const isJudged = judged.at(-1)?.commitSha === tip;
  const isOpen = takesReview(feature) && !isJudged && tasks.every((task) => task.state === DONE || task.state === ABANDONED) && holdsOwnCommit();
  const verdict = isOpen ? undefined : verdicts.at(-1);
  if (!isOpen && verdict === undefined) return null;
  const to = verdict === undefined ? now : Date.parse(verdict.createdAt);
  const previous = verdicts.at(isOpen ? -1 : -2);
  const starts = [...closes, ...(previous === undefined ? [] : [Date.parse(previous.createdAt)])].filter((at) => at <= to);
  if (starts.length === 0) return null;
  return { span: { from: Math.max(...starts), to }, commit: verdict?.commitSha ?? tip, isOpen };
}

/** When the record last saw the reviewer's run `id` at work: its last event or gate decision, or a review it handed in. */
function lastSignOf(store: Store, id: string): string {
  return [store.runs.lastEventAt(id), ...store.listRunReviews(id).map((review) => review.createdAt)].sort().at(-1)!;
}

/**
 * How long the newest review of `feature`, whose tip is `tip`, took, or null when it has none. `limitMs` is the longest one test run
 * may take: a run with no recorded end counts as going while the review is open, until that limit or until its suite started
 * again at the same commit. After that its process died at a time nobody knows, so it counts as a run and its time as waiting.
 * A reviewer's run with no recorded end counts up to its last sign of life in the record, but the newest one begun in an open review
 * is taken as still at work and counts up to now. `holdsOwnCommit` says whether the tip holds a commit the base lacks.
 */
export function reviewTookOf(store: Store, feature: Feature, tip: string, limitMs: number, holdsOwnCommit: () => boolean, now: number = Date.now()): ReviewTook | null {
  const review = newestReviewOf(store, feature, tip, holdsOwnCommit, now);
  if (review === null) return null;
  const { span, commit, isOpen } = review;
  const recorded = store.listSuiteRuns(feature.id);
  // Outcomes are kept, and no recorded run can have given them: tmb is from before runs were recorded, or a run's start was not saved.
  if (!recorded.some((run) => run.commit === commit && run.problem === null) && keptOutcomesAt(store.folder, commit).length > 0) {
    const total = minutes(span.to - span.from);
    return { total, note: `${total > REVIEW_TARGET_MINUTES ? "over an hour: " : ""}not all its test runs were recorded, so what took the time is not known` };
  }
  const startedAgain = (run: RecordedSuiteRun, index: number) => recorded.slice(index + 1).some((later) => later.strategy === run.strategy && later.commit === run.commit);
  const runs = recorded
    .map((run, index) => {
      const from = Date.parse(run.startedAt);
      const isGoing = run.endedAt === null && isOpen && now - from <= limitMs && !startedAgain(run, index);
      return { from, to: run.endedAt !== null ? Date.parse(run.endedAt) : isGoing ? now : null };
    })
    .filter(({ from, to }) => from <= span.to && (to ?? from) >= span.from);
  const known = runs.flatMap(({ from, to }) => (to === null ? [] : [{ from, to }]));
  const reviewerRuns = store.listFeatureRuns(feature.id).filter((run) => run.role === "reviewer");
  // A run begun before this review opened was at work on an earlier one.
  const going = isOpen ? reviewerRuns.filter((run) => run.endedAt === null && Date.parse(run.startedAt) >= span.from).at(-1) : undefined;
  const reviewer = reviewerRuns.map((run) => ({
    from: Date.parse(run.startedAt),
    to: run === going ? now : Date.parse(run.endedAt ?? lastSignOf(store, run.id)),
    hasEnd: run.endedAt !== null,
  }));
  const shares = shareOut(span, known, reviewer);
  const endless = runs.length - known.length;
  const silent = reviewer.filter(({ from, to, hasEnd }) => !hasEnd && from <= span.to && to >= span.from && to < span.to).length;
  const notes = [
    overTarget(shares, runs.length),
    endless === 0 ? null : `${runsText(endless)} of the tests ${endless === 1 ? "has" : "have"} no recorded end, so the time is not in tests`,
    going === undefined ? null : "the reviewer's newest run has no recorded end, so it counts as still going, up to now",
    silent === 0 ? null : `${runsText(silent)} of the reviewer ${silent === 1 ? "has no recorded end, so its time counts up to its" : "have no recorded end, so their time counts up to their"} last sign of life in the record`,
  ].filter((note) => note !== null);
  return { total: shares.total, tests: shares.tests, runs: runs.length, reviewer: shares.reviewer, other: shares.other, ...(notes.length === 0 ? {} : { note: notes.join("; ") }) };
}

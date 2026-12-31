// What GET /api/insights/signals answers: whether each key figure of delivery is better, steady or worse than usual.
import type { UsageAmount } from "./amounts.ts";
import type { BasisWords, BetterDirection, DayRange, IntervalValue, MeasureUnit } from "./figures.ts";

export type SignalKey = "firstCheckPassed" | "firstReviewPassed" | "remoteFailedAfterReview" | "tasksReopened" | "timeToMerge" | "amountPerPullRequest";

/** `better` and `worse` only for a clear change; `may_be_better` and `may_be_worse` for a likely one that is not proven; `too_little` when either value rests on too few items to tell. */
export type SignalState = "better" | "may_be_better" | "steady" | "may_be_worse" | "worse" | "too_little";

/** Which list the items of a signal are on. */
export type SignalList = "tasks" | "pull_requests";

/** A signal in words, how it counts and which way is good; `list` names what its items are. */
export type SignalMeasure = { key: SignalKey; name: string; unit: MeasureUnit; better: Exclude<BetterDirection, "none">; basis: BasisWords; list: SignalList };

/** The value over some items in a row, `from` and `to` being the days of the first and the last; null where there was none. */
export type SignalPoint = DayRange & { value: number | null; basis: number; tally?: UsageAmount };

/**
 * One key figure: `latest` against `usual`, the items right before it, or, with days picked, those days against as many right before them.
 * `since` is the day the state was first true, null for a steady one or too little data and with days picked; `ids` are the tasks or
 * pull requests behind `latest`; `needed` is how many items each value takes to be told apart; `course` is the value over time, oldest first.
 */
export type Signal = SignalMeasure & { latest: IntervalValue; usual: IntervalValue; state: SignalState; since: string | null; ids: string[]; needed: number; course: SignalPoint[] };

/** GET /api/insights/signals: every key figure, the days picked as `after` and as many right before them as `before`, null when none are, and how many items wait on the user now. */
export type InsightSignals = { signals: Signal[]; split: { before: DayRange; after: DayRange } | null; waiting: number };

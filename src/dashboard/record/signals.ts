// Whether a key figure of delivery is better, steady or worse than usual for this project. It compares the
// latest items with the ones before them by their 95% intervals, or the items of the days picked with those right before them, and names no cause.
import type { DayRange, Granularity, IntervalValue, Signal, SignalKey, SignalMeasure, SignalPoint, SignalState } from "../answers/index.ts";
import { parseTimeRange } from "../../local-times.ts";
import { addDays, type AmountUse, dayCount, daysBetween, defaultGranularity, medianValue, MIN_SAMPLE, overlap, PeriodError, rateValue, timeBuckets, usageAmountOf } from "./insights.ts";

/** How many items the latest value and the usual one, right before it, each rest on: counts and not days, as work comes in bursts. */
export const SIGNAL_WINDOWS = {
  firstCheckPassed: { latest: 50, usual: 150 },
  firstReviewPassed: { latest: 20, usual: 40 },
  remoteFailedAfterReview: { latest: 30, usual: 60 },
  tasksReopened: { latest: 50, usual: 150 },
  timeToMerge: { latest: 20, usual: 40 },
  amountPerPullRequest: { latest: 20, usual: 40 },
} as const satisfies Record<SignalKey, { latest: number; usual: number }>;

/** A step is this part of the latest window. */
const STEPS_PER_WINDOW = 5;
/** At how many steps in a row, the newest being now, a change must show before it is told. */
export const LASTING_STEPS = 3;

const few = "too few to compare";

export const SIGNALS: readonly SignalMeasure[] = [
  { key: "firstCheckPassed", name: "First check passed", unit: "rate", better: "higher", basis: { one: "checked task", many: "checked tasks", few }, list: "tasks" },
  { key: "firstReviewPassed", name: "First review passed", unit: "rate", better: "higher", basis: { one: "reviewed pull request", many: "reviewed pull requests", few }, list: "pull_requests" },
  { key: "remoteFailedAfterReview", name: "Remote checks failed after a passed review", unit: "rate", better: "lower", basis: { one: "passed review", many: "passed reviews", few }, list: "pull_requests" },
  { key: "tasksReopened", name: "Tasks reopened", unit: "rate", better: "lower", basis: { one: "closed task", many: "closed tasks", few }, list: "tasks" },
  { key: "timeToMerge", name: "Time to merge", unit: "duration", better: "lower", basis: { one: "merged pull request", many: "merged pull requests", few }, list: "pull_requests" },
  { key: "amountPerPullRequest", name: "Amount per merged pull request", unit: "amount", better: "lower", basis: { one: "merged pull request", many: "merged pull requests", few }, list: "pull_requests" },
];

/** One item a signal counts, by the task or pull request behind it, on its local day: a rate's value is 1 when it counts and else 0. `uses` are the priced runs of an amount. */
export type SignalItem = { id: string; day: string; value: number; uses?: AmountUse[] };
/** A signal's items, oldest first; `recorded` is false when the record holds no event of the kind the signal counts, so that a zero was never measured. */
export type SignalItems = { items: readonly SignalItem[]; recorded?: boolean };

/** What tells a signal's value from any of its items. */
type ValueOf = (items: readonly SignalItem[]) => IntervalValue;

/** The first day a YYYY-MM-DD can name. */
const EARLIEST_DAY = "0000-01-01";
const nameable = (day: string) => (day < EARLIEST_DAY ? EARLIEST_DAY : day);

/** The days the `split` parameter names, a day or a range, and as many right before, as far back as a day can be named; null when it names none. */
export function parseSplit(split: string | null, today: string): { before: DayRange; after: DayRange } | null {
  if (!split) return null;
  const named = parseTimeRange(split);
  if (named === null || named.from.length !== today.length) throw new PeriodError(`split must be a day or a range of days, as YYYY-MM-DD or YYYY-MM-DD..YYYY-MM-DD, got ${JSON.stringify(split)}`);
  if (named.to > today) throw new PeriodError(`split ${split} is after today, ${today}`);
  return { before: { from: nameable(addDays(named.from, -dayCount(named.from, named.to))), to: nameable(addDays(named.from, -1)) }, after: named };
}

const valueOfMeasure = ({ unit }: SignalMeasure, recorded: boolean): ValueOf => (items) => {
  if (unit === "rate") return rateValue(items.filter(({ value }) => value === 1).length, items.length, recorded);
  const median = medianValue(items.map(({ id, value }) => ({ issueKey: id, value })));
  return unit === "amount" ? { ...median, tally: usageAmountOf(items.flatMap(({ uses }) => uses ?? [])) } : median;
};

type Interval = NonNullable<IntervalValue["interval"]>;
const isOutside = (value: number, { low, high }: Interval) => value < low || value > high;

/** What two values say: a clear change when their intervals stand apart, a likely one when these overlap and yet hold neither the other's value, and else steady. */
function compared({ better }: SignalMeasure, latest: IntervalValue, usual: IntervalValue): SignalState {
  if (latest.value === null || usual.value === null || latest.interval === null || usual.interval === null) return "steady";
  if (!overlap(latest.interval, usual.interval)) return latest.interval.low > usual.interval.high === (better === "higher") ? "better" : "worse";
  if (!isOutside(latest.value, usual.interval) || !isOutside(usual.value, latest.interval)) return "steady";
  return latest.value > usual.value === (better === "higher") ? "may_be_better" : "may_be_worse";
}

/** The likely change a state is at least, null for one that tells no change. */
const LIKELY: Record<SignalState, "may_be_better" | "may_be_worse" | null> = {
  better: "may_be_better",
  may_be_better: "may_be_better",
  steady: null,
  may_be_worse: "may_be_worse",
  worse: "may_be_worse",
  too_little: null,
};

function pointOf(valueOf: ValueOf, items: readonly SignalItem[], days: DayRange): SignalPoint {
  const { value, basis, tally } = valueOf(items);
  return { ...days, value, basis, ...(tally === undefined ? {} : { tally }) };
}

const daysOf = (items: readonly SignalItem[]): DayRange => ({ from: items[0]!.day, to: items.at(-1)!.day });
const idsOf = (items: readonly SignalItem[]) => [...new Set(items.map(({ id }) => id))];

/** The signal's latest value against the project's usual value. */
export function signalOf(measure: SignalMeasure, { items, recorded = true }: SignalItems): Signal {
  const valueOf = valueOfMeasure(measure, recorded);
  const windows = SIGNAL_WINDOWS[measure.key];
  const step = windows.latest / STEPS_PER_WINDOW;
  const windowsAt = (end: number) => {
    const start = Math.max(0, end - windows.latest);
    return { latest: items.slice(start, end), usual: items.slice(Math.max(0, start - windows.usual), start) };
  };
  /** The state as it was when only the first `end` items were there. */
  const stateAt = (end: number): SignalState => {
    const { latest, usual } = windowsAt(end);
    return !recorded || usual.length < windows.latest ? "too_little" : compared(measure, valueOf(latest), valueOf(usual));
  };
  const count = items.length;
  const now = stateAt(count);
  const likely = LIKELY[now];
  /** At how many steps in a row, back from now, the state was one that `holds`. */
  const stepsHeld = (holds: (state: SignalState) => boolean) => {
    let held = 1;
    while (holds(stateAt(count - held * step))) held += 1;
    return held;
  };
  /** The change that lasted: a clear one that did not is still a likely one when that lasted. */
  const lasting = (): { state: SignalState; held: number } | null => {
    if (likely === null) return null;
    const held = stepsHeld((state) => state === now);
    if (held >= LASTING_STEPS && now !== likely) return { state: now, held };
    const heldLikely = stepsHeld((state) => LIKELY[state] === likely);
    return heldLikely >= LASTING_STEPS ? { state: likely, held: heldLikely } : null;
  };
  const change = lasting();
  const { latest, usual } = windowsAt(count);
  const course: SignalPoint[] = [];
  for (let end = count; end >= windows.latest && count - end < windows.latest + windows.usual; end -= step) {
    const { latest: shown } = windowsAt(end);
    course.unshift(pointOf(valueOf, shown, daysOf(shown)));
  }
  return {
    ...measure,
    latest: valueOf(latest),
    usual: valueOf(usual),
    state: now === "too_little" ? now : (change?.state ?? "steady"),
    since: change === null ? null : items[count - (change.held - 1) * step - 1]!.day,
    ids: idsOf(latest),
    needed: windows.latest,
    course,
  };
}

/** The signal over the days picked against those before them: every item of both spans counts, and as the reader chose the days nothing has to last. Its course starts no earlier than its first item, and draws days at the least, as an item has no hour. */
export function splitSignalOf(measure: SignalMeasure, { items, recorded = true }: SignalItems, { before, after }: { before: DayRange; after: DayRange }): Signal {
  const valueOf = valueOfMeasure(measure, recorded);
  const within = ({ from, to }: DayRange) => items.filter(({ day }) => day >= from && day <= to);
  const [usualItems, latestItems] = [within(before), within(after)];
  const [usual, latest] = [valueOf(usualItems), valueOf(latestItems)];
  const byLength = defaultGranularity(dayCount(before.from, after.to));
  const granularity: Granularity = byLength === "hour" ? "day" : byLength;
  const firstDay = items[0]?.day ?? after.to;
  const buckets = [before, after].flatMap(({ from, to }) => timeBuckets(daysBetween(from < firstDay ? firstDay : from, to), granularity));
  return {
    ...measure,
    latest,
    usual,
    state: !recorded || usual.basis < MIN_SAMPLE || latest.basis < MIN_SAMPLE ? "too_little" : compared(measure, latest, usual),
    since: null,
    ids: idsOf(latestItems),
    needed: MIN_SAMPLE,
    course: buckets.map(({ from, to }) => pointOf(valueOf, within({ from, to }), { from, to })),
  };
}

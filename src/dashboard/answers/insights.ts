// What each Insights read answers.
import type { UsageAmount, WithTally } from "./amounts.ts";
import type { BasisWords, BetterDirection, DayRange, Granularity, Interval, IntervalValue, Listed, MeasureChange, MeasureSummary, MeasureUnit, ModelTokens, Sampled, TimeBucket, TimedRead, TokenCounts, WithConversations } from "./figures.ts";
import type { Intent, ShownEnding, StopCause } from "./work.ts";

/** One value a filter offers, null for "names none", and how many of the period's runs and conversations hold it under the other filters. */
export type InsightFilterOption = { value: string | null; runs: number; conversations: number };

/**
 * GET /api/insights/filters: per filter, the values the period's runs and conversations hold, most held first.
 * Family, model, model ID and effort hold only what the choices before them leave, so a chosen value missing from its own list is one they exclude.
 */
export type InsightFilterOptions = {
  role: InsightFilterOption[];
  vendor: InsightFilterOption[];
  family: InsightFilterOption[];
  model: InsightFilterOption[];
  model_id: InsightFilterOption[];
  effort: InsightFilterOption[];
  /** By kind: "Subscription", "API", "Local" or "Not recorded". */
  billing: InsightFilterOption[];
  /** By issue id, every intent of the repo's issues, those with no run included. */
  intent: InsightFilterOption[];
  /** Every intent of the record, for the filter to name. */
  intents: Intent[];
};

/** One bucket's tokens per model, over the runs that used it, and per role and model, over the conversations that did, each with its amount; and how many of its runs and conversations were measured and not. */
export type TokenBucket = TimeBucket & TokenCounts & { amount: UsageAmount; models: Array<ModelTokens & { runs: number; amount: UsageAmount }>; mainModels: Array<ModelTokens & { role: string; conversations: number; amount: UsageAmount }> };

/** GET /api/insights/tokens: each day or week of the period, oldest first, with its tokens per model over the measured runs, each in the bucket it started in, and per role and model over the measured conversations, in the buckets their usage was observed in, or first used in where no reading observed it. `undatedSessions` have a total on one bucket though they went on past it: the record does not say when in between it was used. */
export type InsightTokens = TimedRead & WithConversations & TokenCounts & { amount: UsageAmount; undatedSessions: number; buckets: TokenBucket[] };

/** The period's tasks by how their first check run ended: passed, failed on the work, or failed on the worktree's setup. */
export type FirstChecks = { tasks: number; passed: number; failedWork: number; failedSetup: number; notMeasured: number; interval: Interval | null };

/** The check commands that ran, most failures first, `failRate` of each one's runs failed; `notRun` were skipped or could not start. */
export type FailingChecks = { commands: Listed<{ command: string; runs: number; failed: number; failRate: number }>; runs: number; failed: number; notRun: number };

export type ExpensiveTask = { id: string; title: string; outputTokens: number; runs: number; notMeasured: number; amount: UsageAmount };

/** The tasks whose measured runs wrote the most output tokens, and those whose priced runs cost the most, beside how many tasks have none priced; a task with no measured run is in none, and its runs are among `notMeasured`. */
export type ExpensiveTasks = { amount: UsageAmount; tasks: Listed<ExpensiveTask>; byAmount: Listed<ExpensiveTask>; measuredTasks: number; notPriced: number; notMeasured: number; withoutTask: number };

/** One stopped run; its duration is null when it has no end, its cause when none was recorded. */
export type StoppedRun = { runId: string; taskId: string | null; taskTitle: string | null; role: string; model: string | null; requestedModel: string | null; ranAnotherModel: boolean; startedAt: string; durationMs: number | null; stopCause: string | null };

/** The period's stopped runs, newest first, `stopped` of the `ended` ones. */
export type StoppedRuns = { runs: Listed<StoppedRun>; stopped: number; ended: number; notMeasured: number };

/** How many of `total` tasks, pull requests, reviews or failed checks, and the Wilson interval of that share, null of none. */
export type ReworkRate = { count: number; total: number; interval: Interval | null };

/** `count` is null when the record holds nothing of the kind it counts, so none was measured. */
export type RecordedRate = Omit<ReworkRate, "count"> & { count: number | null };

/** Why a task that had ended, or was in review, went back to work. */
export type ReworkCause = "reopened" | "failed_check" | "review_comment" | "human_feedback" | "pull_request_fix" | "review_failed" | "rebase_conflict" | "rebase_checks_failed";

/**
 * How work held up after it first ended, over its whole life: tasks by the period of their first
 * check run, and pull requests by that of their first review, one being reopened when a task of it
 * went back to work. `notInPullRequest` reviews of the period judged work in no pull request yet.
 * `causes` are why tasks went back to work in the period, most first, in `tasksReopened` tasks.
 */
export type Rework = { tasks: { reopened: RecordedRate }; pullRequests: { passedFirst: ReworkRate; reopened: RecordedRate }; notInPullRequest: number; causes: Array<{ cause: ReworkCause; count: number }>; tasksReopened: number };

/**
 * `failed` are, of the reviews of a pull request that passed in the period, those with a failed remote check, at any time,
 * on the commit they reviewed. The reviews are of `pullRequests` pull requests, and the failed ones of
 * `pullRequestsFailed`. `failedAfter` and `pullRequestsFailedAfter` count only a check that failed after the
 * review, while the latest verdict on the commit was a pass. A review a rebase carried is its first review again, so it is in none of these,
 * nor are the `notInPullRequest` passed reviews of work in no pull request yet.
 */
export type PullRequestReviewsPassed = { failed: RecordedRate; pullRequests: number; pullRequestsFailed: number; failedAfter: RecordedRate; pullRequestsFailedAfter: number; notInPullRequest: number };

/** A pull request our own review had passed when a remote check failed on it: `name` is its title, its url until that is read, and `reviewedAt` its newest such pass. */
export type EscapedPullRequest = { id: string; url: string; name: string; verdict: "pass"; reviewedAt: string; checks: Array<{ id: string; name: string; url: string | null }> };

/**
 * `failedAfter` are, of the tasks a review that passed in the period covers (its own task, or those of the branch it reviewed), those that then had a failed
 * remote check that may come from them, or went back to work to fix one, at any time since, their latest verdict before
 * it being a pass. Of the tasks it is out of, `reviewedAlone` passed a review of their own in the period and
 * `reviewedTogether` only one of the whole change they are part of. `withoutReview` are the tasks finished in the period that no
 * passing review ever covered, in none of these.
 */
export type TasksPastReview = { failedAfter: RecordedRate; reviewedAlone: number; reviewedTogether: number; withoutReview: number };

/**
 * The remote checks that failed in the period, `passedReview` of them after our own review had passed
 * the commit, by how they ended, null while that is not known. The record holds failures alone, never
 * how many checks ran. A rate of `pullRequestReviews` or `tasks` is not measured when no check failed in the period and no pull
 * request of the work it counts has a check result. `pullRequestReviews` and `tasks` count the reviews and the tasks beside the checks. `escapes` are the pull requests of
 * the checks our review had passed first, the newest failure first.
 */
export type RemoteFailures = { pullRequestReviews: PullRequestReviewsPassed; passedReview: ReworkRate; escapes: EscapedPullRequest[]; endings: Array<{ ending: ShownEnding; failed: number; passedReview: number }>; tasks: TasksPastReview };

/** The tasks with more than one worker run in the period, most runs first; `rerun` of the `withRuns` tasks with any. */
export type RerunTasks = { tasks: Listed<{ id: string; title: string; runs: number }>; rerun: number; withRuns: number };

/**
 * The blocking findings of the period's failed reviews of a pull request, `failed` of `reviews`, by the area labels of the issues
 * of its tasks, most first, null for one with none: a finding is stored with no category of its
 * own. A review of a pull request in several areas counts under each. `withoutBlocking` failed reviews name no blocking finding,
 * and the `notInPullRequest` reviews of work in no pull request yet are in no other count.
 */
export type ReviewFailures = { notInPullRequest: number; reviews: number; failed: number; findings: number; areas: Array<{ area: string | null; findings: number; reviews: number }>; severalAreas: number; withoutBlocking: number };

/** GET /api/insights/quality: how often work passes first time, and where it fails. */
export type InsightQuality = Sampled & {
  firstChecks: FirstChecks;
  failingChecks: FailingChecks;
  expensiveTasks: ExpensiveTasks;
  stoppedRuns: StoppedRuns;
  rework: Rework;
  remoteFailures: RemoteFailures;
  rerunTasks: RerunTasks;
  reviewFailures: ReviewFailures;
};

/**
 * One pull request: from the start of its first task to its opening, and from there to its merge.
 * Null for a time the record does not hold; `merged` is true for a merge the record holds, timed or not.
 */
export type PullRequestLeadTime = { id: string; name: string; url: string; leadMs: number | null; mergeMs: number | null; merged: boolean };

/** A median time, the interval around it, resampled by pull request, and how many of them it rests on. */
export type MedianTime = { medianMs: number | null; measured: number; interval: Interval | null };

/** The period's pull requests, longest lead time first; `notMeasured` have no lead time, `mergeNotRecorded` were merged at a time the record does not hold, and `notInPullRequest` tasks started in the period are in none yet. */
export type LeadTimes = { notInPullRequest: number; pullRequests: Listed<PullRequestLeadTime>; count: number; lead: MedianTime; merge: MedianTime; notMeasured: number; mergeNotRecorded: number };

/** What waits on the user and since when; `atLeast` when the record learned of the wait after it began. */
export type WaitingItem = { kind: "work" | "task" | "issue" | "pull_request"; id: string; name: string; since: string; waitedMs: number; atLeast: boolean };

export type WaitingGroup<T = WaitingItem> = Listed<T> & { count: number };

/** An open pull request; `reviewed` when its head commit passed review, which its wait then counts from. */
export type WaitingPullRequest = WaitingItem & { url: string; reviewed: boolean };

/** Work that passed review and is in no pull request yet, by the issues its tasks serve. */
export type WaitingWork = WaitingItem & { issues: Array<{ id: string; title: string }> };

/** What waits on the user now, oldest first, every open pull request listed; `notMeasured` pieces of work and issues have a commit or a mark time the record or git does not hold. */
export type WaitingOnHuman = { pullRequests: WaitingGroup<WaitingPullRequest>; tasks: WaitingGroup; work: WaitingGroup<WaitingWork>; issues: WaitingGroup; notMeasured: number };

/** Issues opened and closed over the period; `notMeasured` closed issues have no recorded closing, and are in no count. */
export type Backlog = { buckets: BacklogBucket[]; milestones: MilestoneBacklog[]; issues: number; notMeasured: number };

/** The issues a milestone holds today: how many were opened and closed in each bucket and open at its end, null in one before the record held issues; `id` and `title` are null for the issues of no milestone. `slot` is the milestone's place among all, in the order the record first held them. */
export type MilestoneBacklog = { id: string | null; title: string | null; repo: string | null; slot: number; opened: Array<number | null>; closed: Array<number | null>; open: Array<number | null>; issues: number; notMeasured: number };

/** The issues in the record now: the open ones by status, null for none, each at its slot in the order work moves, or, from a record that holds no statuses, every issue as open or closed. */
export type StatusToday = { held: true; statuses: Array<{ status: string | null; slot: number; count: number }> } | { held: false; open: number; closed: number };

export type MilestoneChoice = { id: string; title: string; repo: string | null; state: string; open: number; closed: number };

/** The chosen milestone's scope and closed issues over the period, of the issues it holds today, and every milestone there is to choose. */
export type BurnUp = { milestones: MilestoneChoice[]; chosen: string | null; buckets: BurnUpBucket[]; notMeasured: number };

/** GET /api/insights/flow: how work moves from its first task to a closed issue, and what waits on the user now. */
export type InsightFlow = TimedRead & { leadTime: LeadTimes; waiting: WaitingOnHuman; backlog: Backlog; statusToday: StatusToday; burnUp: BurnUp; };

/** GET /api/insights/throughput: tasks closed in each day or week of the period, oldest first. */
export type InsightThroughput = TimedRead & { buckets: Array<TimeBucket & { closed: number }>; notMeasured: number };

/** GET /api/insights/outcomes: how many of the period's runs each cause stopped; `notMeasured` stopped runs name none. */
export type InsightOutcomes = Sampled & { causes: Array<{ cause: StopCause; slot: number; runs: number }>; notMeasured: number };

/** GET /api/insights/cost: what the period's work cost over its priced runs. `rework` counts the period's runs; `tasks` every kept own run, whenever it ran, of the tasks with one in the period, drawn only when each has a price for all its tokens; and so are `pullRequests`, by the tasks each carried. */
export type InsightCost = Sampled & { tasks: TaskCosts; pullRequests: PullRequestCosts; rework: ReworkCosts };

/** GET /api/insights/explore: the pivot over the agent runs of each period, conversations left out, and each period's days. */
export type InsightExplore = PivotResult & { periods: Array<{ from: string; to: string }> };

/** GET /api/insights/checks: per check command, slowest median first, over its runs with both times; its p90 is null on too few runs for one. */
export type InsightChecks = Sampled & { commands: Array<{ command: string; runs: number; p50Ms: number; p90Ms: number | null }>; notMeasured: number };

/** One hour's, day's or week's output tokens in a compared period, null when none of its runs and conversations was measured, and the runs and conversations behind them. */
export type HeldComparedBucket = TimeBucket & TokenCounts & { outputTokens: number | null; amount: UsageAmount };
/** The same, or all null for one that ended before the record's first day, which was never measured. */
export type ComparedBucket = HeldComparedBucket | (TimeBucket & { [Key in Exclude<keyof HeldComparedBucket, keyof TimeBucket>]: null });

/** One period of a comparison: its days, whether any run, conversation, review, check run or closed task fell on them, its output tokens over time, oldest first, its runs and conversations measured and not, its reviews of work in no pull request yet, which the first-pass rate leaves out, and whether it starts so long before the record that it is drawn from the record's first day only. */
export type ComparedPeriod = TokenCounts & { notInPullRequest: number; amount: UsageAmount; from: string; to: string; hasData: boolean; isCut: boolean; buckets: ComparedBucket[] };

/** One row of GET /api/insights/compare: the measure, its value in each period, in order, and its change from Period 1, null for Period 1 itself. */
export type ComparedMeasure = CompareMeasure & { periods: Array<IntervalValue & { change: MeasureChange | null }> };

/** GET /api/insights/compare: two periods or more under one repo and one set of filters, measure by measure, the days each two of them share, by their numbers, and the record's first day, null for an empty record. */
export type InsightCompare = TimedRead & WithConversations & {
  periods: ComparedPeriod[];
  heldFrom: string | null;
  overlaps: Array<DayRange & { periods: [number, number] }>;
  thresholds: { percent: number; points: number };
  measures: ComparedMeasure[];
};

/** One bucket of the backlog: issues opened, reopened ones included, issues closed, and those open at its end; all null for a bucket that ended before the record held issues. */
export type BacklogBucket = TimeBucket & ({ opened: number; closed: number; open: number } | { opened: null; closed: null; open: null });

/** One bucket of a burn-up: the issues of the milestone opened by its end, and those of them closed then; null for a bucket that ended before the record held issues. */
export type BurnUpBucket = TimeBucket & ({ total: number; closed: number } | { total: null; closed: null });

export type CompareMeasureKey =
  | "totalTokens"
  | "inputTokens"
  | "outputTokens"
  | "cacheReadTokens"
  | "cacheWriteTokens"
  | "cacheHitShare"
  | "agentRuns"
  | "tokensPerRun"
  | "totalAmount"
  | "amountPerRun"
  | "medianRunDurationMs"
  | "closedTasks"
  | "firstPassRate"
  | "checkPassRate"
  | "toolCallsPerRun";

/** A measure Compare Periods shows: its name, unit, better direction and what its value rests on. */
export type CompareMeasure = { key: CompareMeasureKey; name: string; unit: MeasureUnit; better: BetterDirection; basis: BasisWords };

/** How the amount per task is grouped. */
export type TaskCostGrouping = "type" | "area" | "model";

/** The amounts of a group's tasks, `notMeasured` of them with a run not wholly priced; `name` is null for tasks with no such type, label or model. */
export type TaskCostGroup = { name: string | null; tokens: MeasureSummary; amount: WithTally<MeasureSummary> };

export type TaskCosts = {
  /** Every own run of the tasks, whichever are drawn. */
  amount: UsageAmount;
  /** How many tasks are wholly priced, and how many are not. */
  priced: number;
  notPriced: number;
  groups: Record<TaskCostGrouping, TaskCostGroup[]>;
  /** The wholly priced tasks that count under more than one group. */
  several: Record<TaskCostGrouping, number>;
};

/** A pull request merged on `mergedOn`, how many tasks it carried and what they cost; `name` is its title, its url until that is read. */
export type PullRequestCost = { id: string; url: string; name: string; mergedOn: string; tasks: number; amount: UsageAmount };

export type PullRequestCosts = {
  /** The spread over the pull requests whose runs are all wholly priced, `notMeasured` the others, and what every run of them covers. */
  amount: WithTally<MeasureSummary>;
  /** The pull requests in that spread, newest merge first. */
  pullRequests: PullRequestCost[];
  /** Merged pull requests that hold no recorded task, or none with a run. */
  withoutRuns: number;
  /** Tasks with a run in the period that belong to no pull request yet. */
  notInPullRequest: number;
};

/** A part of the amount of `whole`, null when it has none. */
export type CostShare = { amount: UsageAmount; share: number | null; totalTokens: number | null };

/** The runs of tasks, those that started after their task first went back to work or failed a review apart as rework; `withoutTask` runs are of no one task and in neither. */
export type ReworkCosts = { amount: UsageAmount; firstAttempt: CostShare; rework: CostShare; withoutTask: number };

export type PivotMeasure = "outputTokens" | "totalTokens" | "cacheReadTokens" | "durationMs" | "toolCalls" | "amount" | "runs";

export type PivotAggregate = "sum" | "average" | "median" | "p90" | "max" | "count";

export type PivotDimension = "role" | "vendor" | "family" | "model" | "model_id" | "effort" | "host" | "repo" | "pull_request" | "type" | "area" | "intent" | "work" | "week";

/** What the reader chose: the measure, how it is aggregated, and one or two dimensions to group by. */
export type Pivot = { measure: PivotMeasure; aggregate: PivotAggregate; group: PivotDimension; split: PivotDimension | null };

/** A pull request as Explore names it; its title is null until the syncer reads it. */
export type PivotPullRequest = { id: string; title: string | null; url: string };

/** One group of runs in one period, by its place: its value, null when no run of it was measured or too few for the percentile, over `measured` of its `runs`. */
export type PivotCell = { period: number; group: string | null; split: string | null; value: number | null; measured: number; runs: number };

/** A cell the chart draws; `other` for the one that stands for every split value not named. */
export type PivotBar = PivotCell & { other: boolean };

export type PivotResult = {
  pivot: Pivot;
  minSample: number;
  /** What every run's amount comes to and covers. */
  amount: UsageAmount;
  /** The runs of issues with several area labels, which count under each. */
  severalAreas: number;
  /** The intents the runs are grouped by, by title; none when no dimension is the intent. */
  intents: Intent[];
  /** The pull requests the runs are grouped by; none when no dimension is the pull request. */
  pullRequests: PivotPullRequest[];
  /** The values of the first dimension: weeks in order, else those with most runs first. */
  groups: Array<string | null>;
  /** The values of the second dimension the chart names, in order; none without one, or with several periods. */
  splits: Array<string | null>;
  cells: PivotCell[];
  /** What the chart draws: the first dimension by period when there are several, else by the second dimension. */
  bars: PivotBar[];
};

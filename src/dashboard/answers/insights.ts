// What each Insights read answers.
import type { UsageAmount, WithTally } from "./amounts.ts";
import type { AmountValue, BasisWords, BetterDirection, DayRange, Granularity, Interval, IntervalValue, Listed, MeasureChange, MeasureSummary, MeasureUnit, ModelTokens, Sampled, Spread, SpreadBucket, TimeBucket, TimedRead, TokenCounts, Tokens, WithSessions } from "./figures.ts";
import type { Intent, NamedSession, RanOn, ShownEnding, StopCause } from "./work.ts";

/** One value a filter offers, null for "names none", and how many of the period's runs and main sessions hold it under the other filters. */
export type InsightFilterOption = { value: string | null; runs: number; sessions: number };

/**
 * GET /api/insights/filters: per filter, the values the period's runs and main sessions hold, most held first.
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
  /** What the period's charts over time draw a column for when none is chosen. */
  granularity: Granularity;
};

/** The tool calls of a bucket's runs, over those whose calls were counted; a main session's are never recorded. */
export type ToolUses = { calls: number; runs: number; notMeasured: number };

/** One bucket's tokens per model, over the runs that used it, and per role and model, over the main sessions that did, each with its series' slot; its output tokens per role over both; each with its amount; and how many of its runs and sessions were measured and not. */
export type TokenBucket = TimeBucket & TokenCounts & { amount: UsageAmount; models: Array<ModelTokens & { runs: number; slot: number; amount: UsageAmount }>; mainModels: Array<ModelTokens & { role: string; sessions: number; slot: number; amount: UsageAmount }>; roles: RoleTokens[]; toolUses: ToolUses };

/** GET /api/insights/tokens: each day or week of the period, oldest first, with its tokens per model over the measured runs, each in the bucket it started in, and per role and model over the measured main sessions, in the buckets their usage was observed in; `roles` are each role's output tokens, most first, over the whole period. A series' slot is its place among every series the record holds. */
export type InsightTokens = TimedRead & WithSessions & TokenCounts & { amount: UsageAmount; buckets: TokenBucket[]; roles: RoleTokens[] };

/** A token measure's spread over runs and main sessions together; `sessions` of its `count` and `sessionsNotMeasured` of its `notMeasured` are sessions. */
export type TokenSpread = Spread & { sessions: number; sessionsNotMeasured: number };

/** One role's runs and main sessions in the period, each measure's spread over the rows that have it; only the token measures count sessions. */
export type RoleSpreads = { role: string; runs: number; sessions: number; durationMs: DurationSpread; toolCalls: Spread; outputTokens: TokenSpread; amount: WithTally<TokenSpread>; cacheHitShare: TokenSpread };

/** GET /api/insights/time: per role, by name; notMeasured counts the runs that lack any of the four measures. */
export type InsightTime = Sampled & WithSessions & { amount: UsageAmount; roles: RoleSpreads[]; notMeasured: number };

/** A pull request or task the period's reviews judged: reviews until its first pass, all of them when none passed. `url` is a pull request's. */
export type ReviewedThing = { kind: "pull_request" | "task"; id: string; name: string; url: string | null; attempts: number; passed: boolean };

/** The period's tasks by how their first check run ended: passed, failed on the work, or failed on the worktree's setup. */
export type FirstChecks = { tasks: number; passed: number; failedWork: number; failedSetup: number; notMeasured: number };

/** The check commands that ran, most failures first, `failRate` of each one's runs failed; `notRun` were skipped or could not start. */
export type FailingChecks = { commands: Listed<{ command: string; runs: number; failed: number; failRate: number }>; runs: number; failed: number; notRun: number };

export type ExpensiveTask = { id: string; title: string; outputTokens: number; runs: number; notMeasured: number; amount: UsageAmount };

/** The tasks whose measured runs wrote the most output tokens, and those whose priced runs cost the most; a task with no measured run is in none, and its runs are among `notMeasured`. */
export type ExpensiveTasks = { amount: UsageAmount; tasks: Listed<ExpensiveTask>; byAmount: Listed<ExpensiveTask>; measuredTasks: number; notMeasured: number; withoutTask: number };

/** One stopped run; its duration is null when it has no end, its cause when none was recorded. */
export type StoppedRun = { runId: string; taskId: string | null; taskTitle: string | null; role: string; model: string | null; requestedModel: string | null; ranAnotherModel: boolean; startedAt: string; durationMs: number | null; stopCause: string | null };

/** The period's stopped runs, newest first, `stopped` of the `ended` ones. */
export type StoppedRuns = { runs: Listed<StoppedRun>; stopped: number; ended: number; notMeasured: number };

/** One refused gate decision; `reason` is its reason's first line, `by_host` the app of the agent it stopped, `by_session` a stopped planner's session, `by_ran_on` what any other stopped agent ran on, and `task` the task of the run it stopped, null when it names none. */
export type GateRefusal = { id: string; gate: string; reason: string; by: string | null; by_host: string | null; by_session: NamedSession | null; by_ran_on: RanOn | null; task: { id: string; title: string } | null; at: string };

/** The gate's refusals, newest first, over its answered decisions; `withoutRepo` counts the refusals a read of one repo leaves out as they name none. */
export type GateRefusals = { refusals: Listed<GateRefusal>; refused: number; decisions: number; notMeasured: number; withoutRepo: number };

/** How many of `total` tasks, pull requests, reviews or failed checks, and the Wilson interval of that share, null of none. */
export type ReworkRate = { count: number; total: number; interval: Interval | null };

/** `count` is null when the record holds nothing of the kind it counts, so none was measured. */
export type RecordedRate = Omit<ReworkRate, "count"> & { count: number | null };

export type ReworkRates = { passedFirst: ReworkRate; reopened: RecordedRate };

/** Why a task that had ended, or was in review, went back to work. */
export type ReworkCause = "reopened" | "failed_check" | "review_comment" | "human_feedback" | "pull_request_fix" | "review_failed" | "rebase_conflict" | "rebase_checks_failed";

/**
 * How work held up after it first ended, over its whole life: tasks by the period of their first
 * check run, and pull requests by that of their first review, one being reopened when a task of it
 * went back to work. `notInPullRequest` reviews of the period judged work in no pull request yet.
 * `causes` are why tasks went back to work in the period, most first, in `tasksReopened` tasks.
 */
export type Rework = { tasks: ReworkRates; pullRequests: ReworkRates; notInPullRequest: number; causes: Array<{ cause: ReworkCause; count: number }>; tasksReopened: number };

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

/** How a task's work went: passed its first check run and was never reopened, did not, or has no check result. */
export type TaskOutcome = "passed_first" | "reworked" | "not_checked";

/** Each task's runs in the period, the output tokens they wrote and their amount; `notMeasured` tasks have a run whose tokens were not measured. */
export type TaskRuns = { amount: UsageAmount; tasks: Array<{ id: string; title: string; runs: number; outputTokens: number; outcome: TaskOutcome; amount: UsageAmount }>; notMeasured: number };

/** The tasks with more than one worker run in the period, most runs first; `rerun` of the `withRuns` tasks with any. */
export type RerunTasks = { tasks: Listed<{ id: string; title: string; runs: number }>; rerun: number; withRuns: number };

/**
 * The blocking findings of the period's failed reviews of a pull request, `failed` of `reviews`, by the area labels of the issues
 * of its tasks, most first, null for one with none: a finding is stored with no category of its
 * own. A review of a pull request in several areas counts under each. `withoutBlocking` failed reviews name no blocking finding,
 * and the `notInPullRequest` reviews of work in no pull request yet are in no other count.
 */
export type ReviewFailures = { notInPullRequest: number; reviews: number; failed: number; findings: number; areas: Array<{ area: string | null; findings: number; reviews: number }>; severalAreas: number; withoutBlocking: number };

/** The review and check rates of a period. A rate is null when nothing was there to rate. `attempts` leave out the `notInPullRequest` reviews of work in no pull request yet. */
export type ReviewQuality = Sampled & {
  notInPullRequest: number;
  firstPassRate: number | null;
  reviewed: number;
  passedFirst: number;
  checkPassRate: number | null;
  checkRuns: number;
  checksPassed: number;
  verdicts: { pass: number; fail: number };
  attempts: ReviewedThing[];
  notMeasured: number;
};

/** GET /api/insights/quality: the review and check rates, and where work fails. */
export type InsightQuality = ReviewQuality & {
  firstChecks: FirstChecks;
  failingChecks: FailingChecks;
  expensiveTasks: ExpensiveTasks;
  stoppedRuns: StoppedRuns;
  gateRefusals: GateRefusals;
  /** The 95% intervals of the rates above. */
  intervals: { firstChecks: Interval | null; firstPass: Interval | null; checkPass: Interval | null; reviewsPassed: Interval | null };
  rework: Rework;
  remoteFailures: RemoteFailures;
  taskRuns: TaskRuns;
  rerunTasks: RerunTasks;
  reviewFailures: ReviewFailures;
};

/** GET /api/insights/prompts: each role's runs by the tmb version they ran on, which stands for its prompts and skills; `historyFrom` is the day of the first run in the scope's repo, null with none, and `notInPullRequest` the period's reviews of work in no pull request yet, which are in no version's. */
export type InsightPrompts = Sampled & { notInPullRequest: number; amount: UsageAmount; runs: number; historyFrom: string | null; hosts: number; models: number; roles: PromptRole[] };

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

/** Output tokens of the runs of each issue closed in the period; `notMeasured` issues have runs and none measured, `withoutRuns` have none, and `runsNotMeasured` runs are missing from the issues counted. */
export type IssueTokens = Omit<Spread, "buckets"> & { buckets: Array<SpreadBucket & { amount: UsageAmount }>; withoutRuns: number; runsNotMeasured: number; amount: IssueAmounts };

/** The amount of the priced runs of each closed issue; `notMeasured` issues have runs and none priced, and `runsNotPriced` runs are missing from the issues counted. A bucket's `outputTokens` are those its issues' runs wrote. */
export type IssueAmounts = WithTally<Omit<Spread, "buckets"> & { buckets: Array<SpreadBucket & { outputTokens: number; amount: UsageAmount }>; runsNotPriced: number }>;

/** The issues in the record now: the open ones by status, null for none, each at its slot in the order work moves, or, from a record that holds no statuses, every issue as open or closed. */
export type StatusToday = { held: true; statuses: Array<{ status: string | null; slot: number; count: number }> } | { held: false; open: number; closed: number };

export type MilestoneChoice = { id: string; title: string; repo: string | null; state: string; open: number; closed: number };

/** The chosen milestone's scope and closed issues over the period, of the issues it holds today, and every milestone there is to choose. */
export type BurnUp = { milestones: MilestoneChoice[]; chosen: string | null; buckets: BurnUpBucket[]; notMeasured: number };

/** GET /api/insights/flow: how work moves from its first task to a closed issue, and what waits on the user now. */
export type InsightFlow = TimedRead & { leadTime: LeadTimes; waiting: WaitingOnHuman; backlog: Backlog; issueTokens: IssueTokens; statusToday: StatusToday; burnUp: BurnUp; closes: ClosesPerDay; hours: RunHours };

/** A measure in one bucket of the period; its value null where nothing was there to measure. */
export type SummaryPoint = TimeBucket & { value: number | null; basis: number };

/** A later period's change from Period 1. */
export type Changed = { change: MeasureChange };

/** A token measure as an amount: its value over the period, over time and against the baseline, as for the tokens; `notMeasured` rows have no price. */
export type SummaryAmount = { period: AmountValue; series: Array<WithTally<SummaryPoint>>; notMeasured: number; baseline: AmountValue | null; change: MeasureChange | null; later: Array<AmountValue & Changed> };

/** One headline measure over the period; `amount` is the same of a token measure in money, null for any other; `series` is null for one the record holds only as of now, and `baseline` and `change` are null when no baseline was asked for; `later` is its value in Periods 3 and on, each with its change from the baseline. */
export type SummaryValue = SummaryMeasure & { period: IntervalValue; series: SummaryPoint[] | null; notMeasured: number; baseline: IntervalValue | null; change: MeasureChange | null; later: Array<IntervalValue & Changed>; amount: SummaryAmount | null };

/** GET /api/insights/summary: the headline measures, and the days of the baseline and of Periods 3 and on when they were asked for. */
export type InsightSummary = TimedRead & { measures: SummaryValue[]; baseline: DayRange | null; later: DayRange[] };

/** GET /api/insights/throughput: tasks closed in each day or week of the period, oldest first. */
export type InsightThroughput = TimedRead & { buckets: Array<TimeBucket & { closed: number }>; notMeasured: number };

/** A task that ended in a period: when, and over its runs the filters keep, the tokens of each kind and the tool calls; `tokens` is null when none of them was measured, `toolCalls` when none was counted. */
export type TaskTokens = { id: string; title: string; endedAt: string; runs: number; notMeasured: number; tokens: Tokens | null; toolCalls: number | null };

/** One period's tasks by when each ended, oldest first: the last `tasks` of the `ended` ones. */
export type TaskTokensPeriod = { from: string; to: string; ended: number; tasks: TaskTokens[] };

/** GET /api/insights/task-tokens: the tasks that ended in the period, or in each period compared, Period 1 first, at most `limit` of each; `notMeasured` done tasks have no event that tells when they ended. */
export type InsightTaskTokens = Sampled & { limit: number; periods: TaskTokensPeriod[]; notMeasured: number };

/** GET /api/insights/tools: the most called tools, then the rest as one row, over the runs with tool counts. */
export type InsightTools = Sampled & { runs: number; tools: Array<{ tool: string; calls: number }>; other: { tools: number; calls: number }; notMeasured: number };

/** One day's or week's runs by outcome, and the stopped ones by cause. */
export type OutcomeBucket = TimeBucket & { finished: number; stopped: number; stopCauses: Record<StopCause, number> };

/** GET /api/insights/outcomes: runs per day or week by outcome, the stopped ones by cause. `notMeasured` counts the runs with neither outcome (still running, or an older outcome); `stopCauseNotMeasured` the stopped runs that name no cause. */
export type InsightOutcomes = TimedRead & { causes: Array<{ cause: StopCause; slot: number }>; buckets: OutcomeBucket[]; notMeasured: number; stopCauseNotMeasured: number };

/** GET /api/insights/work-mix: where the period's run tokens and time went, by one label group, by issue type, by area and type, and by issue. */
export type InsightWorkMix = Sampled & WorkMix;

/** A compared period's days and what its runs' amounts add up to. */
export type PeriodAmount = DayRange & { amount: UsageAmount };

/** GET /api/insights/models: the runs by model ID, by model, by family and by the vendor that served them, each role and host apart, and the main sessions apart from them; `baseline`, and `compared` for Period 2 and on with each model's change from it, only when asked for, every period's changes in one order of models. */
export type InsightModels = Sampled & WithSessions & ModelsMix & { sessionsMeasured: number; sessionsNotMeasured: number; baseline: PeriodAmount | null; compared: Array<PeriodAmount & { changes: ModelChange[] }> };

/** GET /api/insights/cost: what the period's work cost over its priced runs. `models`, `rework` and `roles` count the period's runs; `tasks` every kept own run, whenever it ran, of the tasks with one in the period, drawn only when each has a price for all its tokens; and so are `pullRequests`, by the tasks each carried. `perTokens` is how many tokens a model's cost is given for. */
export type InsightCost = Sampled & WithSessions & { perTokens: number; amount: UsageAmount; models: ModelCost[]; tasks: TaskCosts; pullRequests: PullRequestCosts; rework: ReworkCosts; roles: RoleCosts };

/** GET /api/insights/hosts: the period's runs, each role apart, by the host they ran on, and the first check runs of tasks by the host of the worker run they judged; notChecked tasks have a first check run with no result, and withoutWorker ones no worker run before it. */
export type InsightHosts = Sampled & HostsMix & { notChecked: number; withoutWorker: number };

/** GET /api/insights/explore: the pivot over the agent runs of each period, main sessions left out, and each period's days. */
export type InsightExplore = PivotResult & { periods: Array<{ from: string; to: string }> };

/** GET /api/insights/checks: per check command, slowest median first, over its runs with both times; its p90 is null on too few runs for one. */
export type InsightChecks = Sampled & { commands: Array<{ command: string; runs: number; p50Ms: number; p90Ms: number | null }>; notMeasured: number };

/** One day's or week's output tokens in a compared period, null when none of its runs and main sessions was measured, and the runs and sessions behind them. */
export type ComparedBucket = TimeBucket & TokenCounts & { outputTokens: number | null; amount: UsageAmount };

/** One period of a comparison: its days, whether any run, main session, review, check run or closed task fell on them, its output tokens over time, oldest first, its runs and sessions measured and not, and its reviews of work in no pull request yet, which the first-pass rate leaves out. */
export type ComparedPeriod = TokenCounts & { notInPullRequest: number; amount: UsageAmount; from: string; to: string; hasData: boolean; buckets: ComparedBucket[] };

/** One row of GET /api/insights/compare: the measure, its value in each period, in order, and its change from Period 1, null for Period 1 itself. */
export type ComparedMeasure = CompareMeasure & { periods: Array<IntervalValue & { change: MeasureChange | null }> };

/** GET /api/insights/compare: two periods or more under one repo and one set of filters, measure by measure, and the days each two of them share, by their numbers. */
export type InsightCompare = TimedRead & WithSessions & {
  periods: ComparedPeriod[];
  overlaps: Array<DayRange & { periods: [number, number] }>;
  thresholds: { percent: number; points: number };
  measures: ComparedMeasure[];
};

/** One ended run: what a duration card needs to name it and link to it. */
export type TimedRun = { runId: string; taskId: string | null; taskTitle: string | null; startedAt: string; durationMs: number };

/** A role's run durations: the median and p90 over every ended run, the p90 null on too few for one, the buckets over those up to `fence`, the upper far fence, and the `outlierCount` runs above it, the longest named. */
export type DurationSpread = {
  count: number;
  p50: number | null;
  p90: number | null;
  fence: number | null;
  buckets: SpreadBucket[];
  outliers: TimedRun[];
  outlierCount: number;
  notMeasured: number;
};

/** One role's output tokens and amount, each with its part of every role's, null of nothing or of several currencies, over its measured runs and main sessions. */
export type RoleTokens = { role: string; slot: number; runs: number; sessions: number; outputTokens: number; share: number | null; amount: UsageAmount; amountShare: number | null };

/** One bucket of the backlog: issues opened, reopened ones included, issues closed, and those open at its end; all null for a bucket that ended before the record held issues. */
export type BacklogBucket = TimeBucket & ({ opened: number; closed: number; open: number } | { opened: null; closed: null; open: null });

/** One bucket of a burn-up: the issues of the milestone opened by its end, and those of them closed then; null for a bucket that ended before the record held issues. */
export type BurnUpBucket = TimeBucket & ({ total: number; closed: number } | { total: null; closed: null });

/** One weekday, Monday 0, and block of hours, from 0, with the runs started in it and the strength they are drawn in, null for none. */
export type HourCell = { weekday: number; block: number; runs: number; step: number | null };

/** The runs by weekday and block of `block` hours; `steps` holds the most runs each strength stands for. */
export type RunHours = { block: number; steps: number[]; cells: HourCell[] };

/** The issues closed on each day, null for a day before the record held issues, with the strength each count is drawn in, null for none. */
export type ClosesPerDay = { steps: number[]; days: Array<{ day: string; closed: number | null; step: number | null }> };

export type SummaryMeasureKey = "firstCheckRate" | "reopenRate" | "closedTasks" | "medianLeadMs" | "tokensPerClosedIssue" | "outputTokensPerRun" | "waitingOnHuman";

/** A headline measure of the Summary tab; `inAmount` is what a token measure is called, and rests on, as an amount. */
export type SummaryMeasure = { key: SummaryMeasureKey; name: string; unit: MeasureUnit; better: BetterDirection; basis: BasisWords; inAmount?: { name: string; basis: BasisWords } };

/** What a group of runs adds up to: tokens over its measured runs, null when it has none, run time over its ended ones, its part of every run's output tokens, its amount over its priced ones, and that amount's part of every run's. */
export type WorkTally = { runs: number; notMeasured: number; issues: number; outputTokens: number | null; totalTokens: number | null; durationMs: number | null; notEnded: number; share: number | null; amount: UsageAmount; amountShare: number | null };

/** One label or type, null for the issues that have none, at its slot among the names the record holds. */
export type WorkName = { name: string | null; slot: number };

/** Output tokens per measured issue, or the amount per issue with a priced run: the median, the quartiles and the mean, all null on too few such runs. */
export type PerIssue = { issues: number; median: number | null; q1: number | null; q3: number | null; mean: number | null };

/** An area and type with runs; `step` is its strength by tokens and `amountStep` by amount, from 1, null when it has none to show. */
export type WorkCell = WorkTally & { area: string | null; type: string | null; step: number | null; amountStep: number | null };

/** An issue with a run and what its runs add up to; `labels` are its labels of the group. */
export type WorkIssue = WorkTally & { id: string; title: string; type: string | null; labels: string[] };

export type WorkMix = {
  /** Every run's amount: of tasks, with no issue, and of pull request reviews. */
  amount: UsageAmount;
  labelGroup: string;
  /** Every label group the record holds, the default one always among them. */
  labelGroups: string[];
  /** The runs of tasks, each once. */
  taskRuns: WorkTally;
  /** The runs with neither a task nor a review. */
  withoutIssue: WorkTally;
  /** The reviews of a whole pull request, in no other group; `issues` are those of the tasks judged. `notInPullRequest` of them judged work in no pull request yet. */
  pullRequestReviews: WorkTally & { notInPullRequest: number };
  /** The task runs whose issue has a label of the group, an area, and a type. */
  coverage: { labelled: number; withArea: number; typed: number };
  /** The issues counted under each of their several labels of the group, and under each of their several areas. */
  counted: { severalLabels: number; severalAreas: number };
  labels: Array<WorkName & WorkTally>;
  types: Array<WorkName & WorkTally & { perIssue: PerIssue; perIssueAmount: PerIssue }>;
  /** `steps` are the upper bounds of the cells' steps of strength, and `amountSteps` the same by amount. */
  areaByType: { areas: WorkName[]; types: WorkName[]; cells: WorkCell[]; steps: number[]; amountSteps: number[] };
  /** Every issue with a run, most output tokens first, those not measured last; `labels` are its labels of the group. */
  issues: WorkIssue[];
  /** The first `count` measured issues' part of every run's output tokens. */
  topIssues: { count: number; share: number | null };
  /** The same of the `count` issues with the largest amount, by their part of every run's amount. */
  topIssuesByAmount: { count: number; share: number | null };
};

/** Tokens, time and amount per run, or per task. */
export type ModelMeasures = { outputTokens: MeasureSummary; totalTokens: MeasureSummary; durationMs: MeasureSummary; amount: WithTally<MeasureSummary> };

/** The runs of one role on one host by one model, family or vendor; `name` is null for runs that name no model or no vendor. Tasks are those of its runs, a task with a run not measured being not measured itself, and `withoutTask` runs have none. */
export type ModelGroup = { host: string | null; role: string; name: string | null; slot: number; runs: number; few: boolean; perRun: ModelMeasures; tasks: number; withoutTask: number; perTask: ModelMeasures };

/** A vendor's, a family's or a model's part of one role's runs, and of their output tokens, on every host, each host named; the name is null for runs whose vendor, or model, is not recorded, the tokens when no run of it was measured. */
export type RunShare = { name: string | null; slot: number; runs: number; share: number; outputTokens: number | null; tokenShare: number | null; hosts: Array<string | null> };

/** `outputTokens` sums the `measured` of the runs. */
export type RoleShares = { role: string; runs: number; measured: number; outputTokens: number | null; vendors: RunShare[]; families: RunShare[]; models: RunShare[] };

/** The main sessions of one role on one host that used a model, apart from every run. */
export type SessionGroup = { host: string; role: string; name: string; slot: number; sessions: number; outputTokens: MeasureSummary; totalTokens: MeasureSummary; amount: WithTally<MeasureSummary> };

export type ModelsMix = {
  runs: number;
  /** Every run's amount. */
  amount: UsageAmount;
  /** The runs whose tokens were not measured, and those with no end. */
  notMeasured: number;
  notEnded: number;
  /** Each role's runs by vendor, by family and by model, most first. */
  shares: RoleShares[];
  modelIds: ModelGroup[];
  models: ModelGroup[];
  families: ModelGroup[];
  vendors: ModelGroup[];
  sessions: SessionGroup[];
};

/** A model's median output tokens per run in Period 1 and in a later period, and the change between them; `amount` is the same of its amount per run. */
export type ModelChange = { host: string | null; role: string; name: string | null; slot: number; before: IntervalValue; after: IntervalValue; change: MeasureChange; amount: { before: AmountValue; after: AmountValue; change: MeasureChange } };

/** One host's runs of one role, null for runs that name no host, at its slot among the hosts the record holds. */
export type HostGroup = { host: string | null; slot: number; runs: number; share: number; outputTokens: MeasureSummary; durationMs: MeasureSummary; amount: WithTally<MeasureSummary> };

/** The tasks of one host whose first check run passed, of those that have one. */
export type HostPassRate = { host: string | null; slot: number; passed: number; tasks: number; interval: Interval | null };

export type HostsMix = {
  runs: number;
  /** Every run's amount. */
  amount: UsageAmount;
  /** The runs whose tokens were not measured, and those with no end. */
  notMeasured: number;
  notEnded: number;
  /** Each role's runs by host, most first: roles do different work, so their figures are never pooled. */
  roles: Array<{ role: string; runs: number; hosts: HostGroup[] }>;
  firstChecks: HostPassRate[];
};

/** What the Prompts tab measures of a tmb version. */
export type PromptMeasure = "firstPassRate" | "outputTokens" | "amount" | "durationMs" | "reviews";

/** One measure of a version, and its change from the version before it, null for the first and for a version with no place in the order. */
export type PromptValue = IntervalValue & { change: MeasureChange | null };

/** One role's runs on one tmb version; `version` is null for runs that recorded none, and `ordered` false for a name with no place in the order. */
export type PromptVersion = { version: string | null; ordered: boolean; runs: number; hosts: Array<string | null>; models: Array<string | null> } & Record<Exclude<PromptMeasure, "amount">, PromptValue> & { amount: WithTally<PromptValue> };

export type PromptRole = { role: string; runs: number; versions: PromptVersion[] };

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

/** What a million tokens of one model cost over its wholly priced runs, `pricedTokens` of all kinds in them; null with none, or in several currencies. `partly` priced runs are left out of the figure. */
export type ModelCost = { model: string | null; perMillion: number | null; pricedTokens: number; amount: UsageAmount; partly: number };

/** How the amount per task is grouped. */
export type TaskCostGrouping = "type" | "area" | "model";

/** A task whose own runs are all wholly priced. */
export type TaskCost = { id: string; title: string; runs: number; totalTokens: number; amount: UsageAmount };

/** The amounts of a group's tasks, `notMeasured` of them with a run not wholly priced; `name` is null for tasks with no such type, label or model. */
export type TaskCostGroup = { name: string | null; tokens: MeasureSummary; amount: WithTally<MeasureSummary> };

export type TaskCosts = {
  /** Every own run of the tasks, whichever are drawn. */
  amount: UsageAmount;
  /** The wholly priced tasks, most tokens first, and how many others there are. */
  tasks: TaskCost[];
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

/** One role's amount and its part of every role's; `mainSessions` is what its main sessions make of it, null with none. */
export type RoleCost = { role: string; outputTokens: number; amount: UsageAmount; share: number | null; mainSessions: UsageAmount | null };

export type RoleCosts = { amount: UsageAmount; roles: RoleCost[] };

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

/** The median of the measure over the `runs` that have it. */
export type ImpactSide = { median: number | null; runs: number };

/** A tmb version, when its first run of the period started, and the runs before and from then on; no ratio on too few runs on either side, or from a median of zero. */
export type VersionImpact = { version: string; firstRunAt: string; before: ImpactSide; after: ImpactSide; ratio: number | null };

/** GET /api/insights/change-impact: the measure's median before each tmb version's first run in the period and from it on, oldest version first. */
export type InsightChangeImpact = { measure: PivotMeasure; minSample: number; runs: number; amount: UsageAmount; versions: VersionImpact[] };

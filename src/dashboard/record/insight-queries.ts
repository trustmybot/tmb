// The Insights page's reads, each over one period with its filters; insights.ts holds what they calculate with.
import {
  type Actor,
  DONE,
  FINISHED,
  labelsInForce,
  OPEN_ISSUE_STATUSES,
  PANEL_REPORT,
  triageMarks,
  type ModelUsage,
  RENAMED_STATES,
  STOP_CAUSES,
  STOPPED,
  tasksOfBranchReviews,
  type ToolUse,
  ABANDONED,
  CHECK_PASSED,
  DAY_MS,
  IN_PROGRESS,
  IN_REVIEW,
  MINUTE_MS,
  REVIEWER,
  TRIAGE_LABEL,
  VERDICT_FAIL,
  VERDICT_PASS,
  WORKER,
} from "../../engine/index.ts";
import type { AmountValue, BoundPullRequest, BurnUp, CheckCommand, ComparedBucket, ComparedPeriod, CompareMeasure, CompareMeasureKey, EscapedPullRequest, ExpensiveTask, ExpensiveTasks, FailedRemoteCheck, FailingChecks, FirstChecks, GateRefusal, GateRefusals, Granularity, InsightChangeImpact, InsightChecks, InsightCompare, InsightCost, InsightExplore, InsightFilterOption, InsightFilterOptions, InsightFlow, InsightHosts, InsightModels, InsightOutcomes, InsightPrompts, InsightQuality, InsightSummary, InsightTaskTokens, InsightThroughput, InsightTime, InsightTokens, InsightTools, InsightWorkMix, Intent, IntervalValue, IssueTokens, LeadTimes, MeasureChange, MedianTime, MilestoneBacklog, MilestoneChoice, ModelTokens, Pivot, PivotMeasure, PullRequestLeadTime, PullRequestReviewsPassed, RecordedRate, RemoteFailures, RerunTasks, ReviewedThing, ReviewFailures, ReviewQuality, Rework, ReworkCause, ReworkRate, Row, StatusToday, StopCause, StoppedRuns, SummaryAmount, SummaryMeasureKey, SummaryPoint, SummaryValue, TaskOutcome, TaskRuns, TasksPastReview, TaskTokens, TimeBucket, TimedRun, Tokens, TokenSpread, UsageAmount, WaitingGroup, WaitingItem, WaitingOnHuman, WaitingPullRequest, WaitingWork, WithTally } from "../answers/index.ts";
import { type BilledAmount, type HeldAmount, heldAmountOf, taskAmountOf } from "./amounts.ts";
import { type CostRun, COST_TOKENS, type CostTask, type MergedPullRequest, modelCostsOf, pullRequestCostsOf, reworkCostsOf, roleCostsOf, taskCostsOf, type TaskTurns } from "./cost.ts";
import { changeImpactOf, type ExploredRun, pivotOf } from "./explore.ts";
import { intentFilter, keepsIntents, type WorkIntents, workIntents, type WorkRef } from "./intents.ts";
import { failedRemoteChecks, shownEnding } from "./failed-checks.ts";
import {
  addDays,
  amountChange,
  amountIssueValues,
  type AmountUse,
  amountValues,
  backlogOf,
  burnUpOf,
  CHANGE_THRESHOLDS,
  canStandUnder,
  clearChange,
  COMPARE_MEASURES,
  type ComparedWith,
  dayOfPlace,
  daysBetween,
  DEFAULT_LABEL_GROUP,
  defaultGranularity,
  type DimensionValues,
  durationSpreadOf,
  type InsightDimension,
  type InsightFilters,
  type InsightScope,
  isPriced,
  isSetupFailure,
  issuesChangedIn,
  type IssueTimeline,
  labelGroupOf,
  listed,
  MIN_SAMPLE,
  modelChangesOf,
  type ModelLevel,
  type ModelLevels,
  type ModelRun,
  type ModelSession,
  modelsMixOf,
  ModelList,
  isModelLevel,
  closesPerDayOf,
  rowsPerBucket,
  roleTokensOf,
  type RoleUse,
  runHoursOf,
  type IssueValue,
  meanValue,
  medianValue,
  rateValue,
  SUMMARY_MEASURES,
  totalValue,
  type PromptRun,
  promptVersionsOf,
  usageAmountOf,
  useOfRun,
  wilsonInterval,
  NO_FILTERS,
  offeredUnder,
  hasFilters,
  passesFilters,
  highPercentile,
  hostsMixOf,
  type HostTask,
  percentile,
  placeAt,
  slotsOf,
  type Period,
  periodOverlap,
  sessionDimensionValues,
  sessionPassesFilters,
  sessionsLeftOut,
  type SessionValues,
  spreadOf,
  timeBuckets,
  NEWEST_REFUSALS,
  TASK_STRIP_LIMIT,
  TOP_RERUN_TASKS,
  TOP_TOOLS,
  topWithOther,
  type LabelledIssue,
  workMixOf,
  type WorkRun,
} from "./insights.ts";
import { NamedSessions } from "./named-sessions.ts";
import { billedName, billedOf, type BillingSource, ranAnotherModel, servedBy, type VendorSource } from "./ran-on.ts";
import { PULL_REQUEST_STATE_SQL } from "./pull-request-reads.ts";
import { deliveryOf } from "./deliveries.ts";
import { CHOSEN_ID, dayAt, dimensionColumns, durationMs, FEATURE_IN_REPO, ISSUE_IN_REPO, LISTED, parseJson, type RecordReader, type RepoCondition, TASK_IN_REPO } from "./record-reader.ts";
import {
  addUsage,
  authorOf,
  DONE_NAMES,
  GATE_ACTOR_RUN,
  INTENT_ISSUE,
  measuredCost,
  noTokens,
  plannerSessionOf,
  RUN_FROM,
  RUN_IN_REPO,
  RUN_ISSUE,
  runAmount,
  RUNS_IN_REPO,
  storedAmount,
  tokensOf,
  TokensPerModel,
  type WorkBindings,
  type WorkReader,
} from "./work-reader.ts";
import { listedMilestones } from "./milestones.ts";

/** An issue may belong to one repo and have tasks in another, whose runs a read of that repo counts. */
const ISSUE_OR_ITS_TASK_IN_REPO = `(${ISSUE_IN_REPO} OR EXISTS (SELECT 1 FROM tasks t WHERE t.issue_id = i.id AND ${TASK_IN_REPO}))`;
const PULL_REQUEST_IN_REPO = `p.repo_id = ${CHOSEN_ID}`;
/** What a run's work was for, for issueKeyOf. */
const ISSUE_KEY_COLUMNS = `r.id AS key_run_id, ${RUN_ISSUE} AS key_issue_id, f.id AS key_feature_id`;
/** The issue a run worked for, else the feature branch it judged, else the run itself. */
const issueKeyOf = (run: Row) => String(run.key_issue_id ?? run.key_feature_id ?? run.key_run_id);

const allTokens = (tokens: Tokens) => tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;

/** Tokens and amounts per model over runs or main sessions, and how many of them used each model. */
class CountedTokens {
  private readonly tokens = new TokensPerModel();
  private readonly uses = new Map<string, AmountUse[]>();

  /** One run's or main session's usage, `session` naming which, with what `amountOf` a model it was priced at. */
  add(cost: ModelUsage[], session: number | null, amountOf: (model: string) => HeldAmount): void {
    this.tokens.add(cost);
    for (const model of new Set(cost.map((usage) => usage.model))) this.uses.set(model, [...(this.uses.get(model) ?? []), { session, amount: amountOf(model) }]);
  }

  rows(): Array<ModelTokens & { users: number; amount: UsageAmount }> {
    return this.tokens.rows().map((row) => ({ ...row, users: this.uses.get(row.model)!.length, amount: usageAmountOf(this.uses.get(row.model)!) }));
  }
}
const usesOfRuns = (runs: readonly Row[]): AmountUse[] => runs.map((run) => useOfRun(runAmount(run)));

/** A token series' name: the agent runs of one model, or the main sessions of one role and model. */
const runSeries = (model: string) => `run:${model}`;
const sessionSeries = (role: string, model: string) => `main:${role}:${model}`;

/** Every stop cause's slot: the causes are a closed list, so it holds for any record. */
const STOP_CAUSE_SLOTS = slotsOf(STOP_CAUSES);

/** The sessions that started or were read between two times, each with all its usage readings, a row per reading, or one with none. */
const SESSION_USAGE_SQL = `
SELECT s.id, s.host, s.role, s.started_at, s.cost, s.amount, s.billing, s.provider, e.at, json_extract(e.data, '$.usage_delta') AS delta
FROM sessions s LEFT JOIN events e ON e.record_kind = 'session' AND e.record_id = s.id
  AND json_type(e.data, '$.usage_delta') = 'array'
WHERE (s.started_at >= ?1 AND s.started_at < ?2)
  OR s.id IN (SELECT record_id FROM events WHERE record_kind = 'session' AND at >= ?1 AND at < ?2 AND json_type(data, '$.usage_delta') = 'array')
ORDER BY s.id, e.id`;

/** A main session as the token figures count it: what it used on each of a period's days, nothing when it was not measured, and its amount on those days. */
type SessionUsage = SessionValues & { host: string; startDay: string | null; used: Array<{ day: string; cost: ModelUsage[] }>; amount: BilledAmount };

/**
 * A session's amount on the days it used each model: an amount is kept by UTC day and usage by the
 * local one, so a part goes to its own day, or else to the local day beside it that its UTC day
 * reaches into, on the first hour used of it where the places are hours. A part whose usage fell on none of `used` is left out; one that names no day is on the model's first.
 */
function amountOnDays(amount: BilledAmount | null, used: SessionUsage["used"], tzOffset: number): BilledAmount {
  const daysOf = (model: string) => used.filter(({ cost }) => cost.some((usage) => usage.model === model)).map(({ day }) => day).sort();
  const placed = <P extends { model: string; day?: string }>(parts: readonly P[]): Array<P & { day: string }> =>
    parts.flatMap((part) => {
      const days = daysOf(part.model);
      const { day: utcDay } = part;
      const day = utcDay === undefined ? days[0] : [utcDay, ...(tzOffset === 0 ? [] : [addDays(utcDay, Math.sign(tzOffset))])].flatMap((near) => days.find((place) => dayOfPlace(place) === near) ?? [])[0];
      return day === undefined ? [] : [{ ...part, day }];
    });
  return { lines: placed(amount?.lines ?? []), missing: placed(amount?.missing ?? []), billing: amount?.billing ?? null };
}

const totalOf = (usage: ModelUsage) => usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;

/** What a session's cost holds beyond its readings, per model: usage recorded before sessions kept readings. */
function unaccountedUsage(cost: ModelUsage[], readings: ModelUsage[]): ModelUsage[] {
  const read = new TokensPerModel();
  read.add(readings);
  const byModel = new Map(read.rows().map((row) => [row.model, row]));
  return cost
    .map((usage) => {
      const { input, output, cacheRead, cacheWrite } = byModel.get(usage.model) ?? noTokens();
      return {
        model: usage.model,
        inputTokens: Math.max(0, usage.inputTokens - input),
        outputTokens: Math.max(0, usage.outputTokens - output),
        cacheReadTokens: Math.max(0, usage.cacheReadTokens - cacheRead),
        cacheWriteTokens: Math.max(0, usage.cacheWriteTokens - cacheWrite),
      };
    })
    .filter((usage) => totalOf(usage) > 0);
}

/** A pull request's lead time and the day that places it in the period. */
type PullRequestLead = PullRequestLeadTime & { day: string };
type ClosedIssue = { id: string; day: string; runs: number; notMeasured: number; outputTokens: number; amounts: HeldAmount[] };
const tokensMeasured = (issue: ClosedIssue) => issue.runs > issue.notMeasured;

/** One measure's rows in a window, each on the day it counts on, and the value any of them give. */
type Headline = { rows: Array<IssueValue & { day: string }>; valueOf: (rows: readonly IssueValue[]) => IntervalValue; notMeasured: number; amount?: HeadlineAmount };
/** A token measure's rows by their amount, each on its day with the amounts of the runs it is made of. */
type HeadlineAmount = Array<{ day: string; issueKey: string; amounts: HeldAmount[] }>;

/** The median amount of the rows, an issue's or a run's, over the runs they are made of. */
const headlineAmount = (rows: HeadlineAmount): AmountValue => ({
  ...medianValue(amountIssueValues(rows.map(({ issueKey, amounts }) => ({ issueKey, amount: taskAmountOf(amounts) })))),
  tally: usageAmountOf(rows.flatMap(({ amounts }) => amounts.map(useOfRun))),
});

const figureChange = (measure: CompareMeasure, before: IntervalValue, after: IntervalValue): MeasureChange =>
  before.tally && after.tally ? amountChange({ ...before, tally: before.tally }, { ...after, tally: after.tally }) : clearChange(measure, before, after);
const DONE_NAMES_SQL = DONE_NAMES.map((name) => `'${name}'`).join(", ");

/**
 * The days of an Insights read, the buckets a chart over time draws them in, `bucketOf` giving the bucket
 * each place, a day or, by the hour, an hour, is in, and the instants worth asking SQL for, a day wider on each side so
 * no offset loses a row; the rows are then kept by their place, which each holds as its `day`. `keeps` tells whether the intents chosen keep a row.
 */
type InsightWindow = { granularity: Granularity; days: string[]; buckets: TimeBucket[]; bucketOf: Map<string, number>; since: string; until: string; tzOffset: number; filters: InsightFilters; keeps: (work: WorkRef) => boolean; models: ModelList };

/** The place of `instant` in the window, null when it is outside it. */
function placeIn(window: InsightWindow, instant: string): string | null {
  const place = placeAt(instant, window.tzOffset, window.granularity);
  return place !== null && window.bucketOf.has(place) ? place : null;
}

const isInWindow = (window: InsightWindow, instant: string): boolean => placeIn(window, instant) !== null;

const mostHeldFirst = (options: Iterable<InsightFilterOption>): InsightFilterOption[] =>
  [...options].sort((a, b) => b.runs + b.sessions - a.runs - a.sessions || (a.value === null ? 1 : b.value === null ? -1 : a.value.localeCompare(b.value)));

const promptTokens = (tokens: Tokens) => tokens.input + tokens.cacheRead + tokens.cacheWrite;

/** The share of the prompt read from cache; null when the prompt had no tokens to share. */
function cacheHitShare(tokens: Tokens): number | null {
  const prompt = promptTokens(tokens);
  return prompt === 0 ? null : tokens.cacheRead / prompt;
}

/** Each tool a run called and how often; null when its tools were not measured. */
function toolUseOf(run: Row): Array<[tool: string, calls: number]> | null {
  const tools = parseJson(run.tools, null) as Record<string, ToolUse> | null;
  return tools === null || typeof tools !== "object" ? null : Object.entries(tools).map(([tool, use]) => [tool, use.calls ?? 0]);
}

const CHECK_FAILED = "failed";
const CHECK_NOT_RUN = "not_run";
const GATE_DENIED = "deny";
const GATE_PENDING = "pending";

/** Why a task that had ended, or was in review, went back to work. */
const REWORK_CAUSES = ["reopened", "failed_check", "review_comment", "human_feedback", "pull_request_fix", "review_failed", "rebase_conflict", "rebase_checks_failed"] as const satisfies readonly ReworkCause[];

const rateOf = (count: number, total: number): ReworkRate => ({ count, total, interval: wilsonInterval(count, total) });
/** `recorded` says whether the record holds anything of the kind it counts: without it, a zero was never measured. */
const recordedRateOf = (count: number, total: number, recorded: boolean): RecordedRate => (count > 0 || total === 0 || recorded ? rateOf(count, total) : { count: null, total, interval: null });

/** A check run that is its task's first. */
const FIRST_CHECK_RUN = "NOT EXISTS (SELECT 1 FROM check_runs e WHERE e.task_id = c.task_id AND (e.started_at < c.started_at OR (e.started_at = c.started_at AND e.id < c.id)))";
/** What a review is bound by: itself when it judged a whole branch, else the task it judged. */
const REVIEW_WORK = "CASE WHEN v.feature_id IS NOT NULL THEN v.id ELSE v.task_id END";
/** What a run is bound by: its task, else what its review judged, else itself. */
const RUN_WORK = `COALESCE(r.task_id, ${REVIEW_WORK}, r.id)`;
const titleOf = ({ title, url }: Pick<BoundPullRequest, "title" | "url">) => title ?? url;

type JudgedThing = ReviewedThing & { firstPassed: boolean };
const thingKey = (kind: ReviewedThing["kind"], id: string) => `${kind}:${id}`;

/** What `reviews`, oldest first, judged, each with its reviews until the first pass; a review of nothing named, or with no verdict, is not measured, one of a whole branch in no pull request yet is counted apart, and a panel report is no review here. */
function reviewedThingsOf(reviews: readonly Row[], works: WorkBindings): { things: Map<string, JudgedThing>; notMeasured: number; notInPullRequest: number } {
  const things = new Map<string, JudgedThing>();
  let notMeasured = 0;
  let notInPullRequest = 0;
  for (const review of reviews) {
    const verdict = review.verdict;
    if (verdict === PANEL_REPORT) continue;
    const kind = review.feature_id !== null ? "pull_request" : review.task_id !== null ? "task" : null;
    if (kind === null || (verdict !== VERDICT_PASS && verdict !== VERDICT_FAIL)) {
      notMeasured += 1;
      continue;
    }
    const pullRequest = kind === "task" ? null : works.pullRequestOf(review.bound_work);
    if (kind === "pull_request" && pullRequest === null) {
      notInPullRequest += 1;
      continue;
    }
    const id = pullRequest?.id ?? String(review.task_id);
    let thing = things.get(thingKey(kind, id));
    if (thing === undefined) {
      const name = pullRequest === null ? String(review.task_title ?? id) : titleOf(pullRequest);
      things.set(thingKey(kind, id), (thing = { kind, id, name, url: pullRequest?.url ?? null, attempts: 0, passed: false, firstPassed: verdict === VERDICT_PASS }));
    }
    if (thing.passed) continue;
    thing.attempts += 1;
    thing.passed = verdict === VERDICT_PASS;
  }
  return { things, notMeasured, notInPullRequest };
}

const commandsOf = (check: Row) => parseJson(check.commands, []) as CheckCommand[];

/** The repo a gate decision's event names, as a push does; null for an event that names none or is no JSON. */
const GATE_EVENT_REPO = "CASE WHEN json_valid(g.event) THEN json_extract(g.event, '$.repo') END";

/** The gate that made a decision: its event's type, or the event's own text when it is no JSON, as an older one is. */
function gateOf(event: string): string {
  const parsed = parseJson(event, null) as { type?: unknown } | null;
  return typeof parsed?.type === "string" ? parsed.type : event;
}

const firstLine = (text: string) => text.trim().split("\n", 1)[0]!;
/** The states of a feature branch with no pull request open: at work, or approved for a local merge. */
const FEATURE_BEFORE_PULL_REQUEST = ["open", "approved"];
/** The states a task's event sets when its work starts, by today's name or an older one. */
const STARTED_NAMES: readonly string[] = [IN_PROGRESS, ...Object.entries(RENAMED_STATES.task).flatMap(([old, now]) => (now === IN_PROGRESS ? [old] : []))];

/** The task states an event sets when a run of work on it closes, by today's names and the names older events used. */
const CLOSING_STATES: readonly string[] = ["in_review", "approved", DONE, "failed"];
const CLOSED_NAMES = [...CLOSING_STATES, ...Object.entries(RENAMED_STATES.task).flatMap(([old, now]) => (CLOSING_STATES.includes(now) ? [old] : []))];

/** When the record first held `record` as merged. */
const mergeLearnedAt = (record: string) => `(SELECT min(e.at) FROM events e WHERE e.record_id = ${record} AND json_extract(e.data, '$.state') = 'merged')`;
/** Whether a pull request is one of recorded work: tmb linked it, or a task belongs to it. */
const holdsWork = (pullRequest: Row, works: WorkBindings) => pullRequest.link_source === "tmb" || works.tasksOf.has(String(pullRequest.id));
/** Whether the row of a pull request was written as it opened, by whoever had an older tmb open it, and not by the syncer or an upgrade that found it later. */
const openedByTmb = (pullRequest: Row) => (parseJson(pullRequest.created_by, null) as Actor | null)?.kind !== "tmb";

const REVIEW_FROM = "FROM reviews v LEFT JOIN features f ON f.id = v.feature_id LEFT JOIN tasks vt ON vt.id = v.task_id";
/** The verdicts on a whole branch, each once however often a rebase carried it. */
const WHOLE_BRANCH_REVIEWS = ["v.feature_id IS NOT NULL", "v.carried_from IS NULL", `v.verdict IN ('${VERDICT_PASS}', '${VERDICT_FAIL}')`];
const REVIEW_IN_REPO = `COALESCE(vt.repo_id, f.repo_id) = ${CHOSEN_ID}`;

/** The label the engine marks an issue that needs triage with; its unit test holds it to the engine's own. */
export { TRIAGE_LABEL };

/** The Insights page's reads. */
export class InsightQueries {
  constructor(
    private readonly reader: RecordReader,
    private readonly work: WorkReader,
  ) {}

  /** Today, as YYYY-MM-DD, at `tzOffset` minutes east of UTC. */
  today(tzOffset: number): string {
    return dayAt(new Date(this.reader.now()).toISOString(), tzOffset)!;
  }

  /** The first day at `tzOffset` that any Insights read buckets a row on, null for an empty record. */
  private firstDay(tzOffset: number): string | null {
    const first = this.reader.db
      .query("SELECT min(at) AS at FROM (SELECT min(started_at) AS at FROM runs UNION ALL SELECT min(created_at) FROM reviews UNION ALL SELECT min(started_at) FROM check_runs UNION ALL SELECT min(started_at) FROM sessions UNION ALL SELECT min(at) FROM events)")
      .get() as { at: string | null } | null;
    return typeof first?.at === "string" ? dayAt(first.at, tzOffset) : null;
  }

  /** The period's days at the scope's offset; All Time starts on the record's first day, or on `to` when that is later. A read of several periods takes the list of models once and hands it to each. */
  private insightWindow(scope: InsightScope, models = this.reader.modelList()): InsightWindow {
    const { period, tzOffset } = scope;
    const first = period.from ?? this.firstDay(tzOffset) ?? period.to;
    const days = daysBetween(first < period.to ? first : period.to, period.to);
    const startOf = (day: string) => Date.parse(`${day}T00:00:00.000Z`) - tzOffset * MINUTE_MS;
    const since = new Date(startOf(days[0]!) - DAY_MS).toISOString();
    const until = new Date(startOf(addDays(period.to, 1)) + DAY_MS).toISOString();
    const granularity = scope.granularity ?? defaultGranularity(days.length);
    const buckets = timeBuckets(days, granularity);
    const bucketOf = new Map(buckets.flatMap((bucket, i) => (granularity === "hour" ? [bucket.from] : daysBetween(bucket.from, bucket.to)).map((place) => [place, i] as const)));
    return { granularity, days, buckets, bucketOf, since, until, tzOffset, filters: scope.filters, keeps: intentFilter(this.reader.db, scope.filters.intent), models };
  }

  /** The rows of `select` whose `at` column falls in the window, each with its place there. */
  private inWindow(window: InsightWindow, repo: string | undefined, select: string, inRepo: RepoCondition, at: string, conditions: string[] = []): Array<Row & { day: string }> {
    return this.reader.allIn(repo, select, inRepo, [`${at} >= ?`, `${at} < ?`, ...conditions], "", window.since, window.until).flatMap((row) => {
      const day = placeIn(window, String(row.at));
      return day === null ? [] : [{ ...row, day }];
    });
  }

  /** The window's runs with `columns`, those the filters keep but `except`'s. */
  private runsInWindow(window: InsightWindow, repo: string | undefined, columns: string, except?: InsightDimension): Array<Row & { day: string }> {
    return this.inWindow(window, repo, `SELECT r.started_at AS at, ${columns}, ${INTENT_ISSUE}, ${dimensionColumns("r")}${RUN_FROM}`, RUN_IN_REPO, "r.started_at").filter(
      (run) => passesFilters(this.reader.dimensionsOf(run, window.models), window.filters, except) && window.keeps({ issue: run.intent_issue_id }),
    );
  }

  /** The window's check runs with `columns`, those of the tasks the intents chosen keep. */
  private checksInWindow(window: InsightWindow, repo: string | undefined, columns: string, conditions: string[] = []): Array<Row & { day: string }> {
    return this.inWindow(window, repo, `SELECT c.started_at AS at, ${columns}, t.issue_id AS intent_issue_id FROM check_runs c JOIN tasks t ON t.id = c.task_id`, TASK_IN_REPO, "c.started_at", conditions).filter((check) => window.keeps({ issue: check.intent_issue_id }));
  }

  /** The window's reviews with `columns`, those whose reviewer run the filters keep, by the intents of what each judged; one a rebase carried to a new commit is left out. */
  private reviewsInWindow(window: InsightWindow, repo: string | undefined, columns: string, conditions: string[] = []): Array<Row & { day: string }> {
    const select = `SELECT v.created_at AS at, ${columns}, v.feature_id AS intent_feature_id, vt.issue_id AS intent_issue_id, ${dimensionColumns("vr")} ${REVIEW_FROM} LEFT JOIN runs vr ON vr.id = v.run_id`;
    return this.inWindow(window, repo, select, REVIEW_IN_REPO, "v.created_at", ["v.carried_from IS NULL", ...conditions]).filter(
      (review) => passesFilters(this.reader.dimensionsOf(review, window.models), window.filters) && window.keeps({ issue: review.intent_issue_id, feature: review.intent_feature_id }),
    );
  }

  /**
   * The main sessions the window's filters keep, each with the usage of the chosen models on the
   * window's days: what each reading added, on the day it was observed, and what no reading accounts
   * for, on the session's start day. A session with no usage at all is not measured, on its start day.
   * None with a repo, an effort or an intent chosen: a session names none of them.
   */
  private sessionsInWindow(window: InsightWindow, repo: string | undefined): SessionUsage[] {
    const { filters } = window;
    if (repo !== undefined || filters.effort.length > 0) return [];
    const rows = this.reader.all(SESSION_USAGE_SQL, window.since, window.until);
    const recorded = new Map<string, { host: string; role: string; vendor: string | null; billing: string; startedAt: string; cost: ModelUsage[] | null; amount: BilledAmount | null; readings: Array<{ at: string; cost: ModelUsage[] }> }>();
    for (const row of rows) {
      const id = String(row.id);
      let session = recorded.get(id);
      if (session === undefined) recorded.set(id, (session = { host: String(row.host), role: String(row.role), vendor: servedBy(row as VendorSource, this.reader.subscriptionVendors), billing: billedName(billedOf(row as BillingSource)), startedAt: String(row.started_at), cost: measuredCost(row), amount: storedAmount(row), readings: [] }));
      const added = measuredCost({ cost: row.delta });
      if (added !== null && typeof row.at === "string") session.readings.push({ at: row.at, cost: added });
    }
    return [...recorded.values()].flatMap(({ host, role, vendor, billing, startedAt, cost, amount, readings }): SessionUsage[] => {
      const keeps = (...models: string[]) => sessionPassesFilters({ role, vendor, billing, models: models.map((id) => window.models.levelsOf(id)) }, filters);
      const chosen = (usage: ModelUsage) => keeps(usage.model);
      const keepsUnnamed = keeps();
      const used: SessionUsage["used"] = [];
      const use = (day: string | null, usage: ModelUsage[]) => {
        if (day !== null && usage.length > 0) used.push({ day, cost: usage });
      };
      for (const reading of readings) use(placeIn(window, reading.at), reading.cost.filter(chosen));
      const startDay = placeIn(window, startedAt);
      use(startDay, unaccountedUsage(cost ?? [], readings.flatMap((reading) => reading.cost)).filter(chosen));
      const usedNone = readings.length === 0 && (cost ?? []).every((usage) => totalOf(usage) === 0);
      const unused = startDay !== null && usedNone && keepsUnnamed;
      if (unused && cost !== null) used.push({ day: startDay, cost: [] });
      if (used.length === 0 && !unused) return [];
      return [{ host, role, vendor, billing, startDay, models: [...new Set(used.flatMap((entry) => entry.cost.map((usage) => usage.model)))].map((id) => window.models.levelsOf(id)), used, amount: amountOnDays(amount, used, window.tzOffset) }];
    });
  }

  /**
   * The values each filter offers: those the period's runs in the repo and its main sessions hold,
   * with how many of each hold them under the other filters, and every chosen value even when none
   * holds it. A session that used no tokens has a role, a vendor, a billing and no model. A choice of vendor, family, model or model ID narrows what the filters after it offer, and a
   * chosen value it excludes is not offered: an effort only when the period's runs under that choice
   * hold others instead, as none at all exclude nothing. A session has no effort, so it offers none.
   */
  insightFilterOptions(scope: InsightScope): InsightFilterOptions {
    const window = this.insightWindow(scope);
    const unfiltered = this.insightWindow({ ...scope, filters: NO_FILTERS }, window.models);
    const intents = workIntents(this.reader.db);
    const runs = this.runsInWindow(unfiltered, scope.repo, "r.id").map((run) => {
      const { intent_issue_id: issue } = run;
      return { values: this.reader.dimensionsOf(run, window.models), intents: intents.of({ issue }), kept: window.keeps({ issue }) };
    });
    const sessions = this.sessionsInWindow(unfiltered, scope.repo).map((session) => ({ session, held: sessionDimensionValues(session) }));
    /** The filters with each value a choice above it excludes left out, filled from the highest down. */
    const standing: InsightFilters = { ...scope.filters };
    const optionsOf = (dimension: InsightDimension): InsightFilterOption[] => {
      const options = new Map<string | null, InsightFilterOption>();
      const optionOf = (value: string | null) => {
        let option = options.get(value);
        if (option === undefined) options.set(value, (option = { value, runs: 0, sessions: 0 }));
        return option;
      };
      const excluded = new Set<string | null>();
      const offered = (values: DimensionValues) => {
        if (offeredUnder(values, dimension, standing)) return true;
        excluded.add(values[dimension]);
        return false;
      };
      for (const { values, kept } of runs) if (offered(values)) optionOf(values[dimension]).runs += kept && passesFilters(values, scope.filters, dimension) ? 1 : 0;
      if (dimension !== "effort") {
        for (const { session, held } of sessions) {
          if (isModelLevel(dimension) && session.models.length === 0) continue;
          const values = new Set(held.filter(offered).map((of) => of[dimension]));
          for (const value of values) {
            const models = session.models.filter((_, i) => held[i]![dimension] === value);
            optionOf(value).sessions += sessionPassesFilters({ ...session, models }, scope.filters, dimension) ? 1 : 0;
          }
        }
      }
      standing[dimension] = scope.filters[dimension].filter((value) => options.has(value) || (!(options.size > 0 && excluded.has(value)) && canStandUnder(value, dimension, standing, window.models)));
      for (const value of standing[dimension]) optionOf(value);
      return mostHeldFirst(options.values());
    };
    /** Every intent of the repo's issues, as it narrows the cards of issues and feature branches too. */
    const intentOptions = (): InsightFilterOption[] => {
      const idsOf = (held: readonly Intent[]) => (held.length === 0 ? [null] : held.map(({ id }) => id));
      const ofIssues = this.reader.allIn(scope.repo, "SELECT i.id FROM issues i", ISSUE_IN_REPO, [], "").flatMap((issue) => idsOf(intents.of({ issue: issue.id })));
      const ofRuns = runs.filter((run) => passesFilters(run.values, scope.filters)).flatMap((run) => idsOf(run.intents));
      const withSessions = sessions.filter(({ session }) => sessionPassesFilters(session, scope.filters, "intent")).length;
      return mostHeldFirst([...new Set([null, ...ofIssues, ...ofRuns, ...scope.filters.intent])].map((value) => ({ value, runs: ofRuns.filter((id) => id === value).length, sessions: value === null ? withSessions : 0 })));
    };
    return { granularity: window.granularity, role: optionsOf("role"), vendor: optionsOf("vendor"), family: optionsOf("family"), model: optionsOf("model"), model_id: optionsOf("model_id"), effort: optionsOf("effort"), billing: optionsOf("billing"), intent: intentOptions(), intents: intents.all };
  }

  /** The slot of every token series, and of every role, the record holds in the scope's repo, whatever the period and filters. */
  private tokenSlots({ tzOffset, repo }: InsightScope, models: ModelList): { series: Map<string, number>; roles: Map<string, number> } {
    const window = this.insightWindow({ period: { from: null, to: this.today(tzOffset) }, filters: NO_FILTERS, tzOffset, repo }, models);
    const runs = this.runsInWindow(window, repo, "r.cost, r.usage_source");
    const sessions = this.sessionsInWindow(window, repo);
    const ofRuns = runs.flatMap((run) => (measuredCost(run) ?? []).map((usage) => runSeries(usage.model)));
    const ofSessions = sessions.flatMap(({ role, models }) => models.map(({ model_id }) => sessionSeries(role, model_id)));
    return { series: slotsOf([...ofRuns, ...ofSessions]), roles: slotsOf([...runs.map((run) => this.reader.dimensionsOf(run, models).role!), ...sessions.map((session) => session.role)]) };
  }

  /**
   * Tokens per model in each bucket of the period, over the measured runs and main sessions the filters
   * keep: a run's in the bucket it started in, a session's in each bucket its usage was observed in. A
   * session counts in every bucket it used tokens in, and once in the totals.
   */
  insightTokens(scope: InsightScope): InsightTokens {
    const window = this.insightWindow(scope);
    const held = window.buckets.map((bucket) => ({ bucket, runs: 0, notMeasured: 0, sessions: 0, sessionsNotMeasured: 0, toolUses: { calls: 0, runs: 0, notMeasured: 0 }, ofRuns: new CountedTokens(), ofSessions: new Map<string, CountedTokens>(), uses: [] as RoleUse[], amounts: [] as AmountUse[] }));
    const heldOn = (day: string) => held[window.bucketOf.get(day)!]!;
    for (const run of this.runsInWindow(window, scope.repo, "r.cost, r.usage_source, r.amount, r.billing, r.tool_calls")) {
      const into = heldOn(run.day);
      if (typeof run.tool_calls === "number") {
        into.toolUses.runs += 1;
        into.toolUses.calls += run.tool_calls;
      } else into.toolUses.notMeasured += 1;
      const cost = measuredCost(run);
      const stored = storedAmount(run);
      const use = useOfRun(heldAmountOf(stored));
      into.amounts.push(use);
      into[cost === null ? "notMeasured" : "runs"] += 1;
      if (cost === null) continue;
      into.ofRuns.add(cost, null, (model) => heldAmountOf(stored, (part) => part.model === model));
      into.uses.push({ ...use, role: this.reader.dimensionsOf(run, window.models).role!, outputTokens: tokensOf(cost)!.output });
    }
    const sessions = this.sessionsInWindow(window, scope.repo);
    for (const [i, session] of sessions.entries()) {
      if (session.used.length === 0) {
        heldOn(session.startDay!).sessionsNotMeasured += 1;
        heldOn(session.startDay!).amounts.push({ session: i, amount: null });
      }
      const perBucket = new Map<(typeof held)[number], ModelUsage[]>();
      for (const { day, cost } of session.used) perBucket.set(heldOn(day), [...(perBucket.get(heldOn(day)) ?? []), ...cost]);
      for (const [into, cost] of perBucket) {
        into.sessions += 1;
        let ofRole = into.ofSessions.get(session.role);
        if (ofRole === undefined) into.ofSessions.set(session.role, (ofRole = new CountedTokens()));
        const isHere = ({ day }: { day?: string }) => day !== undefined && heldOn(day) === into;
        const use = { session: i, amount: heldAmountOf(session.amount, isHere) };
        ofRole.add(cost, i, (model) => heldAmountOf(session.amount, (part) => part.model === model && isHere(part)));
        into.amounts.push(use);
        into.uses.push({ ...use, role: session.role, outputTokens: tokensOf(cost)!.output });
      }
    }
    const slots = this.tokenSlots(scope, window.models);
    const measuredSessions = sessions.filter((session) => session.used.length > 0).length;
    return {
      granularity: window.granularity,
      minSample: MIN_SAMPLE,
      amount: usageAmountOf(held.flatMap((h) => h.amounts)),
      buckets: held.map(({ bucket, ofRuns, ofSessions, uses, amounts, ...counts }) => ({
        ...bucket,
        ...counts,
        amount: usageAmountOf(amounts),
        models: ofRuns.rows().map(({ users, ...tokens }) => ({ ...tokens, runs: users, slot: slots.series.get(runSeries(tokens.model))! })),
        mainModels: [...ofSessions].flatMap(([role, ofRole]) => ofRole.rows().map(({ users, ...tokens }) => ({ role, ...tokens, sessions: users, slot: slots.series.get(sessionSeries(role, tokens.model))! }))),
        roles: roleTokensOf(uses, slots.roles),
      })),
      roles: roleTokensOf(held.flatMap((h) => h.uses), slots.roles),
      runs: held.reduce((sum, h) => sum + h.runs, 0),
      notMeasured: held.reduce((sum, h) => sum + h.notMeasured, 0),
      sessions: measuredSessions,
      sessionsNotMeasured: sessions.length - measuredSessions,
      sessionsLeftOut: sessionsLeftOut(scope),
    };
  }

  /** Per role, the spread of run duration and tool calls over the runs that have each, and of output tokens and cache-hit share over the runs and main sessions that have each. */
  insightTime(scope: InsightScope): InsightTime {
    type Values = { runs: number[]; sessions: number[] };
    type Measures = { runs: number; sessions: number; timed: TimedRun[]; toolCalls: number[]; outputTokens: Values; cacheHitShare: Values; amounts: AmountUse[] };
    const window = this.insightWindow(scope);
    const byRole = new Map<string, Measures>();
    const measuresOf = (role: string) => {
      let held = byRole.get(role);
      if (held === undefined) byRole.set(role, (held = { runs: 0, sessions: 0, timed: [], toolCalls: [], outputTokens: { runs: [], sessions: [] }, cacheHitShare: { runs: [], sessions: [] }, amounts: [] }));
      return held;
    };
    let notMeasured = 0;
    for (const run of this.runsInWindow(window, scope.repo, "r.id, r.task_id, t.title AS task_title, r.role, r.started_at, r.ended_at, r.tool_calls, r.cost, r.usage_source, r.amount, r.billing")) {
      const held = measuresOf(String(run.role));
      held.runs += 1;
      held.amounts.push(useOfRun(runAmount(run)));
      const duration = durationMs(run.started_at, run.ended_at);
      const tokens = tokensOf(measuredCost(run));
      const share = tokens === null ? null : cacheHitShare(tokens);
      if (duration !== null) {
        held.timed.push({ runId: String(run.id), taskId: run.task_id as string | null, taskTitle: run.task_title as string | null, startedAt: String(run.started_at), durationMs: duration });
      }
      if (typeof run.tool_calls === "number") held.toolCalls.push(run.tool_calls);
      if (tokens !== null) held.outputTokens.runs.push(tokens.output);
      if (share !== null) held.cacheHitShare.runs.push(share);
      if (duration === null || typeof run.tool_calls !== "number" || share === null) notMeasured += 1;
    }
    for (const [i, session] of this.sessionsInWindow(window, scope.repo).entries()) {
      const held = measuresOf(session.role);
      held.sessions += 1;
      held.amounts.push({ session: i, amount: heldAmountOf(session.amount) });
      const tokens = session.used.length === 0 ? null : tokensOf(session.used.flatMap((entry) => entry.cost));
      const share = tokens === null ? null : cacheHitShare(tokens);
      if (tokens !== null) held.outputTokens.sessions.push(tokens.output);
      if (share !== null) held.cacheHitShare.sessions.push(share);
    }
    const tokenSpread = (m: Measures, values: Values): TokenSpread => {
      const all = [...values.runs, ...values.sessions];
      return { ...spreadOf(all, m.runs + m.sessions - all.length), sessions: values.sessions.length, sessionsNotMeasured: m.sessions - values.sessions.length };
    };
    const amountSpread = (m: Measures): WithTally<TokenSpread> => {
      const values = amountValues(m.amounts.map((use) => use.amount));
      const valuesOf = (sessions: boolean) => values.filter((value, i): value is number => value !== null && (m.amounts[i]!.session !== null) === sessions);
      return { ...tokenSpread(m, { runs: valuesOf(false), sessions: valuesOf(true) }), tally: usageAmountOf(m.amounts) };
    };
    const roles = [...byRole].sort(([a], [b]) => a.localeCompare(b)).map(([role, m]) => ({
      role,
      runs: m.runs,
      sessions: m.sessions,
      durationMs: durationSpreadOf(m.timed, m.runs - m.timed.length),
      toolCalls: spreadOf(m.toolCalls, m.runs - m.toolCalls.length),
      outputTokens: tokenSpread(m, m.outputTokens),
      amount: amountSpread(m),
      cacheHitShare: tokenSpread(m, m.cacheHitShare),
    }));
    return { minSample: MIN_SAMPLE, sessionsLeftOut: sessionsLeftOut(scope), amount: usageAmountOf([...byRole.values()].flatMap((m) => m.amounts)), roles, notMeasured };
  }

  /**
   * First-pass rate, check pass rate, verdict mix and review attempts until the first pass. A review a
   * rebase carried to a new commit is no new attempt; a review that names no work,
   * and a check run with no result, are not measured. The filters keep the reviews whose reviewer
   * run they keep; a check run names no run, so the check pass rate takes only the intent.
   */
  private reviewQuality(scope: InsightScope, works: WorkBindings): ReviewQuality {
    const window = this.insightWindow(scope);
    const reviews = this.reviewsInWindow(window, scope.repo, `v.id, v.verdict, v.feature_id, v.task_id, ${REVIEW_WORK} AS bound_work, vt.title AS task_title`).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const verdicts = { pass: 0, fail: 0 };
    for (const { verdict } of reviews) {
      if (verdict === VERDICT_PASS) verdicts.pass += 1;
      else if (verdict === VERDICT_FAIL) verdicts.fail += 1;
    }
    const { things, notMeasured, notInPullRequest } = reviewedThingsOf(reviews, works);
    const checks = this.checksInWindow(window, scope.repo, "c.result");
    const withResult = checks.filter((c) => c.result !== null);
    const checksPassed = withResult.filter((c) => c.result === CHECK_PASSED).length;
    const attempts = [...things.values()];
    const passedFirst = attempts.filter((t) => t.firstPassed).length;
    return {
      minSample: MIN_SAMPLE,
      notInPullRequest,
      firstPassRate: attempts.length === 0 ? null : passedFirst / attempts.length,
      reviewed: attempts.length,
      passedFirst,
      checkPassRate: withResult.length === 0 ? null : checksPassed / withResult.length,
      checkRuns: withResult.length,
      checksPassed,
      verdicts,
      attempts: attempts.map(({ firstPassed: _, ...thing }) => thing),
      notMeasured: notMeasured + checks.length - withResult.length,
    };
  }

  /** How often work passes first time and where it fails, each figure over the period's rows. */
  insightQuality(scope: InsightScope): InsightQuality {
    const window = this.insightWindow(scope);
    const works = this.work.workBindings();
    const reviews = this.reviewQuality(scope, works);
    const firstChecks = this.firstChecks(window, scope.repo);
    return {
      ...reviews,
      intervals: {
        firstChecks: wilsonInterval(firstChecks.passed, firstChecks.tasks),
        firstPass: wilsonInterval(reviews.passedFirst, reviews.reviewed),
        checkPass: wilsonInterval(reviews.checksPassed, reviews.checkRuns),
        reviewsPassed: wilsonInterval(reviews.verdicts.pass, reviews.verdicts.pass + reviews.verdicts.fail),
      },
      rework: this.rework(window, scope.repo, works),
      remoteFailures: this.remoteFailures(window, scope.repo, works),
      taskRuns: this.taskRuns(window, scope.repo),
      rerunTasks: this.rerunTasks(window, scope.repo),
      reviewFailures: this.reviewFailures(window, scope.repo, works),
      firstChecks,
      failingChecks: this.failingChecks(window, scope.repo),
      expensiveTasks: this.expensiveTasks(window, scope.repo),
      stoppedRuns: this.stoppedRuns(window, scope.repo),
      gateRefusals: this.gateRefusals(window, scope.repo),
    };
  }

  /** Each task once, in the period its first check run started in. A first check run with no result, or whose commands did not run, is not measured. */
  private firstChecks(window: InsightWindow, repo: string | undefined): FirstChecks {
    const counts: FirstChecks = { tasks: 0, passed: 0, failedWork: 0, failedSetup: 0, notMeasured: 0 };
    for (const check of this.checksInWindow(window, repo, "c.result, c.commands", [FIRST_CHECK_RUN])) {
      if (check.result !== CHECK_PASSED && check.result !== CHECK_FAILED) {
        counts.notMeasured += 1;
        continue;
      }
      counts.tasks += 1;
      if (check.result === CHECK_PASSED) counts.passed += 1;
      else if (isSetupFailure(commandsOf(check).filter((c) => c.status === CHECK_FAILED).map((c) => c.outputTail ?? ""))) counts.failedSetup += 1;
      else counts.failedWork += 1;
    }
    return counts;
  }

  private failingChecks(window: InsightWindow, repo: string | undefined): FailingChecks {
    const byCommand = new Map<string, { command: string; runs: number; failed: number }>();
    let notRun = 0;
    for (const check of this.checksInWindow(window, repo, "c.commands")) {
      for (const { command, status } of commandsOf(check)) {
        if (status === CHECK_NOT_RUN) {
          notRun += 1;
          continue;
        }
        let held = byCommand.get(command);
        if (held === undefined) byCommand.set(command, (held = { command, runs: 0, failed: 0 }));
        held.runs += 1;
        if (status === CHECK_FAILED) held.failed += 1;
      }
    }
    const commands = [...byCommand.values()].map((c) => ({ ...c, failRate: c.failed / c.runs })).sort((a, b) => b.failed - a.failed || b.runs - a.runs || a.command.localeCompare(b.command));
    return { commands: listed(commands), runs: commands.reduce((sum, c) => sum + c.runs, 0), failed: commands.reduce((sum, c) => sum + c.failed, 0), notRun };
  }

  private expensiveTasks(window: InsightWindow, repo: string | undefined): ExpensiveTasks {
    const byTask = new Map<string, Omit<ExpensiveTask, "amount"> & { amounts: AmountUse[] }>();
    let notMeasured = 0;
    let withoutTask = 0;
    for (const run of this.runsInWindow(window, repo, "r.task_id, t.title AS task_title, r.cost, r.usage_source, r.amount, r.billing")) {
      if (run.task_id === null) {
        withoutTask += 1;
        continue;
      }
      const id = String(run.task_id);
      let held = byTask.get(id);
      if (held === undefined) byTask.set(id, (held = { id, title: String(run.task_title), outputTokens: 0, runs: 0, notMeasured: 0, amounts: [] }));
      held.runs += 1;
      held.amounts.push(useOfRun(runAmount(run)));
      const tokens = tokensOf(measuredCost(run));
      if (tokens === null) {
        held.notMeasured += 1;
        notMeasured += 1;
      } else held.outputTokens += tokens.output;
    }
    const tasks = [...byTask.values()].map(({ amounts, ...task }): ExpensiveTask => ({ ...task, amount: usageAmountOf(amounts) }));
    const measured = tasks.filter((task) => task.runs > task.notMeasured).sort((a, b) => b.outputTokens - a.outputTokens || a.id.localeCompare(b.id));
    const lowOf = (task: ExpensiveTask) => task.amount.totals[0]!.low;
    const byAmount = tasks.filter((task) => isPriced(task.amount)).sort((a, b) => lowOf(b) - lowOf(a) || a.id.localeCompare(b.id));
    return { amount: usageAmountOf([...byTask.values()].flatMap((task) => task.amounts)), tasks: listed(measured), byAmount: listed(byAmount), measuredTasks: measured.length, notMeasured, withoutTask };
  }

  /** Whether each checked task's first check run passed; a task whose first one has no result is in none. */
  private firstCheckPassed(repo: string | undefined): Map<string, boolean> {
    const checks = this.reader.allIn(repo, "SELECT c.task_id, c.result FROM check_runs c JOIN tasks t ON t.id = c.task_id", TASK_IN_REPO, [FIRST_CHECK_RUN, `c.result IN ('${CHECK_PASSED}', '${CHECK_FAILED}')`], "");
    return new Map(checks.map((check) => [String(check.task_id), check.result === CHECK_PASSED]));
  }

  /** Every move of a task back to work, with why; a task newly started to fix something was never at work before, so its start is none. */
  private reworkMoves(repo: string | undefined): Array<{ taskId: string; issueId: string; cause: ReworkCause; at: string }> {
    const cause = "json_extract(e.data, '$.cause')";
    return this.reader.allIn(repo, `SELECT e.record_id AS task_id, t.issue_id, ${cause} AS cause, e.at FROM events e JOIN tasks t ON t.id = e.record_id`, TASK_IN_REPO, ["e.record_kind = 'task'", "e.type <> 'created'", `${cause} IN (${REWORK_CAUSES.map((name) => `'${name}'`).join(", ")})`], "ORDER BY e.id").map((move) => ({
      taskId: String(move.task_id),
      issueId: String(move.issue_id),
      cause: move.cause as ReworkCause,
      at: String(move.at),
    }));
  }

  /** How the period's tasks and pull requests held up. Neither holds one role, model or effort, so of the filters this read takes only the intent. */
  private rework(window: InsightWindow, repo: string | undefined, works: WorkBindings): Rework {
    const inPeriod = (at: unknown) => isInWindow(window, String(at));
    const moves = this.reworkMoves(repo);
    const reopened = new Set(moves.map((move) => move.taskId));
    const reopeningRecorded = moves.some((move) => inPeriod(move.at));

    const passedFirst = this.firstCheckPassed(repo);
    const checked = this.checksInWindow(window, repo, "c.task_id", [FIRST_CHECK_RUN]).map((check) => String(check.task_id));
    const tasks = checked.filter((id) => passedFirst.has(id));

    const reviews = this.reader.allIn(repo, `SELECT v.created_at, v.verdict, v.feature_id, ${REVIEW_WORK} AS bound_work ${REVIEW_FROM}`, REVIEW_IN_REPO, WHOLE_BRANCH_REVIEWS, "ORDER BY v.id").filter((review) => window.keeps({ feature: review.feature_id }));
    const byPullRequest = Map.groupBy(reviews, (review) => works.pullRequestOf(review.bound_work)?.id ?? null);
    const notInPullRequest = (byPullRequest.get(null) ?? []).filter((review) => inPeriod(review.created_at)).length;
    const pullRequests = [...byPullRequest].filter(([id, held]) => id !== null && inPeriod(held[0]!.created_at));
    const pullRequestsReopened = pullRequests.filter(([id]) => works.tasksOf.get(id)?.some((task) => reopened.has(task.id)));

    const movesInPeriod = moves.filter((move) => inPeriod(move.at) && window.keeps({ issue: move.issueId }));
    return {
      tasks: {
        passedFirst: rateOf(tasks.filter((id) => passedFirst.get(id)).length, tasks.length),
        reopened: recordedRateOf(checked.filter((id) => reopened.has(id)).length, checked.length, reopeningRecorded),
      },
      pullRequests: {
        passedFirst: rateOf(pullRequests.filter(([, held]) => held[0]!.verdict === VERDICT_PASS).length, pullRequests.length),
        reopened: recordedRateOf(pullRequestsReopened.length, pullRequests.length, reopeningRecorded),
      },
      notInPullRequest,
      causes: [...Map.groupBy(movesInPeriod, (move) => move.cause)].map(([cause, held]) => ({ cause, count: held.length })).sort((a, b) => b.count - a.count || a.cause.localeCompare(b.cause)),
      tasksReopened: new Set(movesInPeriod.map((move) => move.taskId)).size,
    };
  }

  /** A failure counts in the period its check ended in, or was recorded in when the remote names no time. */
  private remoteFailures(window: InsightWindow, repo: string | undefined, works: WorkBindings): RemoteFailures {
    const checks = failedRemoteChecks(this.reader.store, { repoId: this.reader.repoIdOf(repo) });
    // One tied to no pull request belongs to no work.
    const isKept = ({ pull_requests: held }: FailedRemoteCheck) => (held.length === 0 ? window.keeps({}) : held.some(({ id }) => window.keeps({ pullRequest: id })));
    const failed = checks.filter((check) => isInWindow(window, check.ended_at ?? check.recorded_at) && isKept(check));
    const escaped = (checks: FailedRemoteCheck[]) => checks.filter((check) => check.escaped_review).length;
    const remotelyChecked = this.remotelyChecked();
    const recorded = (held: ReadonlyArray<BoundPullRequest | null>) => failed.length > 0 || held.some((pullRequest) => pullRequest !== null && remotelyChecked.has(pullRequest.id));
    return {
      pullRequestReviews: this.pullRequestReviewsPassed(window, repo, checks, works, recorded),
      passedReview: rateOf(escaped(failed), failed.length),
      endings: [...Map.groupBy(failed, shownEnding)].map(([ending, held]) => ({ ending, failed: held.length, passedReview: escaped(held) })).sort((a, b) => b.failed - a.failed || String(a.ending).localeCompare(String(b.ending))),
      escapes: this.escapes(failed),
      tasks: this.tasksPastReview(window, repo, checks, works, recorded),
    };
  }

  /** The pull requests whose remote checks ended, as the record holds it. */
  private remotelyChecked(): ReadonlySet<string> {
    const checked = this.reader.all("SELECT p.id FROM pull_requests p WHERE p.checks NOT IN ('pending', 'expected') OR EXISTS (SELECT 1 FROM failed_checks c WHERE c.pull_request_id = p.id) OR EXISTS (SELECT 1 FROM failed_check_pull_requests tie WHERE tie.pull_request_id = p.id)");
    return new Set(checked.map(({ id }) => String(id)));
  }

  private pullRequestReviewsPassed(window: InsightWindow, repo: string | undefined, checks: FailedRemoteCheck[], works: WorkBindings, recorded: (held: ReadonlyArray<BoundPullRequest | null>) => boolean): PullRequestReviewsPassed {
    const passed = this.inWindow(window, repo, `SELECT v.created_at AS at, v.feature_id, v.commit_sha, ${REVIEW_WORK} AS bound_work ${REVIEW_FROM}`, REVIEW_IN_REPO, "v.created_at", [...WHOLE_BRANCH_REVIEWS, `v.verdict = '${VERDICT_PASS}'`]).filter((review) =>
      window.keeps({ feature: review.feature_id }),
    );
    const failuresOn = Map.groupBy(checks.flatMap((check) => check.pull_requests.map((held) => ({ id: check.id, on: JSON.stringify([held.id, held.head_commit]) }))), ({ on }) => on);
    const reviews = passed.flatMap((review) => {
      const pullRequest = works.pullRequestOf(review.bound_work);
      return pullRequest === null ? [] : [{ at: Date.parse(String(review.at)), pullRequest, failures: failuresOn.get(JSON.stringify([pullRequest.id, review.commit_sha])) ?? [] }];
    });
    const escapedAt = new Map(checks.filter((check) => check.escaped_review).map((check) => [check.id, Date.parse(check.ended_at ?? check.recorded_at)]));
    const failed = reviews.filter((review) => review.failures.length > 0);
    const failedAfter = failed.filter((review) => review.failures.some(({ id }) => (escapedAt.get(id) ?? Number.NEGATIVE_INFINITY) >= review.at));
    const measured = recorded(reviews.map((review) => review.pullRequest));
    const pullRequestsOf = (held: typeof reviews) => new Set(held.map((review) => review.pullRequest.id)).size;
    return {
      failed: recordedRateOf(failed.length, reviews.length, measured),
      pullRequests: pullRequestsOf(reviews),
      pullRequestsFailed: pullRequestsOf(failed),
      failedAfter: recordedRateOf(failedAfter.length, reviews.length, measured),
      pullRequestsFailedAfter: pullRequestsOf(failedAfter),
      notInPullRequest: passed.length - reviews.length,
    };
  }

  private escapes(failed: FailedRemoteCheck[]): EscapedPullRequest[] {
    const pullRequests = new Map(this.reader.all("SELECT p.id, p.url, COALESCE(p.title, p.url) AS name FROM pull_requests p").map((p) => [String(p.id), { url: String(p.url), name: String(p.name) }]));
    const passed = failed.flatMap((check) => check.passed_reviews.map((review) => ({ ...check, reviewed: review.pull_request_id, reviewedAt: review.at })));
    return [...Map.groupBy(passed, (check) => check.reviewed)].map(([id, checks]) => ({
      id,
      ...pullRequests.get(id)!,
      verdict: VERDICT_PASS,
      reviewedAt: checks.map((check) => check.reviewedAt).sort().at(-1)!,
      checks: checks.map((check) => ({ id: check.id, name: check.name, url: check.url })),
    }));
  }

  private tasksPastReview(window: InsightWindow, repo: string | undefined, checks: FailedRemoteCheck[], works: WorkBindings, recorded: (held: ReadonlyArray<BoundPullRequest | null>) => boolean): TasksPastReview {
    const ofReview = (taskId: string, alone: boolean, id: string, verdict: string, at: string) => ({
      taskId,
      alone,
      id,
      at: Date.parse(at),
      passed: verdict === VERDICT_PASS,
      passedInPeriod: verdict === VERDICT_PASS && isInWindow(window, at),
    });
    const tasksHere = new Set(this.reader.allIn(repo, "SELECT t.id, t.issue_id FROM tasks t", TASK_IN_REPO, [], "").filter((task) => window.keeps({ issue: task.issue_id })).map((task) => String(task.id)));
    const reviews = [
      ...this.reader.allIn(repo, "SELECT v.id, v.task_id, v.verdict, v.created_at FROM reviews v JOIN tasks t ON t.id = v.task_id", TASK_IN_REPO, ["v.carried_from IS NULL", `v.verdict IN ('${VERDICT_PASS}', '${VERDICT_FAIL}')`], "").filter((review) => tasksHere.has(String(review.task_id))).map((review) =>
        ofReview(String(review.task_id), true, String(review.id), String(review.verdict), String(review.created_at)),
      ),
      ...tasksOfBranchReviews(this.reader.store)
        .filter(({ review }) => review.carriedFrom === null && [VERDICT_PASS, VERDICT_FAIL].includes(review.verdict))
        .flatMap(({ review, tasks }) => tasks.filter((task) => tasksHere.has(task.id)).map((task) => ofReview(task.id, false, review.id, review.verdict, review.createdAt))),
    ].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const failures = Map.groupBy(
      [
        ...checks.flatMap((check) => check.may_come_from.map(({ id }) => ({ taskId: id, at: Date.parse(check.ended_at ?? check.recorded_at) }))),
        ...this.reworkMoves(repo).filter((move) => move.cause === "failed_check").map((move) => ({ taskId: move.taskId, at: Date.parse(move.at) })),
      ],
      (failure) => failure.taskId,
    );
    const passed = [...Map.groupBy(reviews, (review) => review.taskId)].filter(([, held]) => held.some((review) => review.passedInPeriod));
    const failedAfter = passed.filter(([id, held]) =>
      failures.get(id)?.some((failure) => {
        const before = held.filter((review) => review.at <= failure.at);
        return before.at(-1)?.passed === true && before.some((review) => review.passedInPeriod);
      }),
    );
    const reviewedAlone = passed.filter(([, held]) => held.some((review) => review.alone && review.passedInPeriod)).length;
    const everPassed = new Set(reviews.filter((review) => review.passed).map((review) => review.taskId));
    const finished = this.inWindow(window, repo, "SELECT e.record_id AS task_id, e.at FROM events e JOIN tasks t ON t.id = e.record_id", TASK_IN_REPO, "e.at", [
      "e.record_kind = 'task'",
      `json_extract(e.data, '$.state') IN (${DONE_NAMES_SQL})`,
    ]);
    return {
      failedAfter: recordedRateOf(failedAfter.length, passed.length, recorded(passed.map(([id]) => works.pullRequestOf(id)))),
      reviewedAlone,
      reviewedTogether: passed.length - reviewedAlone,
      withoutReview: new Set(finished.map((move) => String(move.task_id)).filter((id) => tasksHere.has(id) && !everPassed.has(id))).size,
    };
  }

  private taskRuns(window: InsightWindow, repo: string | undefined): TaskRuns {
    const passedFirst = this.firstCheckPassed(repo);
    const reopened = new Set(this.reworkMoves(repo).map((move) => move.taskId));
    const outcomeOf = (id: string): TaskOutcome => (reopened.has(id) || passedFirst.get(id) === false ? "reworked" : passedFirst.has(id) ? "passed_first" : "not_checked");
    const byTask = Map.groupBy(
      this.runsInWindow(window, repo, "r.task_id, t.title AS task_title, r.cost, r.usage_source, r.amount, r.billing").filter((run) => run.task_id !== null),
      (run) => String(run.task_id),
    );
    const tasks = [...byTask].flatMap(([id, runs]) => {
      const tokens = runs.map((run) => tokensOf(measuredCost(run)));
      if (tokens.includes(null)) return [];
      return [{ id, title: String(runs[0]!.task_title), runs: runs.length, outputTokens: tokens.reduce((sum, held) => sum + held!.output, 0), outcome: outcomeOf(id), amount: usageAmountOf(usesOfRuns(runs)) }];
    });
    return { amount: usageAmountOf(usesOfRuns([...byTask.values()].flat())), tasks: tasks.sort((a, b) => b.outputTokens - a.outputTokens || a.id.localeCompare(b.id)), notMeasured: byTask.size - tasks.length };
  }

  /** Only worker runs count, so this read ignores the role filter. */
  private rerunTasks(window: InsightWindow, repo: string | undefined): RerunTasks {
    const byTask = Map.groupBy(
      this.runsInWindow(window, repo, "r.role, r.task_id, t.title AS task_title", "role").filter((run) => run.role === WORKER && run.task_id !== null),
      (run) => String(run.task_id),
    );
    const rerun = [...byTask]
      .filter(([, runs]) => runs.length > 1)
      .map(([id, runs]) => ({ id, title: String(runs[0]!.task_title), runs: runs.length }))
      .sort((a, b) => b.runs - a.runs || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    return { tasks: listed(rerun, TOP_RERUN_TASKS), rerun: rerun.length, withRuns: byTask.size };
  }

  /** The areas are those the issues of the pull request's tasks are labelled with today. */
  private reviewFailures(window: InsightWindow, repo: string | undefined, works: WorkBindings): ReviewFailures {
    const judged = this.reviewsInWindow(window, repo, `${REVIEW_WORK} AS bound_work, v.verdict, v.findings`, WHOLE_BRANCH_REVIEWS);
    const reviews = judged.flatMap((review) => {
      const pullRequest = works.pullRequestOf(review.bound_work);
      return pullRequest === null ? [] : [{ verdict: review.verdict, findings: review.findings, pullRequestId: pullRequest.id }];
    });
    const failed = reviews.filter((review) => review.verdict === VERDICT_FAIL).map((review) => ({
      pullRequestId: review.pullRequestId,
      findings: (parseJson(review.findings, []) as Array<{ blocking?: unknown } | null>).filter((finding) => finding?.blocking === true).length,
    }));
    const issuesOf = new Map(failed.map(({ pullRequestId }) => [pullRequestId, new Set(works.tasksOf.get(pullRequestId)?.map((task) => task.issue_id))]));
    const labels = Map.groupBy(
      this.reader.all(`SELECT DISTINCT i.id, l.value AS label FROM issues i, json_each(i.labels) l WHERE i.id IN ${LISTED}`, JSON.stringify([...issuesOf.values()].flatMap((issues) => [...issues]))).filter((row) => labelGroupOf(String(row.label)) === DEFAULT_LABEL_GROUP),
      (row) => String(row.id),
    );
    const areasOf = (pullRequestId: string): Array<string | null> => {
      const areas = new Set([...issuesOf.get(pullRequestId)!].flatMap((issue) => labels.get(issue)?.map((row) => String(row.label)) ?? []));
      return areas.size === 0 ? [null] : [...areas];
    };
    const blocked = failed.filter((review) => review.findings > 0).map((review) => ({ ...review, areas: areasOf(review.pullRequestId) }));
    const byArea = Map.groupBy(blocked.flatMap(({ areas, findings }) => areas.map((area) => ({ area, findings }))), (held) => held.area);
    const total = (held: ReadonlyArray<{ findings: number }>) => held.reduce((sum, { findings }) => sum + findings, 0);
    return {
      notInPullRequest: judged.length - reviews.length,
      reviews: reviews.length,
      failed: failed.length,
      findings: total(blocked),
      areas: [...byArea]
        .map(([area, held]) => ({ area, findings: total(held), reviews: held.length }))
        .sort((a, b) => b.findings - a.findings || Number(a.area === null) - Number(b.area === null) || String(a.area).localeCompare(String(b.area))),
      severalAreas: blocked.filter((review) => review.areas.length > 1).length,
      withoutBlocking: failed.length - blocked.length,
    };
  }

  /**
   * Each role's runs by the tmb version they ran on. A task's first check run, and a reviewed pull
   * request's or task's reviews, count once per role, on the role's first run on that work: a worker
   * works on a pull request through its tasks. Both are read over the work's whole life, so a rework
   * after the period, or on a later version, still counts for the version that began the work.
   */
  insightPrompts(scope: InsightScope): InsightPrompts {
    const works = this.work.workBindings();
    const passedFirst = this.firstCheckPassed(scope.repo);
    const { things } = reviewedThingsOf(this.reader.allIn(scope.repo, `SELECT v.verdict, v.feature_id, v.task_id, ${REVIEW_WORK} AS bound_work, vt.title AS task_title ${REVIEW_FROM}`, REVIEW_IN_REPO, ["v.carried_from IS NULL"], "ORDER BY v.id"), works);
    const begun = new Set<string>();
    const begins = (run: Row, key: string) => {
      const work = JSON.stringify([run.role, key]);
      if (begun.has(work)) return false;
      begun.add(work);
      return true;
    };
    const allRuns = this.reader.allIn(scope.repo, `SELECT r.id, r.role, r.started_at, COALESCE(r.task_id, v.task_id) AS worked_task_id, ${RUN_WORK} AS bound_work${RUN_FROM}`, RUN_IN_REPO, [], "ORDER BY r.started_at, r.id");
    const outcomes = new Map(
      allRuns.map((run) => {
        const task = run.worked_task_id === null ? null : thingKey("task", String(run.worked_task_id));
        const boundTo = works.pullRequestOf(run.bound_work);
        const pullRequest = boundTo === null ? null : thingKey("pull_request", boundTo.id);
        const beginsTask = task !== null && begins(run, task);
        const beginsPullRequest = pullRequest !== null && begins(run, pullRequest);
        const thing = (beginsPullRequest ? things.get(pullRequest) : undefined) ?? (beginsTask ? things.get(task) : undefined);
        return [String(run.id), { passedFirst: beginsTask ? (passedFirst.get(String(run.worked_task_id)) ?? null) : null, reviews: thing?.attempts ?? null }] as const;
      }),
    );
    const window = this.insightWindow(scope);
    const runs = this.runsInWindow(window, scope.repo, `r.id, r.host, r.tmb_version, r.started_at, r.ended_at, r.cost, r.usage_source, r.amount, r.billing, ${ISSUE_KEY_COLUMNS}`).map((run): PromptRun => {
      const { role, model_id: model } = this.reader.dimensionsOf(run, window.models);
      return {
        version: (run.tmb_version as string | null) || null,
        role: role!,
        host: (run.host as string | null) || null,
        model,
        issueKey: issueKeyOf(run),
        outputTokens: tokensOf(measuredCost(run))?.output ?? null,
        durationMs: durationMs(run.started_at, run.ended_at),
        amount: runAmount(run),
        ...outcomes.get(String(run.id))!,
      };
    });
    const first = allRuns[0]?.started_at;
    const branchReviews = this.reviewsInWindow(window, scope.repo, `${REVIEW_WORK} AS bound_work`, WHOLE_BRANCH_REVIEWS);
    return {
      minSample: MIN_SAMPLE,
      notInPullRequest: branchReviews.filter((review) => works.pullRequestOf(review.bound_work) === null).length,
      amount: usageAmountOf(runs.map((run) => useOfRun(run.amount))),
      runs: runs.length,
      historyFrom: typeof first === "string" ? dayAt(first, scope.tzOffset) : null,
      hosts: new Set(runs.map((run) => run.host)).size,
      models: new Set(runs.map((run) => run.model)).size,
      roles: promptVersionsOf(runs),
    };
  }

  private stoppedRuns(window: InsightWindow, repo: string | undefined): StoppedRuns {
    const runs = this.runsInWindow(window, repo, "r.id, r.task_id, t.title AS task_title, r.role, r.model, r.requested_model, r.started_at, r.ended_at, r.outcome, r.stop_cause");
    const stopped = runs.filter((run) => run.outcome === STOPPED).sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)) || String(b.id).localeCompare(String(a.id)));
    const ended = stopped.length + runs.filter((run) => run.outcome === FINISHED).length;
    const rows = stopped.map((run) => ({
      runId: String(run.id),
      taskId: run.task_id as string | null,
      taskTitle: run.task_title as string | null,
      role: String(run.role),
      model: run.model as string | null,
      requestedModel: run.requested_model as string | null,
      ranAnotherModel: ranAnotherModel({ model: run.model as string | null, requested_model: run.requested_model as string | null }),
      startedAt: String(run.started_at),
      durationMs: durationMs(run.started_at, run.ended_at),
      stopCause: run.stop_cause as string | null,
    }));
    return { runs: listed(rows), stopped: stopped.length, ended, notMeasured: runs.length - ended };
  }

  /**
   * The gate's refusals. A decision is in the repo of the run it names, or in the one its event
   * names, as a push does. A person or a planner session holds no run, so of the filters this read takes only the intent, which such a decision has none of.
   */
  private gateRefusals(window: InsightWindow, repo: string | undefined): GateRefusals {
    const select = `SELECT g.created_at AS at, g.id, ${GATE_ACTOR_RUN} AS own_run_id, g.event, g.decision, g.reason, g.created_by, t.id AS task_id, t.title AS task_title, (SELECT ${RUN_ISSUE}${RUN_FROM} WHERE r.id = g.run_id) AS intent_issue_id FROM gate_decisions g LEFT JOIN runs r ON r.id = g.run_id LEFT JOIN tasks t ON t.id = r.task_id`;
    const inRepo = `(g.run_id IN ${RUNS_IN_REPO} OR ${GATE_EVENT_REPO} = (SELECT path FROM repos WHERE id = ${CHOSEN_ID}))`;
    const decisions = this.inWindow(window, repo, select, inRepo, "g.created_at").filter((g) => window.keeps({ issue: g.intent_issue_id }));
    const answered = decisions.filter((g) => g.decision !== GATE_PENDING);
    const names = new NamedSessions(this.reader.store);
    const refusals = answered
      .filter((g) => g.decision === GATE_DENIED)
      .map((g): GateRefusal => {
        const by = parseJson(g.created_by, null) as Actor | null;
        return {
          id: String(g.id),
          gate: gateOf(String(g.event)),
          reason: firstLine(String(g.reason ?? "")),
          by: by && authorOf(by),
          by_host: by?.kind === "agent" ? by.host : null,
          by_session: plannerSessionOf(names, by),
          by_ran_on: names.ranOnOf(by, g.own_run_id as string | null),
          task: g.task_id === null ? null : { id: String(g.task_id), title: String(g.task_title) },
          at: String(g.at),
        };
      })
      .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
    const withoutRepo = repo === undefined || !window.keeps({}) ? 0 : this.inWindow(window, undefined, select, "", "g.created_at", [`g.decision = '${GATE_DENIED}'`, "g.run_id IS NULL", `${GATE_EVENT_REPO} IS NULL`]).length;
    return { refusals: listed(refusals, NEWEST_REFUSALS), refused: refusals.length, decisions: answered.length, notMeasured: decisions.length - answered.length, withoutRepo };
  }

  /** How work flows: lead time and the backlog over the period, tokens per closed issue, and what waits on the user now, with each feature branch's tip read from git in the project at `projectDir`. */
  insightFlow(projectDir: string, scope: InsightScope, milestone?: string): InsightFlow {
    const window = this.insightWindow(scope);
    const timelines = this.issueTimelines(window, scope.repo);
    return {
      granularity: window.granularity,
      minSample: MIN_SAMPLE,
      leadTime: this.leadTimes(window, scope.repo),
      waiting: this.waitingOnHuman(projectDir, scope.repo, window.keeps),
      backlog: { buckets: backlogOf([...timelines.byIssue.values()], window.buckets, timelines.heldFrom), milestones: this.milestoneBacklogs(window, scope.repo, timelines), issues: issuesChangedIn([...timelines.byIssue.values()], window.buckets, timelines.heldFrom), notMeasured: timelines.notMeasured },
      issueTokens: this.issueTokens(window, timelines.byIssue),
      statusToday: this.statusToday(scope.repo, window.keeps),
      burnUp: this.burnUp(window, scope.repo, timelines, milestone),
      closes: closesPerDayOf([...timelines.byIssue.values()].map((timeline) => timeline.map((change) => ({ ...change, day: dayOfPlace(change.day) }))), window.days, timelines.heldFrom && dayOfPlace(timelines.heldFrom)),
      hours: runHoursOf(this.runsInWindow(window, scope.repo, "r.id").map((run) => String(run.at)), scope.tzOffset),
    };
  }

  private milestoneBacklogs(window: InsightWindow, repo: string | undefined, timelines: ReturnType<InsightQueries["issueTimelines"]>): MilestoneBacklog[] {
    const milestones = listedMilestones(this.reader).sort((a, b) => a.id.localeCompare(b.id));
    const shown = new Set(listedMilestones(this.reader, repo).map((m) => m.id));
    const members = Map.groupBy(this.reader.allIn(repo, "SELECT i.id, i.milestone_id FROM issues i", ISSUE_IN_REPO, [], "").filter((issue) => window.keeps({ issue: issue.id })), (issue) => (shown.has(String(issue.milestone_id)) ? String(issue.milestone_id) : null));
    const countsOf = (id: string | null) => {
      const held = members.get(id) ?? [];
      const measured = held.map((issue) => timelines.byIssue.get(String(issue.id))).filter((timeline) => timeline !== undefined);
      const buckets = backlogOf(measured, window.buckets, timelines.heldFrom);
      return {
        opened: buckets.map((bucket) => bucket.opened),
        closed: buckets.map((bucket) => bucket.closed),
        open: buckets.map((bucket) => bucket.open),
        issues: issuesChangedIn(measured, window.buckets, timelines.heldFrom),
        notMeasured: held.length - measured.length,
      };
    };
    return [...milestones.map(({ id, title, repo: held }, slot) => ({ id, title, repo: held, slot })), { id: null, title: null, repo: null, slot: milestones.length }]
      .filter(({ id }) => members.has(id))
      .map((milestone) => ({ ...milestone, ...countsOf(milestone.id) }))
      .filter(({ issues, open }) => issues > 0 || open.some((count) => count !== null && count > 0));
  }

  /** The issues as they stand now, whatever the period and the filters but the intent. A record from before issues had a status says only which are open. */
  private statusToday(repo: string | undefined, keeps: InsightWindow["keeps"]): StatusToday {
    const held = this.reader.all("SELECT 1 FROM pragma_table_info('issues') WHERE name = 'status'").length > 0;
    if (held) {
      const order: readonly unknown[] = OPEN_ISSUE_STATUSES;
      const slotOf = (status: unknown) => (order.includes(status) ? order.indexOf(status) : order.length);
      const statuses = Map.groupBy(this.reader.allIn(repo, "SELECT i.id, i.status FROM issues i", ISSUE_IN_REPO, ["i.state = 'open'"], "ORDER BY i.status").filter((issue) => keeps({ issue: issue.id })), (issue) => issue.status as string | null);
      return { held, statuses: [...statuses].map(([status, issues]) => ({ status, slot: slotOf(status), count: issues.length })).sort((a, b) => a.slot - b.slot) };
    }
    const issues = this.reader.allIn(repo, "SELECT i.id, i.state FROM issues i", ISSUE_IN_REPO, [], "").filter((issue) => keeps({ issue: issue.id }));
    const open = issues.filter((issue) => issue.state === "open").length;
    return { held, open, closed: issues.length - open };
  }

  /**
   * The burn-up of the milestone `chosen` names, else of the open one with the most open issues,
   * over the issues it holds today: the record keeps no history of a milestone's issues. An issue
   * recorded as closed already has no closing time, so it is not measured.
   */
  private burnUp(window: InsightWindow, repo: string | undefined, timelines: ReturnType<InsightQueries["issueTimelines"]>, chosen: string | undefined): BurnUp {
    const milestones = listedMilestones(this.reader, repo)
      .map((m): MilestoneChoice => ({ id: m.id, title: m.title, repo: m.repo, state: m.state, open: m.open_issues, closed: m.closed_issues }))
      .sort((a, b) => Number(b.state === "open") - Number(a.state === "open") || b.open - a.open || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    const milestone = milestones.find((m) => m.id === chosen) ?? milestones[0];
    if (milestone === undefined) return { milestones, chosen: null, buckets: [], notMeasured: 0 };
    const members = this.reader.all("SELECT id FROM issues WHERE milestone_id = ?", milestone.id).filter((issue) => window.keeps({ issue: issue.id })).map((issue) => timelines.byIssue.get(String(issue.id)));
    const measured = members.filter((timeline) => timeline !== undefined);
    return { milestones, chosen: milestone.id, buckets: burnUpOf(measured, window.buckets, timelines.heldFrom), notMeasured: members.length - measured.length };
  }

  /**
   * Each pull request of recorded work that opened in the period, or else merged in it, and how many
   * tasks started in the period are in none yet. Its opening is timed when the remote's time was read or
   * an older tmb opened it, and its merge when the remote's time was read or tmb made it: of any other
   * the record holds when it learned of it, which places the pull request in the period but is no
   * duration. A pull request holds no one role, model or effort, so of the filters this read takes only the intent.
   */
  private pullRequestLeads(window: InsightWindow, repo: string | undefined, works: WorkBindings): { leads: PullRequestLead[]; notInPullRequest: number } {
    const started = this.reader.allIn(
      repo,
      "SELECT t.id, t.issue_id, t.state, min(e.at) AS at FROM events e JOIN tasks t ON t.id = e.record_id",
      TASK_IN_REPO,
      [`json_extract(e.data, '$.state') IN (${STARTED_NAMES.map((name) => `'${name}'`).join(", ")})`],
      "GROUP BY t.id",
    );
    const startOf = new Map(started.map((task) => [String(task.id), String(task.at)]));
    const merges = Map.groupBy(
      this.reader.allIn(
        repo,
        "SELECT e.record_id AS feature_id, e.at, json_extract(e.data, '$.merged_with') IS NOT NULL AS made_by_tmb FROM events e JOIN features f ON f.id = e.record_id",
        FEATURE_IN_REPO,
        ["(json_extract(e.data, '$.state') = 'merged' OR json_extract(e.data, '$.merged_with') IS NOT NULL)"],
        "ORDER BY e.id",
      ),
      (merge) => merge.feature_id,
    );
    const pullRequests = this.reader.allIn(
      repo,
      `SELECT p.id, p.title, p.url, p.feature_id, p.link_source, p.created_by, p.remote_created_at, COALESCE(p.remote_created_at, p.created_at) AS opened_at, p.remote_merged_at, ${PULL_REQUEST_STATE_SQL} AS state, ${mergeLearnedAt("p.id")} AS merge_learned_at
       FROM pull_requests p LEFT JOIN features f ON f.id = p.feature_id`,
      PULL_REQUEST_IN_REPO,
      ["(p.feature_id IS NOT NULL OR p.task_id IS NOT NULL)"],
      "ORDER BY p.id",
    )
      .filter((p) => holdsWork(p, works))
      .sort((a, b) => Date.parse(String(a.opened_at)) - Date.parse(String(b.opened_at)));
    const leads = pullRequests.flatMap((p, i): PullRequestLead[] => {
      const id = String(p.id);
      const opened = Date.parse(String(p.opened_at));
      const next = p.feature_id === null ? undefined : pullRequests.slice(i + 1).find((later) => later.feature_id === p.feature_id);
      const mergeOnFeature = p.state === "closed" ? undefined : merges.get(p.feature_id)?.find(({ at }) => Date.parse(String(at)) >= opened && (next === undefined || Date.parse(String(at)) < Date.parse(String(next.opened_at))));
      const mergeTimed = (p.remote_merged_at ?? (mergeOnFeature?.made_by_tmb === 1 ? mergeOnFeature.at : null)) as string | null;
      const mergedAt = (mergeTimed ?? mergeOnFeature?.at ?? p.merge_learned_at ?? null) as string | null;
      const day = placeIn(window, String(p.opened_at)) ?? (mergedAt === null ? null : placeIn(window, mergedAt));
      if (day === null || !window.keeps({ pullRequest: id })) return [];
      const openingTimed = p.remote_created_at !== null || openedByTmb(p);
      const firstStart = (works.tasksOf.get(id) ?? [])
        .flatMap((task) => startOf.get(task.id) ?? [])
        .filter((at) => Date.parse(at) <= opened)
        .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
      return [
        {
          day,
          id,
          name: titleOf(p as Pick<BoundPullRequest, "title" | "url">),
          url: String(p.url),
          leadMs: openingTimed ? durationMs(firstStart, p.opened_at) : null,
          mergeMs: openingTimed ? durationMs(p.opened_at, mergeTimed) : null,
          merged: p.state === "merged" || mergedAt !== null,
        },
      ];
    });
    const unbound = started.filter((task) => task.state !== ABANDONED && works.pullRequestOf(task.id) === null && isInWindow(window, String(task.at)) && window.keeps({ issue: task.issue_id }));
    return { leads, notInPullRequest: unbound.length };
  }

  private leadTimes(window: InsightWindow, repo: string | undefined): LeadTimes {
    const { leads, notInPullRequest } = this.pullRequestLeads(window, repo, this.work.workBindings());
    const pullRequests = leads.map(({ day: _, ...lead }) => lead);
    const medianOf = (stretch: "leadMs" | "mergeMs"): MedianTime => {
      const { value, basis, interval } = medianValue(pullRequests.flatMap((p) => (p[stretch] === null ? [] : [{ issueKey: p.id, value: p[stretch] }])));
      return { medianMs: value, measured: basis, interval };
    };
    const lead = medianOf("leadMs");
    const longest = pullRequests.filter((p) => p.leadMs !== null).sort((a, b) => b.leadMs! - a.leadMs! || a.id.localeCompare(b.id));
    return {
      notInPullRequest,
      pullRequests: listed(longest),
      count: pullRequests.length,
      lead,
      merge: medianOf("mergeMs"),
      notMeasured: pullRequests.length - lead.measured,
      mergeNotRecorded: pullRequests.filter((p) => p.merged && p.mergeMs === null).length,
    };
  }

  /** Since when `commit` has a passed review: its oldest pass after its last fail; null when its newest review is no pass. A panel report is neither. */
  private passedSince(commit: string): string | null {
    let since: string | null = null;
    for (const review of this.reader.all("SELECT verdict, created_at FROM reviews WHERE commit_sha = ? AND verdict <> ? ORDER BY id", commit, PANEL_REPORT)) {
      since = review.verdict === VERDICT_PASS ? (since ?? String(review.created_at)) : null;
    }
    return since;
  }

  /** Each repo's triage marks, by its list in force; `status/triage` alone while the settings cannot be read. */
  private triageMarksReader(): (repoId: string) => ReadonlySet<string> {
    const settings = this.reader.readableSettings();
    const read = new Map<string, ReadonlySet<string>>();
    return (repoId) => {
      let marks = read.get(repoId);
      if (marks === undefined) read.set(repoId, (marks = new Set(settings === null ? [TRIAGE_LABEL] : triageMarks(labelsInForce(this.reader.store, settings, this.reader.store.repoNameById(repoId)).list))));
      return marks;
    };
  }

  /**
   * What waits on the user now, whatever the period and the filters but the intent: every open pull request, tasks
   * in review, work whose branch tip passed review while a task of it is in no pull request, and open issues marked for triage.
   * A branch still at the commit it was cut from holds no work to wait on.
   */
  private waitingOnHuman(projectDir: string, repo: string | undefined, keeps: InsightWindow["keeps"]): WaitingOnHuman {
    let notMeasured = 0;
    const now = this.reader.now();
    const item = (kind: WaitingItem["kind"], id: string, name: string, since: string, atLeast = false): WaitingItem => ({ kind, id, name, since, waitedMs: Math.max(0, now - Date.parse(since)), atLeast });
    const group = <T extends WaitingItem>(items: T[], limit?: number): WaitingGroup<T> => ({ ...listed(items.sort((a, b) => b.waitedMs - a.waitedMs || a.id.localeCompare(b.id)), limit), count: items.length });

    const pullRequests = this.reader.allIn(
      repo,
      "SELECT p.id, p.title, p.url, p.head_commit, p.created_at, p.created_by FROM pull_requests p",
      `p.repo_id = ${CHOSEN_ID}`,
      ["p.state = 'open'", "p.remote_gone_at IS NULL"],
      "",
    ).filter((p) => keeps({ pullRequest: p.id })).map((p): WaitingPullRequest => {
      const passed = p.head_commit ? this.passedSince(String(p.head_commit)) : null;
      const recorded = String(p.created_at);
      const passedLater = passed !== null && passed > recorded;
      const url = String(p.url);
      return { ...item("pull_request", String(p.id), titleOf(p as Pick<BoundPullRequest, "title" | "url">), passedLater ? passed : recorded, !passedLater && !openedByTmb(p)), url, reviewed: passed !== null };
    });

    const tasks = this.reader.allIn(
      repo,
      `SELECT t.id, t.title, t.issue_id, COALESCE((SELECT e.at FROM events e WHERE e.record_id = t.id AND json_extract(e.data, '$.state') = '${IN_REVIEW}' ORDER BY e.id DESC LIMIT 1), t.updated_at) AS since FROM tasks t`,
      TASK_IN_REPO,
      [`t.state = '${IN_REVIEW}'`],
      "",
    ).filter((task) => keeps({ issue: task.issue_id })).map((task) => item("task", String(task.id), String(task.title), String(task.since)));

    const tipOf = this.reader.cachedTipOf(projectDir);
    const states = FEATURE_BEFORE_PULL_REQUEST.map((state) => `'${state}'`).join(", ");
    const passed = this.reader.allIn(repo, "SELECT f.id FROM features f", FEATURE_IN_REPO, [`f.state IN (${states})`], "").filter(({ id }) => keeps({ feature: id })).flatMap(({ id }) => {
      const feature = this.reader.store.getFeature(String(id))!;
      const tip = tipOf(feature);
      if (tip === null) {
        notMeasured += 1;
        return [];
      }
      const since = tip === feature.baseCommit ? null : this.passedSince(tip);
      return since === null ? [] : [{ id: feature.id, since }];
    });
    const deliveries = this.work.deliveriesOf(passed.map(({ id }) => ({ id, feature: id, covers: (task) => task.state !== ABANDONED })));
    const work = passed.flatMap(({ id, since }): WaitingWork[] => {
      const { pull_request, issues } = deliveries.get(id)!;
      return pull_request === null ? [{ ...item("work", id, issues[0]?.title ?? "", since), issues }] : [];
    });

    const marks = this.triageMarksReader();
    const open = this.reader.allIn(repo, "SELECT i.id, i.title, i.repo_id, i.labels FROM issues i", ISSUE_IN_REPO, ["i.state = 'open'"], "").filter((issue) => keeps({ issue: issue.id }));
    const marked = open.filter((issue) => (parseJson(issue.labels, []) as string[]).some((label) => marks(String(issue.repo_id)).has(label)));
    const issues = marked.flatMap((issue) => {
      let since: { at: string; atLeast: boolean } | null = null;
      for (const event of this.reader.all("SELECT at, actor_kind, json_extract(data, '$.labels') AS labels FROM events WHERE record_id = ? AND json_extract(data, '$.labels') IS NOT NULL ORDER BY id", String(issue.id))) {
        const held = (parseJson(event.labels, []) as string[]).some((label) => marks(String(issue.repo_id)).has(label));
        since = held ? (since ?? { at: String(event.at), atLeast: event.actor_kind === "tmb" }) : null;
      }
      if (since === null) {
        notMeasured += 1;
        return [];
      }
      return [item("issue", String(issue.id), String(issue.title), since.at, since.atLeast)];
    });
    return { pullRequests: group(pullRequests, pullRequests.length), tasks: group(tasks), work: group(work), issues: group(issues), notMeasured };
  }

  /**
   * Each issue's openings and closings, by their place in the window's charts, and the first place the record held any issue, whichever the intents chosen keep.
   * An issue opened when its remote says, else when it was recorded; it closed when the record marked
   * it closed, which for a mirrored issue is when the syncer learned of it. One recorded as closed
   * already has no closing time, so it is not measured.
   */
  private issueTimelines({ tzOffset, granularity, keeps }: InsightWindow, repo: string | undefined): { byIssue: Map<string, IssueTimeline>; heldFrom: string | null; notMeasured: number } {
    const rows = this.reader.allIn(
      repo,
      "SELECT i.id, e.type, e.at, json_extract(e.data, '$.state') AS state, COALESCE(i.remote_created_at, i.created_at) AS opened_at FROM issues i JOIN events e ON e.record_id = i.id",
      ISSUE_IN_REPO,
      ["(e.type = 'created' OR json_extract(e.data, '$.state') IS NOT NULL)"],
      "ORDER BY e.id",
    );
    const byIssue = new Map<string, Array<{ day: string; state: "open" | "closed" }>>();
    let heldFrom: string | null = null;
    let notMeasured = 0;
    for (const row of rows) {
      const id = String(row.id);
      const day = placeAt(String(row.type === "created" ? row.opened_at : row.at), tzOffset, granularity)!;
      if (row.type === "created") {
        const recorded = placeAt(String(row.at), tzOffset, granularity)!;
        if (heldFrom === null || recorded < heldFrom) heldFrom = recorded;
        if (!keeps({ issue: id })) continue;
        if (row.state === "closed") notMeasured += 1;
        else byIssue.set(id, [{ day, state: "open" }]);
        continue;
      }
      const timeline = byIssue.get(id);
      const state = row.state === "closed" ? "closed" : "open";
      if (timeline !== undefined && timeline.at(-1)!.state !== state) timeline.push({ day, state });
    }
    return { byIssue, heldFrom, notMeasured };
  }

  /** The output tokens of the runs of each issue closed in the period, over every run of its tasks the filters keep, whenever it ran. */
  private closedIssues(window: InsightWindow, timelines: ReadonlyMap<string, IssueTimeline>): ClosedIssue[] {
    const closed = new Map<string, ClosedIssue>();
    for (const [id, timeline] of timelines) {
      const last = timeline.at(-1)!;
      if (last.state === "closed" && window.bucketOf.has(last.day)) closed.set(id, { id, day: last.day, runs: 0, notMeasured: 0, outputTokens: 0, amounts: [] });
    }
    for (const run of this.reader.all(`SELECT t.issue_id, r.cost, r.usage_source, r.amount, r.billing, ${dimensionColumns("r")} FROM runs r JOIN tasks t ON t.id = r.task_id`)) {
      const held = closed.get(String(run.issue_id));
      if (held === undefined || !passesFilters(this.reader.dimensionsOf(run, window.models), window.filters)) continue;
      held.runs += 1;
      held.amounts.push(runAmount(run));
      const tokens = tokensOf(measuredCost(run));
      if (tokens === null) held.notMeasured += 1;
      else held.outputTokens += tokens.output;
    }
    return [...closed.values()];
  }

  private issueTokens(window: InsightWindow, timelines: ReadonlyMap<string, IssueTimeline>): IssueTokens {
    const issues = this.closedIssues(window, timelines);
    const withRuns = issues.filter((issue) => issue.runs > 0);
    const measured = withRuns.filter(tokensMeasured);
    const usesOf = (held: readonly ClosedIssue[]) => held.flatMap((issue) => issue.amounts.map(useOfRun));
    const amounts = amountValues(withRuns.map((issue) => taskAmountOf(issue.amounts)));
    const priced = withRuns.flatMap((issue, i) => (amounts[i] === null ? [] : [{ issue, value: amounts[i]! }]));
    const tally = usageAmountOf(usesOf(withRuns));
    const tokens = spreadOf(measured.map((issue) => issue.outputTokens), withRuns.length - measured.length);
    const amount = spreadOf(priced.map(({ value }) => value), withRuns.length - priced.length);
    const issuesPerBucket = rowsPerBucket(measured, (issue) => issue.outputTokens);
    const pricedPerBucket = rowsPerBucket(priced, ({ value }) => value).map((held) => held.map(({ issue }) => issue));
    const pricedUses = usageAmountOf(usesOf(priced.map(({ issue }) => issue)));
    return {
      ...tokens,
      buckets: tokens.buckets.map((bucket, i) => ({ ...bucket, amount: usageAmountOf(usesOf(issuesPerBucket[i]!)) })),
      amount: {
        ...amount,
        buckets: amount.buckets.map((bucket, i) => ({ ...bucket, outputTokens: pricedPerBucket[i]!.reduce((sum, issue) => sum + issue.outputTokens, 0), amount: usageAmountOf(usesOf(pricedPerBucket[i]!)) })),
        runsNotPriced: pricedUses.runs - pricedUses.priced,
        tally,
      },
      withoutRuns: issues.length - withRuns.length,
      runsNotMeasured: measured.reduce((sum, issue) => sum + issue.notMeasured, 0),
    };
  }

  /**
   * Tasks closed in each bucket of the period. A done task's close time is its newest event that set it
   * done, by today's name or an older one; a done task with no such event is not measured. A task
   * holds no one role, model or effort, so of the filters this read takes only the intent.
   */
  insightThroughput(scope: InsightScope): InsightThroughput {
    const window = this.insightWindow(scope);
    const { tasks, notMeasured } = this.closedTasks(window, scope.repo);
    const buckets = window.buckets.map((bucket) => ({ ...bucket, closed: 0 }));
    for (const { day } of tasks) buckets[window.bucketOf.get(day)!]!.closed += 1;
    return { granularity: window.granularity, minSample: MIN_SAMPLE, buckets, notMeasured };
  }

  /**
   * The tasks that ended in the period, or in each period `compared` names too, Period 1 first, oldest first, each with the
   * tokens of its runs whenever they ran. Of the filters a task takes the intent; the others keep its runs, and with one
   * chosen a task none of whose runs it keeps is left out.
   */
  insightTaskTokens(scope: InsightScope, compared?: ComparedWith): InsightTaskTokens {
    const models = this.reader.modelList();
    const windows = (compared === undefined ? [scope.period] : [compared.baseline, scope.period, ...compared.later]).map((period) => this.insightWindow({ ...scope, period, granularity: "day" }, models));
    const closed = this.work.closings(scope.repo).filter((task) => windows[0]!.keeps({ issue: task.issue_id }));
    const byRun = hasFilters({ ...scope.filters, intent: [] });
    return {
      minSample: MIN_SAMPLE,
      limit: TASK_STRIP_LIMIT,
      notMeasured: closed.filter((task) => task.at === null).length,
      periods: windows.map((window) => {
        const ended = closed.flatMap((task) => (typeof task.at === "string" && isInWindow(window, task.at) ? [{ id: String(task.id), title: String(task.title), endedAt: task.at }] : []));
        const uses = this.taskUses(ended.map((task) => task.id), window);
        const tasks = ended
          .flatMap((task): TaskTokens[] => {
            const use = uses.get(task.id);
            if (use === undefined) return byRun ? [] : [{ ...task, runs: 0, notMeasured: 0, tokens: null, toolCalls: null }];
            return [{ ...task, ...use }];
          })
          .sort((a, b) => a.endedAt.localeCompare(b.endedAt) || a.id.localeCompare(b.id));
        return { from: window.days[0]!, to: window.days.at(-1)!, ended: tasks.length, tasks: tasks.slice(-TASK_STRIP_LIMIT) };
      }),
    };
  }

  /** What the runs of each task the filters keep used, whenever they ran; a task with no such run is in none. */
  private taskUses(taskIds: readonly string[], { filters, models }: InsightWindow): Map<string, Pick<TaskTokens, "runs" | "notMeasured" | "tokens" | "toolCalls">> {
    const runs = this.reader.all(`SELECT r.task_id, r.cost, r.usage_source, r.tool_calls, ${dimensionColumns("r")} FROM runs r WHERE r.task_id IN ${LISTED}`, JSON.stringify(taskIds)).filter((run) => passesFilters(this.reader.dimensionsOf(run, models), filters));
    const uses = new Map<string, Pick<TaskTokens, "runs" | "notMeasured" | "tokens" | "toolCalls">>();
    for (const run of runs) {
      const id = String(run.task_id);
      let held = uses.get(id);
      if (held === undefined) uses.set(id, (held = { runs: 0, notMeasured: 0, tokens: null, toolCalls: null }));
      held.runs += 1;
      const cost = measuredCost(run);
      if (cost === null) held.notMeasured += 1;
      else for (const usage of cost) addUsage((held.tokens ??= noTokens()), usage);
      if (typeof run.tool_calls === "number") held.toolCalls = (held.toolCalls ?? 0) + run.tool_calls;
    }
    return uses;
  }

  private closedTasks(window: InsightWindow, repo: string | undefined): { tasks: Array<{ day: string; issueKey: string }>; notMeasured: number } {
    const closed = this.work.closings(repo).filter((task) => window.keeps({ issue: task.issue_id })).map((task) => ({ at: task.at as string | null, issueKey: String(task.issue_id) }));
    return {
      tasks: closed.flatMap(({ at, issueKey }) => {
        const day = at === null ? null : placeIn(window, at);
        return day === null ? [] : [{ day, issueKey }];
      }),
      notMeasured: closed.filter(({ at }) => at === null).length,
    };
  }

  /** Calls per tool summed over the period's runs the filters keep, the top TOP_TOOLS then the rest; a run with no tools is not measured. */
  insightTools(scope: InsightScope): InsightTools {
    const calls = new Map<string, number>();
    let runs = 0;
    let notMeasured = 0;
    for (const run of this.runsInWindow(this.insightWindow(scope), scope.repo, "r.tools")) {
      const tools = toolUseOf(run);
      if (tools === null) {
        notMeasured += 1;
        continue;
      }
      runs += 1;
      for (const [tool, used] of tools) calls.set(tool, (calls.get(tool) ?? 0) + used);
    }
    return { minSample: MIN_SAMPLE, runs, ...topWithOther(calls, TOP_TOOLS), notMeasured };
  }

  /** Each bucket's runs by outcome, finished or stopped, and the stopped ones by cause. */
  insightOutcomes(scope: InsightScope): InsightOutcomes {
    const window = this.insightWindow(scope);
    const noCauses = () => Object.fromEntries(STOP_CAUSES.map((cause) => [cause, 0])) as Record<StopCause, number>;
    const buckets = window.buckets.map((bucket) => ({ ...bucket, finished: 0, stopped: 0, stopCauses: noCauses() }));
    let notMeasured = 0;
    let stopCauseNotMeasured = 0;
    for (const run of this.runsInWindow(window, scope.repo, "r.outcome, r.stop_cause")) {
      const held = buckets[window.bucketOf.get(run.day)!]!;
      if (run.outcome === FINISHED) held.finished += 1;
      else if (run.outcome === STOPPED) {
        held.stopped += 1;
        const cause = run.stop_cause as StopCause | null;
        if (cause !== null && cause in held.stopCauses) held.stopCauses[cause] += 1;
        else stopCauseNotMeasured += 1;
      } else notMeasured += 1;
    }
    return { granularity: window.granularity, minSample: MIN_SAMPLE, causes: STOP_CAUSES.map((cause) => ({ cause, slot: STOP_CAUSE_SLOTS.get(cause)! })), buckets, notMeasured, stopCauseNotMeasured };
  }

  /**
   * Where the runs the filters keep spent tokens and time. A run reaches its issue through its task. A
   * reviewer run with no task judged a pull request, or work in none yet, so it is counted apart, with the
   * issues of the tasks it judged. Labels and types are the issues' own today, not those at the time of the run.
   */
  insightWorkMix(scope: InsightScope, labelGroup: string = DEFAULT_LABEL_GROUP): InsightWorkMix {
    const works = this.work.workBindings();
    const unboundOf = Map.groupBy((works.tasksOf.get(null) ?? []).filter((task) => task.feature_id !== null), (task) => task.feature_id);
    const held = this.runsInWindow(this.insightWindow(scope), scope.repo, `r.task_id, r.role, r.started_at, r.ended_at, r.cost, r.usage_source, r.amount, r.billing, t.issue_id, f.id AS feature_id, ${RUN_WORK} AS bound_work, CASE WHEN v.feature_id IS NULL THEN vt.issue_id END AS reviewed_issue_id`).map((run) => {
      const tokens = tokensOf(measuredCost(run));
      const work: WorkRun = {
        issueId: run.issue_id as string | null,
        outputTokens: tokens === null ? null : tokens.output,
        totalTokens: tokens === null ? null : allTokens(tokens),
        durationMs: durationMs(run.started_at, run.ended_at),
        amount: runAmount(run),
      };
      return { work, run, from: run.task_id !== null ? "task" : run.role === REVIEWER ? "review" : "none" };
    });
    const workOf = (from: string) => held.filter((run) => run.from === from).map((run) => run.work);
    const reviews = held.flatMap(({ run, from }) => (from === "review" ? [{ run, pullRequest: works.pullRequestOf(run.bound_work) }] : []));
    const reviewedIssues = new Set(
      reviews.flatMap(({ run, pullRequest }) => {
        if (run.reviewed_issue_id !== null) return [String(run.reviewed_issue_id)];
        const tasks = pullRequest === null ? unboundOf.get(run.feature_id as string | null) : works.tasksOf.get(pullRequest.id);
        return (tasks ?? []).map((task) => task.issue_id);
      }),
    ).size;
    const apart = { withoutIssue: workOf("none"), pullRequestReviews: workOf("review"), reviewedIssues, notInPullRequest: reviews.filter(({ pullRequest }) => pullRequest === null).length };
    const issues = this.workIssues(scope.repo);
    return { minSample: MIN_SAMPLE, ...workMixOf(workOf("task"), apart, issues, labelGroup) };
  }

  private workIssues(repo: string | undefined): LabelledIssue[] {
    return this.reader.allIn(repo, "SELECT i.id, i.title, i.type, i.labels FROM issues i", ISSUE_OR_ITS_TASK_IN_REPO, [], "ORDER BY i.id").map((issue) => {
      const labels = parseJson(issue.labels, []);
      return { id: String(issue.id), title: String(issue.title), type: (issue.type as string | null) || null, labels: Array.isArray(labels) ? labels.map(String) : [] };
    });
  }

  insightCost(scope: InsightScope): InsightCost {
    const window = this.insightWindow(scope);
    const everyRun = this.costRuns(scope.repo, window);
    const runs = everyRun.filter((run) => isInWindow(window, run.startedAt));
    const ownRuns = Map.groupBy(everyRun.filter((run) => run.taskId !== null), (run) => run.taskId!);
    const worked = new Set(runs.flatMap((run) => run.taskId ?? []));
    const workedTasks = this.reader.allIn(scope.repo, "SELECT t.id, t.title, t.issue_id, t.state FROM tasks t", TASK_IN_REPO, [], "ORDER BY t.id").filter((task) => worked.has(String(task.id)));
    const tasks = workedTasks.map((task): CostTask => ({ id: String(task.id), title: String(task.title), issueId: String(task.issue_id) }));
    const issues = new Map(this.workIssues(scope.repo).map((issue) => [issue.id, issue]));
    const turns = this.taskTurns(scope.repo);
    const works = this.work.workBindings();
    const sessions = this.sessionsInWindow(window, scope.repo).map(({ role, used, amount }, session) => ({ session, role, outputTokens: tokensOf(used.flatMap(({ cost }) => cost))?.output ?? 0, amount: heldAmountOf(amount) }));
    return {
      minSample: MIN_SAMPLE,
      sessionsLeftOut: sessionsLeftOut(scope),
      perTokens: COST_TOKENS,
      amount: usageAmountOf(runs.map((run) => useOfRun(run.amount))),
      models: modelCostsOf(runs),
      tasks: taskCostsOf(tasks, ownRuns, issues),
      pullRequests: pullRequestCostsOf(this.mergedPullRequests(window, scope.repo, works), ownRuns, workedTasks.filter((task) => deliveryOf(String(task.state), works.pullRequestOf(task.id)) === "none").length),
      rework: reworkCostsOf(runs, turns),
      roles: roleCostsOf([...runs.map(({ role, outputTokens, amount }) => ({ ...useOfRun(amount), role, outputTokens })), ...sessions]),
    };
  }

  /** Every run the filters keep, whenever it ran, under the task it is an own run of: the one it worked on, or the one its review judged. */
  private costRuns(repo: string | undefined, { filters, keeps, models }: InsightWindow): Array<CostRun & { outputTokens: number }> {
    return this.reader.allIn(repo, `SELECT r.started_at, r.cost, r.usage_source, r.amount, r.billing, COALESCE(r.task_id, vt.id) AS own_task_id, ${INTENT_ISSUE}, ${dimensionColumns("r")}${RUN_FROM}`, RUN_IN_REPO, [], "ORDER BY r.id")
      .filter((run) => passesFilters(this.reader.dimensionsOf(run, models), filters) && keeps({ issue: run.intent_issue_id }))
      .map((run) => {
        const { role, model_id: model } = this.reader.dimensionsOf(run, models);
        const cost = measuredCost(run);
        const stored = storedAmount(run);
        return {
          startedAt: String(run.started_at),
          role: role!,
          model,
          taskId: run.own_task_id as string | null,
          usage: cost?.map((usage) => ({ model: usage.model, tokens: totalOf(usage), amount: heldAmountOf(stored, (part) => part.model === usage.model) })) ?? null,
          outputTokens: tokensOf(cost)?.output ?? 0,
          amount: heldAmountOf(stored),
        };
      });
  }

  /**
   * When each task was first done, when it first went back to work after a close, and when a review of
   * it first failed. A close is any end of its work: in review, approved, done or failed.
   */
  private taskTurns(repo: string | undefined): Map<string, TaskTurns & { doneAt: string | null }> {
    const turns = new Map<string, TaskTurns & { closed: boolean; doneAt: string | null }>();
    const turnsOf = (id: string) => {
      let held = turns.get(id);
      if (held === undefined) turns.set(id, (held = { closed: false, doneAt: null, reopenedAt: null, failedAt: null }));
      return held;
    };
    for (const move of this.reader.allIn(repo, "SELECT e.record_id AS id, e.at, json_extract(e.data, '$.state') AS state FROM events e JOIN tasks t ON t.id = e.record_id", TASK_IN_REPO, ["e.record_kind = 'task'", "json_extract(e.data, '$.state') IS NOT NULL"], "ORDER BY e.id")) {
      const held = turnsOf(String(move.id));
      const state = String(move.state);
      if (CLOSED_NAMES.includes(state)) held.closed = true;
      if (DONE_NAMES.includes(state)) held.doneAt ??= String(move.at);
      if (held.closed && STARTED_NAMES.includes(state)) held.reopenedAt ??= String(move.at);
    }
    for (const review of this.reader.allIn(repo, "SELECT t.id, v.created_at FROM reviews v JOIN tasks t ON t.id = v.task_id", TASK_IN_REPO, [`v.verdict = '${VERDICT_FAIL}'`], "ORDER BY v.id")) turnsOf(String(review.id)).failedAt ??= String(review.created_at);
    return turns;
  }

  /**
   * The pull requests of recorded work merged in the period, each with the tasks that belong to it, by
   * the remote's merge time, else when the record learned of the merge. With sync off, a merge written
   * on the feature branch alone counts for its newest pull request.
   */
  private mergedPullRequests(window: InsightWindow, repo: string | undefined, works: WorkBindings): MergedPullRequest[] {
    return this.reader.allIn(
      repo,
      `SELECT p.id, p.url, p.title, p.link_source, COALESCE(p.remote_merged_at, CASE WHEN p.state = 'merged' THEN ${mergeLearnedAt("p.id")} ELSE ${mergeLearnedAt("f.id")} END) AS at
       FROM pull_requests p LEFT JOIN features f ON f.id = p.feature_id`,
      PULL_REQUEST_IN_REPO,
      [`${PULL_REQUEST_STATE_SQL} = 'merged'`],
      "ORDER BY at, p.id",
    ).flatMap((pull) => {
      if (typeof pull.at !== "string" || !holdsWork(pull, works) || !isInWindow(window, pull.at) || !window.keeps({ pullRequest: pull.id })) return [];
      return [{ id: String(pull.id), url: String(pull.url), name: titleOf(pull as Pick<BoundPullRequest, "title" | "url">), mergedOn: dayAt(pull.at, window.tzOffset)!, taskIds: (works.tasksOf.get(String(pull.id)) ?? []).map((task) => task.id) }];
    });
  }

  /** The models of the runs the filters keep, and, when `compared` is given, how each differs from its baseline, there and in each later period, under the same filters. */
  insightModels(scope: InsightScope, compared?: ComparedWith): InsightModels {
    const window = this.insightWindow(scope);
    const sessions = this.sessionsInWindow(window, scope.repo);
    const measured = sessions.filter((session) => session.used.length > 0);
    const used = measured.flatMap(({ host, role, used, amount }) => {
      const tokens = new TokensPerModel();
      for (const { cost } of used) tokens.add(cost);
      return tokens.rows().map((row): ModelSession => ({ host, role, model: row.model, outputTokens: row.output, totalTokens: allTokens(row), amount: heldAmountOf(amount, (part) => part.model === row.model) }));
    });
    const always = this.insightWindow({ period: { from: null, to: this.today(scope.tzOffset) }, filters: NO_FILTERS, tzOffset: scope.tzOffset, repo: scope.repo }, window.models);
    const recordedRuns = this.runsInWindow(always, scope.repo, "r.id").map((run) => this.reader.dimensionsOf(run, window.models));
    const recordedModels: readonly ModelLevels[] = [...recordedRuns, ...this.sessionsInWindow(always, scope.repo).flatMap((session) => session.models)];
    const namesAt = (level: ModelLevel) => recordedModels.flatMap((levels) => levels[level] ?? []);
    const recorded = { vendor: recordedRuns.flatMap(({ vendor }) => vendor ?? []), family: namesAt("family"), model: namesAt("model"), model_id: namesAt("model_id") };
    const runs = this.modelRuns(window, scope.repo);
    const mix = modelsMixOf(runs, used, recorded);
    const runsIn = ({ buckets }: InsightWindow, held: ModelRun[]) => ({ runs: held, span: { from: buckets[0]!.from, to: buckets.at(-1)!.to, amount: usageAmountOf(held.map((run) => useOfRun(run.amount))) } });
    const runsOver = (period: Period) => {
      const over = this.insightWindow({ ...scope, period }, window.models);
      return runsIn(over, this.modelRuns(over, scope.repo));
    };
    const changesOver = ({ baseline, later }: ComparedWith) => {
      const before = runsOver(baseline);
      const after = [runsIn(window, runs), ...later.map(runsOver)];
      const changes = modelChangesOf(before.runs, after.map((held) => held.runs), recorded.model_id);
      return { baseline: before.span, compared: after.map(({ span }, i) => ({ ...span, changes: changes[i]! })) };
    };
    return {
      minSample: MIN_SAMPLE,
      sessionsLeftOut: sessionsLeftOut(scope),
      ...mix,
      sessionsMeasured: measured.length,
      sessionsNotMeasured: sessions.length - measured.length,
      ...(compared === undefined ? { baseline: null, compared: [] } : changesOver(compared)),
    };
  }

  /** The pivot over the runs the filters keep, in the period or, when `compared` is given, in each period, Period 1 first. */
  insightExplore(scope: InsightScope, pivot: Pivot, compared?: ComparedWith): InsightExplore {
    const models = this.reader.modelList();
    const windows = (compared === undefined ? [scope.period] : [compared.baseline, scope.period, ...compared.later]).map((period) => this.insightWindow({ ...scope, period, granularity: "day" }, models));
    const issues = this.issuesById();
    const intents = workIntents(this.reader.db);
    const works = this.work.workBindings();
    const runs = windows.map((window) => this.exploredRuns(window, scope.repo, issues, intents, works));
    return { periods: windows.map(({ buckets }) => ({ from: buckets[0]!.from, to: buckets.at(-1)!.to })), ...pivotOf(this.reader.db, runs, pivot) };
  }

  /** How the median of `measure` over the runs the filters keep moved at each tmb version's first run in the period. */
  insightChangeImpact(scope: InsightScope, measure: PivotMeasure): InsightChangeImpact {
    const window = this.insightWindow({ ...scope, filters: NO_FILTERS, granularity: "day" });
    return changeImpactOf(this.reader.db, this.exploredRuns(window, scope.repo, this.issuesById(), workIntents(this.reader.db), this.work.workBindings()), measure, (run) => passesFilters(run.dimensions, scope.filters) && keepsIntents(run.intent === null ? [] : [run.intent], scope.filters.intent));
  }

  /** Every issue, whichever repo it is in, as a run may be for an issue of another repo. */
  private issuesById(): ReadonlyMap<string, LabelledIssue> {
    return new Map(this.workIssues(undefined).map((issue) => [issue.id, issue]));
  }

  private exploredRuns(window: InsightWindow, repo: string | undefined, issues: ReadonlyMap<string, LabelledIssue>, intents: WorkIntents, works: WorkBindings): ExploredRun[] {
    const columns = `r.task_id, r.host, r.tmb_version, r.started_at, r.ended_at, r.tool_calls, r.cost, r.usage_source, r.amount, r.billing, ${RUN_WORK} AS bound_work, vt.id AS reviewed_task_id,
      (SELECT path FROM repos WHERE id = COALESCE(t.repo_id, vt.repo_id, f.repo_id)) AS repo_path`;
    return this.runsInWindow(window, repo, columns).map((run): ExploredRun => {
      const tokens = tokensOf(measuredCost(run));
      const dimensions = this.reader.dimensionsOf(run, window.models);
      const pullRequest = works.pullRequestOf(run.bound_work);
      const reviewKind = pullRequest === null ? "unbound_review" : "pull_request_review";
      return {
        day: run.day,
        startedAt: String(run.started_at),
        dimensions,
        host: (run.host as string | null) || null,
        repo: run.repo_path as string | null,
        pullRequest: pullRequest && { id: pullRequest.id, title: pullRequest.title, url: pullRequest.url },
        issue: issues.get(String(run.intent_issue_id)) ?? null,
        intent: intents.of({ issue: run.intent_issue_id })[0] ?? null,
        work: run.task_id !== null || run.reviewed_task_id !== null ? "task" : dimensions.role === REVIEWER ? reviewKind : "no_task",
        version: (run.tmb_version as string | null) || null,
        tokens: tokens && { output: tokens.output, total: allTokens(tokens), cacheRead: tokens.cacheRead },
        durationMs: durationMs(run.started_at, run.ended_at),
        toolCalls: typeof run.tool_calls === "number" ? run.tool_calls : null,
        amount: runAmount(run),
      };
    });
  }

  /** The runs the filters keep by host, and how often the tasks each host's workers built passed their first check run. */
  insightHosts(scope: InsightScope): InsightHosts {
    const window = this.insightWindow(scope);
    const recorded = this.reader.allIn(scope.repo, `SELECT DISTINCT r.host AS host${RUN_FROM}`, RUN_IN_REPO, [], "").flatMap((row) => (row.host as string | null) || []);
    const { tasks, notChecked, withoutWorker } = this.hostTasks(window, scope.repo);
    return { minSample: MIN_SAMPLE, ...hostsMixOf(this.modelRuns(window, scope.repo), tasks, recorded), notChecked, withoutWorker };
  }

  /**
   * Each task once, in the period its first check run started in, under the host of the last worker
   * run that had started by then, whose work that check run judged. Only worker runs count, so this
   * read ignores the role filter; the others keep the tasks whose worker run they keep.
   */
  private hostTasks(window: InsightWindow, repo: string | undefined): { tasks: HostTask[]; notChecked: number; withoutWorker: number } {
    const select = `SELECT c.started_at AS at, c.result, r.id AS run_id, r.host, t.issue_id, ${dimensionColumns("r")}
       FROM check_runs c JOIN tasks t ON t.id = c.task_id
       LEFT JOIN runs r ON r.id = (SELECT w.id FROM runs w WHERE w.task_id = c.task_id AND w.role = '${WORKER}' AND w.started_at <= c.started_at ORDER BY w.started_at DESC, w.id DESC LIMIT 1)`;
    const checks = this.inWindow(window, repo, select, TASK_IN_REPO, "c.started_at", [FIRST_CHECK_RUN]).filter((check) => window.keeps({ issue: check.issue_id }));
    const kept = checks.filter((check) => check.run_id !== null && passesFilters(this.reader.dimensionsOf(check, window.models), window.filters, "role"));
    const checked = kept.filter((check) => check.result === CHECK_PASSED || check.result === CHECK_FAILED);
    return {
      tasks: checked.map((check) => ({ host: (check.host as string | null) || null, passed: check.result === CHECK_PASSED })),
      notChecked: kept.length - checked.length,
      withoutWorker: checks.filter((check) => check.run_id === null).length,
    };
  }

  private modelRuns(window: InsightWindow, repo: string | undefined): ModelRun[] {
    return this.runsInWindow(window, repo, `r.host, r.task_id, r.started_at, r.ended_at, r.cost, r.usage_source, r.amount, r.billing, ${ISSUE_KEY_COLUMNS}`).map((run) => {
      const tokens = tokensOf(measuredCost(run));
      const { role, vendor, family, model, model_id } = this.reader.dimensionsOf(run, window.models);
      return {
        host: (run.host as string | null) || null,
        role: role!,
        vendor,
        family,
        model,
        model_id,
        taskId: run.task_id as string | null,
        issueKey: issueKeyOf(run),
        outputTokens: tokens === null ? null : tokens.output,
        totalTokens: tokens === null ? null : allTokens(tokens),
        durationMs: durationMs(run.started_at, run.ended_at),
        amount: runAmount(run),
      };
    });
  }

  /** Per check command, the median and p90 of its duration over the period's check runs, slowest median first; a command with no times is not measured. A check run names no run, so of the filters this read takes only the intent. */
  insightChecks(scope: InsightScope): InsightChecks {
    const durations = new Map<string, number[]>();
    let notMeasured = 0;
    const checks = this.checksInWindow(this.insightWindow(scope), scope.repo, "c.commands");
    for (const check of checks) {
      for (const command of parseJson(check.commands, []) as Array<{ command: string; startedAt?: string | null; endedAt?: string | null }>) {
        const ms = durationMs(command.startedAt, command.endedAt);
        if (ms === null) {
          notMeasured += 1;
          continue;
        }
        const held = durations.get(command.command);
        if (held === undefined) durations.set(command.command, [ms]);
        else held.push(ms);
      }
    }
    const commands = [...durations].map(([command, values]) => ({ command, runs: values.length, p50Ms: percentile(values, 50)!, p90Ms: highPercentile(values, 90) }));
    commands.sort((a, b) => b.p50Ms - a.p50Ms || (b.p90Ms ?? 0) - (a.p90Ms ?? 0) || a.command.localeCompare(b.command));
    return { minSample: MIN_SAMPLE, commands, notMeasured };
  }

  /**
   * Compare Periods: every measure of COMPARE_MEASURES over Period 1, the baseline, over
   * `scope`, Period 2, and over each later period, with the same repo and filters, from the reads above;
   * and each measure's change from Period 1. All are drawn at Period 2's granularity, the one the
   * page's other charts over time have.
   */
  insightCompare(scope: InsightScope, { baseline, later }: ComparedWith): InsightCompare {
    const works = this.work.workBindings();
    const second = this.comparedPeriod(scope, works);
    const over = (period: Period) => this.comparedPeriod({ ...scope, period, granularity: second.granularity }, works);
    const first = over(baseline);
    const compared = [first, second, ...later.map(over)];
    const held = this.recordHolds(first.period, scope.tzOffset);
    return {
      granularity: second.granularity,
      minSample: MIN_SAMPLE,
      sessionsLeftOut: sessionsLeftOut(scope),
      periods: compared.map(({ period }) => period),
      overlaps: compared.flatMap((a, i) =>
        compared.slice(i + 1).flatMap((b, j) => {
          const shared = periodOverlap(a.period, b.period);
          return shared === null ? [] : [{ periods: [i + 1, i + j + 2] as [number, number], ...shared }];
        }),
      ),
      thresholds: CHANGE_THRESHOLDS,
      measures: COMPARE_MEASURES.map((measure) => {
        const before = first.values[measure.key];
        const changeTo = (after: IntervalValue): MeasureChange => (held ? figureChange(measure, before, after) : { kind: "no_baseline" });
        return { ...measure, periods: compared.map(({ values }, i) => ({ ...values[measure.key], change: i === 0 ? null : changeTo(values[measure.key]) })) };
      }),
    };
  }

  /**
   * The Summary tab's headline measures over the period, each also over the periods `compared` names when given,
   * with its change from the baseline. Only the two token measures count runs, so only they take the
   * filters; every one takes the intent. What waits on the user is known only as of now, so it has no series and no baseline.
   */
  insightSummary(projectDir: string, scope: InsightScope, compared?: ComparedWith): InsightSummary {
    const window = this.insightWindow(scope);
    const timelines = this.issueTimelines(window, scope.repo).byIssue;
    const works = this.work.workBindings();
    const now = this.headlines(window, scope.repo, timelines, works);
    const over = (period: Period) => {
      const held = this.insightWindow({ ...scope, period, granularity: window.granularity }, window.models);
      return { headlines: this.headlines(held, scope.repo, timelines, works), span: { from: held.days[0]!, to: held.days.at(-1)! } };
    };
    const before = compared === undefined ? null : over(compared.baseline);
    const later = (compared?.later ?? []).map(over);
    const then = before?.headlines ?? null;
    const span = before?.span ?? null;
    const held = span !== null && this.recordHolds(span, scope.tzOffset);
    const first = this.firstDay(scope.tzOffset);
    const { pullRequests, tasks, work, issues, notMeasured } = this.waitingOnHuman(projectDir, scope.repo, window.keeps);
    const waiting = pullRequests.count + tasks.count + work.count + issues.count;
    const changeFrom = <V>(was: V, changed: (was: V) => MeasureChange): MeasureChange => (held ? changed(was) : { kind: "no_baseline" });
    const amountOver = (rows: HeadlineAmount, was: AmountValue | null, laterRows: readonly HeadlineAmount[]): SummaryAmount => {
      const period = headlineAmount(rows);
      const byBucket = Map.groupBy(rows, (row) => window.bucketOf.get(row.day)!);
      return {
        period,
        series: window.buckets.map((bucket, i) => {
          const { value, basis, tally } = headlineAmount(byBucket.get(i) ?? []);
          return { ...bucket, value, basis, tally };
        }),
        notMeasured: rows.length - period.basis,
        baseline: was,
        change: was && changeFrom(was, (before) => amountChange(before, period)),
        later: laterRows.map((rows) => {
          const value = headlineAmount(rows);
          return { ...value, change: changeFrom(was!, (before) => amountChange(before, value)) };
        }),
      };
    };
    return {
      granularity: window.granularity,
      minSample: MIN_SAMPLE,
      baseline: span,
      later: later.map((held) => held.span),
      measures: SUMMARY_MEASURES.map((measure): SummaryValue => {
        if (measure.key === "waitingOnHuman") {
          return { ...measure, period: { value: waiting, basis: waiting, interval: null }, series: null, notMeasured, baseline: null, change: span === null ? null : { kind: "no_baseline" }, later: [], amount: null };
        }
        const { rows, valueOf, notMeasured: unmeasured, amount: priced } = now[measure.key];
        const period = valueOf(rows);
        const baselineValue = then === null ? null : then[measure.key].valueOf(then[measure.key].rows);
        const byBucket = Map.groupBy(rows, (row) => window.bucketOf.get(row.day)!);
        const series = window.buckets.map((bucket, i): SummaryPoint => {
          const { value, basis } = valueOf(byBucket.get(i) ?? []);
          return { ...bucket, value: first === null || bucket.to < first ? null : value, basis };
        });
        const change = baselineValue && changeFrom(baselineValue, (was) => clearChange(measure, was, period));
        const { key } = measure;
        const laterHeld = later.map(({ headlines }) => headlines[key]);
        const laterValues = laterHeld.map(({ rows, valueOf }) => {
          const value = valueOf(rows);
          return { ...value, change: changeFrom(baselineValue!, (was) => clearChange(measure, was, value)) };
        });
        const amountBefore = then?.[measure.key].amount;
        const amount = priced === undefined ? null : amountOver(priced, amountBefore === undefined ? null : headlineAmount(amountBefore), laterHeld.map((held) => held.amount!));
        return { ...measure, period, series, notMeasured: unmeasured, baseline: baselineValue, change, later: laterValues, amount };
      }),
    };
  }

  /** What each headline measure counts in the window, and how its value is told from any of those rows. */
  private headlines(window: InsightWindow, repo: string | undefined, timelines: ReadonlyMap<string, IssueTimeline>, works: WorkBindings): Record<Exclude<SummaryMeasureKey, "waitingOnHuman">, Headline> {
    const checks = this.checksInWindow(window, repo, "c.task_id", [FIRST_CHECK_RUN]).map((check) => ({ day: check.day, issueKey: String(check.task_id) }));
    const passedFirst = this.firstCheckPassed(repo);
    const moves = this.reworkMoves(repo);
    const reopened = new Set(moves.map((move) => move.taskId));
    const reopeningRecorded = checks.some(({ issueKey }) => reopened.has(issueKey)) || moves.some((move) => isInWindow(window, move.at));
    const rate = (rows: Array<{ day: string; issueKey: string }>, counts: (id: string) => boolean): Headline["rows"] => rows.map((row) => ({ ...row, value: counts(row.issueKey) ? 1 : 0 }));
    const shareWhen = (recorded: boolean) => (rows: readonly IssueValue[]) => rateValue(rows.filter(({ value }) => value === 1).length, rows.length, recorded);
    const judged = checks.filter(({ issueKey }) => passedFirst.has(issueKey));
    const closed = this.closedTasks(window, repo);
    const { leads } = this.pullRequestLeads(window, repo, works);
    const measuredLeads = leads.flatMap(({ id, day, leadMs }) => (leadMs === null ? [] : [{ day, issueKey: id, value: leadMs }]));
    const issues = this.closedIssues(window, timelines).filter((issue) => issue.runs > 0);
    const measuredIssues = issues.filter(tokensMeasured).map(({ id, day, outputTokens }) => ({ day, issueKey: id, value: outputTokens }));
    const runs = this.runsInWindow(window, repo, `r.cost, r.usage_source, r.amount, r.billing, ${ISSUE_KEY_COLUMNS}`);
    const measuredRuns = runs.flatMap((run) => {
      const tokens = tokensOf(measuredCost(run));
      return tokens === null ? [] : [{ day: run.day, issueKey: issueKeyOf(run), value: tokens.output }];
    });
    return {
      firstCheckRate: { rows: rate(judged, (id) => passedFirst.get(id)!), valueOf: shareWhen(true), notMeasured: checks.length - judged.length },
      reopenRate: { rows: rate(checks, (id) => reopened.has(id)), valueOf: shareWhen(reopeningRecorded), notMeasured: 0 },
      closedTasks: { rows: closed.tasks.map((task) => ({ ...task, value: 1 })), valueOf: totalValue, notMeasured: closed.notMeasured },
      medianLeadMs: { rows: measuredLeads, valueOf: medianValue, notMeasured: leads.length - measuredLeads.length },
      tokensPerClosedIssue: { rows: measuredIssues, valueOf: medianValue, notMeasured: issues.length - measuredIssues.length, amount: issues.map(({ id, day, amounts }) => ({ day, issueKey: id, amounts })) },
      outputTokensPerRun: { rows: measuredRuns, valueOf: medianValue, notMeasured: runs.length - measuredRuns.length, amount: runs.map((run) => ({ day: run.day, issueKey: issueKeyOf(run), amounts: [runAmount(run)] })) },
    };
  }

  /** Whether any of the period's days is one the record had begun by. */
  private recordHolds({ to }: { to: string }, tzOffset: number): boolean {
    const first = this.firstDay(tzOffset);
    return first !== null && to >= first;
  }

  /** One period of a comparison: its days, its output tokens over time, and each measure's value. */
  private comparedPeriod(scope: InsightScope, works: WorkBindings): { granularity: Granularity; period: ComparedPeriod; values: Record<CompareMeasureKey, IntervalValue> } {
    const tokens = this.insightTokens(scope);
    const quality = this.reviewQuality(scope, works);
    const window = this.insightWindow(scope);
    const closed = totalValue(this.closedTasks(window, scope.repo).tasks.map(({ issueKey }) => ({ issueKey, value: 1 })));
    const runs = this.runsInWindow(window, scope.repo, `r.ended_at, r.cost, r.usage_source, r.amount, r.billing, r.tools, ${ISSUE_KEY_COLUMNS}`).map((run) => ({
      issueKey: issueKeyOf(run),
      ms: durationMs(run.at, run.ended_at),
      tokens: tokensOf(measuredCost(run)),
      amount: runAmount(run),
      toolCalls: toolUseOf(run)?.reduce((sum, [, calls]) => sum + calls, 0) ?? null,
    }));
    const ofRuns = (valueOf: (run: (typeof runs)[number]) => number | null): IssueValue[] =>
      runs.flatMap((run) => {
        const value = valueOf(run);
        return value === null ? [] : [{ issueKey: run.issueKey, value }];
      });
    const ofTokens = (valueOf: (tokens: Tokens) => number) => ofRuns(({ tokens }) => tokens && valueOf(tokens));
    const sessions = this.sessionsInWindow(window, scope.repo).flatMap(({ used }, i) => (used.length === 0 ? [] : [{ issueKey: `session ${i}`, tokens: tokensOf(used.flatMap(({ cost }) => cost))! }]));
    const tokenTotal = (valueOf: (tokens: Tokens) => number): IntervalValue => {
      const total = totalValue([...ofTokens(valueOf), ...sessions.map(({ issueKey, tokens }) => ({ issueKey, value: valueOf(tokens) }))]);
      return { ...total, value: total.basis === 0 ? null : total.value, sessions: sessions.length };
    };
    const amounts = [...runs, ...this.sessionsInWindow(window, scope.repo).map(({ amount }, i) => ({ issueKey: `session ${i}`, amount: heldAmountOf(amount) }))];
    const amountTotal = totalValue(amountIssueValues(amounts));
    const totalAmount = { ...amountTotal, value: amountTotal.basis === 0 ? null : amountTotal.value, sessions: tokens.amount.pricedSessions, tally: tokens.amount };
    const amountPerRun = { ...meanValue(amountIssueValues(runs)), tally: usageAmountOf(runs.map((run) => useOfRun(run.amount))) };
    const durations = ofRuns((run) => run.ms);
    const buckets = tokens.buckets.map(({ models, mainModels, roles: _, toolUses: _uses, ...bucket }): ComparedBucket => {
      const output = [...models, ...mainModels].reduce((sum, m) => sum + m.output, 0);
      const noneMeasured = bucket.runs + bucket.sessions === 0 && bucket.notMeasured + bucket.sessionsNotMeasured > 0;
      return { ...bucket, outputTokens: noneMeasured ? null : output };
    });
    const values: Record<CompareMeasureKey, IntervalValue> = {
      outputTokens: tokenTotal((tokens) => tokens.output),
      inputTokens: tokenTotal((tokens) => tokens.input),
      cacheReadTokens: tokenTotal((tokens) => tokens.cacheRead),
      cacheWriteTokens: tokenTotal((tokens) => tokens.cacheWrite),
      totalTokens: tokenTotal(allTokens),
      tokensPerRun: meanValue(ofTokens(allTokens)),
      totalAmount,
      amountPerRun,
      cacheHitShare: meanValue(runs.flatMap(({ issueKey, tokens }) => (tokens === null ? [] : [{ issueKey, value: cacheHitShare(tokens) ?? 0, weight: promptTokens(tokens) }]))),
      agentRuns: totalValue(ofRuns(() => 1)),
      medianRunDurationMs: { ...medianValue(durations), p90: highPercentile(durations.map(({ value }) => value), 90) },
      closedTasks: closed,
      firstPassRate: rateValue(quality.passedFirst, quality.reviewed),
      checkPassRate: rateValue(quality.checksPassed, quality.checkRuns),
      toolCallsPerRun: meanValue(ofRuns((run) => run.toolCalls)),
    };
    const hasData = runs.length > 0 || tokens.sessions + tokens.sessionsNotMeasured > 0 || closed.basis > 0 || quality.verdicts.pass + quality.verdicts.fail > 0 || quality.checkRuns > 0;
    const period = { amount: tokens.amount, from: window.days[0]!, to: window.days.at(-1)!, hasData, notInPullRequest: quality.notInPullRequest, runs: tokens.runs, notMeasured: tokens.notMeasured, sessions: tokens.sessions, sessionsNotMeasured: tokens.sessionsNotMeasured, buckets };
    return { granularity: tokens.granularity, period, values };
  }
}

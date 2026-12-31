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
  type PriceRow,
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
import type { BoundPullRequest, BurnUp, CheckCommand, ComparedBucket, ComparedPeriod, CompareMeasure, CompareMeasureKey, DayRange, EscapedPullRequest, ExpensiveTask, ExpensiveTasks, FailedRemoteCheck, FailingChecks, FirstChecks, Granularity, InsightChecks, InsightCompare, InsightCost, InsightExplore, InsightFilterOption, InsightFilterOptions, InsightFlow, InsightOutcomes, InsightQuality, InsightSignals, InsightThroughput, InsightTokens, Intent, IntervalValue, LeadTimes, MeasureChange, MedianTime, MilestoneBacklog, MilestoneChoice, ModelTokens, Pivot, PullRequestLeadTime, PullRequestReviewsPassed, RecordedRate, RemoteFailures, RerunTasks, ReviewFailures, Rework, ReworkCause, ReworkRate, Row, SignalKey, StatusToday, StopCause, StoppedRuns, TasksPastReview, TimeBucket, TokenCounts, Tokens, UsageAmount, WaitingGroup, WaitingItem, WaitingOnHuman, WaitingPullRequest, WaitingWork } from "../answers/index.ts";
import { type BilledAmount, type HeldAmount, heldAmountOf, sharesOfLine } from "./amounts.ts";
import { type CostRun, type CostTask, type MergedPullRequest, pullRequestCostsOf, reworkCostsOf, taskCostsOf, type TaskTurns, usesOf, wholeAmount } from "./cost.ts";
import { type ExploredRun, pivotOf } from "./explore.ts";
import { intentFilter, type WorkIntents, workIntents, type WorkRef } from "./intents.ts";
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
  comparedGranularity,
  type ComparedWith,
  dayCount,
  dayOfPlace,
  daysBetween,
  DEFAULT_LABEL_GROUP,
  defaultGranularity,
  type DimensionValues,
  firstDayOf,
  type InsightDimension,
  type InsightFilters,
  type InsightScope,
  isPriced,
  isSetupFailure,
  issuesChangedIn,
  type IssueTimeline,
  labelGroupOf,
  listed,
  MAX_COMPARED_DAYS_BEFORE_RECORD,
  MIN_SAMPLE,
  ModelList,
  isModelLevel,
  type IssueValue,
  meanValue,
  medianValue,
  mondayOf,
  rateValue,
  totalValue,
  usageAmountOf,
  useOfRun,
  wilsonInterval,
  NO_FILTERS,
  offeredUnder,
  passesFilters,
  highPercentile,
  percentile,
  placeAt,
  slotsOf,
  type Period,
  periodOverlap,
  sessionDimensionValues,
  sessionPassesFilters,
  conversationsLeftOut,
  type SessionValues,
  type UsageUnit,
  timeBuckets,
  TOP_RERUN_TASKS,
  type LabelledIssue,
} from "./insights.ts";
import { type SignalItem, type SignalItems, signalOf, SIGNALS, splitSignalOf } from "./signals.ts";
import { typeSpelling } from "./issue-types.ts";
import { billedName, billedOf, type BillingSource, ranAnotherModel, servedBy, type VendorSource } from "./ran-on.ts";
import { PULL_REQUEST_STATE_SQL } from "./pull-request-reads.ts";
import { deliveryOf } from "./deliveries.ts";
import { CHOSEN_ID, dayAt, dimensionColumns, durationMs, FEATURE_IN_REPO, ISSUE_IN_REPO, LISTED, parseJson, type RecordReader, type RepoCondition, TASK_IN_REPO } from "./record-reader.ts";
import {
  DONE_NAMES,
  INTENT_ISSUE,
  measuredCost,
  noTokens,
  RUN_FROM,
  RUN_IN_REPO,
  RUN_ISSUE,
  runAmount,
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

/** Tokens and amounts per model over runs or conversations, and how many of them used each model. */
class CountedTokens {
  private readonly tokens = new TokensPerModel();
  private readonly uses = new Map<string, AmountUse[]>();

  /** What `unit` used, with what `amountOf` a model it was priced at. */
  add(cost: ModelUsage[], unit: UsageUnit, amountOf: (model: string) => HeldAmount): void {
    this.tokens.add(cost);
    for (const model of new Set(cost.map((usage) => usage.model))) this.uses.set(model, [...(this.uses.get(model) ?? []), { ...unit, amount: amountOf(model) }]);
  }

  rows(): Array<ModelTokens & { amount: UsageAmount }> {
    return this.tokens.rows().map((row) => ({ ...row, amount: usageAmountOf(this.uses.get(row.model)!) }));
  }
}

/** How many runs and conversations a token figure counts, each once however many of its sessions are added; a conversation is measured when any of them is. */
class CountedUnits {
  private runs = 0;
  private notMeasured = 0;
  private readonly sessions = new Set<string>();
  private readonly measured = new Set<string>();
  private readonly unmeasured = new Set<string>();

  addRun(isMeasured: boolean): void {
    this[isMeasured ? "runs" : "notMeasured"] += 1;
  }

  addSession({ conversation, session }: UsageUnit, isMeasured: boolean): void {
    if (conversation !== null) this[isMeasured ? "measured" : "unmeasured"].add(conversation);
    else if (session !== undefined) this.sessions.add(session);
  }

  counts(): TokenCounts {
    return {
      runs: this.runs + this.sessions.size,
      notMeasured: this.notMeasured,
      conversations: this.measured.size,
      conversationsNotMeasured: [...this.unmeasured].filter((id) => !this.measured.has(id)).length,
    };
  }
}

/** How many runs and conversations the sessions' `units` are. */
function unitsIn(units: readonly UsageUnit[]): TokenCounts {
  const counted = new CountedUnits();
  for (const unit of units) counted.addSession(unit, true);
  return counted.counts();
}

/** Every stop cause's slot: the causes are a closed list, so it holds for any record. */
const STOP_CAUSE_SLOTS = slotsOf(STOP_CAUSES);

/** The sessions that started, were read or used a model between two times, each with all its usage readings, a row per reading, or one with none. */
const SESSION_USAGE_SQL = `
SELECT s.id, s.conversation_id, s.host, s.role, s.started_at, s.ended_at, s.cost, s.amount, s.billing, s.provider, e.at, json_extract(e.data, '$.usage_delta') AS delta
FROM sessions s LEFT JOIN events e ON e.record_kind = 'session' AND e.record_id = s.id
  AND json_type(e.data, '$.usage_delta') = 'array'
WHERE (s.started_at >= ?1 AND s.started_at < ?2)
  OR s.id IN (SELECT record_id FROM events WHERE record_kind = 'session' AND at >= ?1 AND at < ?2 AND json_type(data, '$.usage_delta') = 'array')
  OR EXISTS (SELECT 1 FROM json_tree(s.cost) WHERE key = 'firstUsedAt' AND atom >= ?1 AND atom < ?2)
ORDER BY s.id, e.id`;

/** A session as the token figures read it: the unit it counts under, what it used on each of a period's days, nothing when it was not measured, its amount on those days, and whether a total stands on one of them though the session went on past it. */
type SessionUsage = SessionValues & { id: string; unit: UsageUnit; host: string; startDay: string | null; used: Array<{ day: string; cost: ModelUsage[] }>; amount: BilledAmount; isUndated: boolean };

const totalOf = (usage: ModelUsage) => usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;

const USAGE_KINDS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;
/** `lastAt` is the last use of a total the cost does not split into parts, null when the cost does not say it. */
type TimedUsage = { at: string; usage: ModelUsage; lastAt?: string | null };

const isInstant = (text: string | undefined): text is string => text !== undefined && Number.isFinite(Date.parse(text));

/** What a session's cost holds beyond its readings, usage recorded before sessions kept them: from its oldest parts, each at its own time, else at the model's first use, else at the session's start. */
function unaccountedUsage(cost: readonly ModelUsage[], readings: readonly ModelUsage[], startedAt: string): TimedUsage[] {
  const read = new TokensPerModel();
  read.add([...readings]);
  const byModel = new Map(read.rows().map((row) => [row.model, row]));
  return cost.flatMap((total) => {
    const { model, firstUsedAt, lastUsedAt, parts = [] } = total;
    const { input, output, cacheRead, cacheWrite } = byModel.get(model) ?? noTokens();
    const left = {
      inputTokens: Math.max(0, total.inputTokens - input),
      outputTokens: Math.max(0, total.outputTokens - output),
      cacheReadTokens: Math.max(0, total.cacheReadTokens - cacheRead),
      cacheWriteTokens: Math.max(0, total.cacheWriteTokens - cacheWrite),
    };
    const take = (at: string, most: Pick<ModelUsage, (typeof USAGE_KINDS)[number]>): TimedUsage => {
      const usage: ModelUsage = { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      for (const kind of USAGE_KINDS) {
        usage[kind] = Math.min(left[kind], most[kind]);
        left[kind] -= usage[kind];
      }
      return { at, usage };
    };
    const oldestFirst = [...parts].sort((a, b) => Date.parse(a.firstUsedAt) - Date.parse(b.firstUsedAt));
    return [...oldestFirst.map((part) => take(part.firstUsedAt, part)), { ...take(isInstant(firstUsedAt) ? firstUsedAt : startedAt, left), lastAt: isInstant(lastUsedAt) ? lastUsedAt : null }];
  });
}

/** One model's tokens on one place, a day or an hour, and one UTC day. */
type PlacedUsage = { place: string; utcDay: string; usage: ModelUsage };

const daysApart = (one: string, other: string) => Math.abs(dayCount(one, other) - 1);

/** The nearest UTC day first, the later of two as near, since a reading comes after the use it counts; on one UTC day, the local day of its name, then the earliest place. */
function nearestFirst(placed: readonly PlacedUsage[], utcDay: string): PlacedUsage[] {
  const distance = (one: PlacedUsage) => daysApart(utcDay, one.utcDay);
  const isNamesake = (one: PlacedUsage) => Number(dayOfPlace(one.place) === utcDay);
  return [...placed].sort((a, b) => distance(a) - distance(b) || b.utcDay.localeCompare(a.utcDay) || isNamesake(b) - isNamesake(a) || a.place.localeCompare(b.place));
}

/** All of a session's tokens per model, place and UTC day, in order of place. A reading that corrects an earlier one holds negative counts: they come off the tokens beside them, then off the nearest, so none is left below zero. */
function placedUsage(timed: readonly TimedUsage[], placeOf: (at: string) => string): PlacedUsage[] {
  const held = new Map<string, PlacedUsage>();
  for (const { at, usage } of timed) {
    const place = placeOf(at);
    const utcDay = dayAt(at, 0)!;
    const key = JSON.stringify([usage.model, place, utcDay]);
    let into = held.get(key);
    if (into === undefined) held.set(key, (into = { place, utcDay, usage: { model: usage.model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } }));
    for (const kind of USAGE_KINDS) into.usage[kind] += usage[kind];
  }
  const placed = [...held.values()];
  for (const one of placed) {
    for (const kind of USAGE_KINDS.filter((kind) => one.usage[kind] < 0)) {
      for (const other of nearestFirst(placed.filter(({ usage }) => usage.model === one.usage.model && usage[kind] > 0), one.utcDay)) {
        const taken = Math.min(-one.usage[kind], other.usage[kind]);
        other.usage[kind] -= taken;
        one.usage[kind] += taken;
      }
      one.usage[kind] = Math.max(0, one.usage[kind]);
    }
  }
  return placed.filter(({ usage }) => totalOf(usage) > 0).sort((a, b) => a.place.localeCompare(b.place));
}

/** The amount day that use on `utcDay` belongs to: its own, else the nearest, the earlier of two as near, since a reading comes after the use it counts. */
const amountDayOf = (utcDay: string, amountDays: readonly string[]): string | undefined =>
  [...amountDays].sort((a, b) => daysApart(a, utcDay) - daysApart(b, utcDay) || a.localeCompare(b))[0];

/** One model's tokens on each place, in order of place. */
function usageByPlace(placed: readonly PlacedUsage[]): Map<string, ModelUsage> {
  const byPlace = new Map<string, ModelUsage>();
  for (const { place, usage } of placed) {
    const held = byPlace.get(place);
    const added = { ...usage };
    if (held !== undefined) for (const kind of USAGE_KINDS) added[kind] += held[kind];
    byPlace.set(place, added);
  }
  return byPlace;
}

/**
 * A session's amount on the places of its tokens. An amount is kept by UTC day, whose tokens can stand on several
 * places, so a line is divided over all that hold tokens of its day, by what they weigh at the line's own prices:
 * this prices nothing, it divides an amount the record holds. A day no tokens belong to goes to the nearest UTC day
 * with tokens. A missing part is on each place of its day too, and one that names no day where the session first
 * used the model. A part of a model with no tokens is at the session's start.
 */
function placedAmount({ lines, missing }: BilledAmount, placed: readonly PlacedUsage[], startPlace: string, pricesWithIds: (ids: readonly number[]) => PriceRow[]): Pick<BilledAmount, "lines" | "missing"> {
  const placesOfDay = new Map<string, Map<string, Map<string, ModelUsage>>>();
  for (const model of new Set([...lines, ...missing].map((part) => part.model))) {
    const ofModel = placed.filter(({ usage }) => usage.model === model);
    const days = [...new Set([...lines, ...missing].flatMap((part) => (part.model === model && part.day !== undefined ? [part.day] : [])))];
    const owned = ofModel.map((one) => ({ one, day: amountDayOf(one.utcDay, days) }));
    placesOfDay.set(model, new Map(days.map((day) => {
      const own = owned.filter((use) => use.day === day).map(({ one }) => one);
      const nearest = nearestFirst(ofModel, day)[0]?.utcDay;
      return [day, usageByPlace(own.length > 0 ? own : ofModel.filter(({ utcDay }) => utcDay === nearest))];
    })));
  }
  return {
    lines: lines.flatMap((line) => {
      const places = placesOfDay.get(line.model)!.get(line.day)!;
      if (places.size < 2) return [{ ...line, day: [...places.keys()][0] ?? startPlace }];
      const shares = sharesOfLine(line, [...places.values()], pricesWithIds(line.prices));
      return [...places.keys()].map((day, i) => ({ ...line, ...shares[i]!, day }));
    }),
    missing: missing.flatMap((part) => {
      const places = part.day === undefined ? placed.filter(({ usage }) => usage.model === part.model).slice(0, 1).map(({ place }) => place) : [...placesOfDay.get(part.model)!.get(part.day)!.keys()];
      return (places.length === 0 ? [startPlace] : places).map((day) => ({ ...part, day }));
    }),
  };
}

/** A pull request's lead time, the day that places it in the period, and when it merged. */
type PullRequestLead = PullRequestLeadTime & { day: string; mergedAt: string | null };
const figureChange = (measure: CompareMeasure, before: IntervalValue, after: IntervalValue): MeasureChange =>
  before.tally && after.tally ? amountChange({ ...before, tally: before.tally }, { ...after, tally: after.tally }) : clearChange(measure, before, after);
const DONE_NAMES_SQL = DONE_NAMES.map((name) => `'${name}'`).join(", ");

/**
 * The days of an Insights read, the buckets a chart over time draws them in, `bucketOf` giving the bucket
 * each place, a day or, by the hour, an hour, is in, and the instants worth asking SQL for, a day wider on each side so
 * no offset loses a row; the rows are then kept by their place, which each holds as its `day`. `recordStart` is the record's first day. `keeps` tells whether the intents chosen keep a row.
 */
type InsightWindow = { granularity: Granularity; period: DayRange; recordStart: string; buckets: TimeBucket[]; bucketOf: Map<string, number>; since: string; until: string; tzOffset: number; filters: InsightFilters; keeps: (work: WorkRef) => boolean; models: ModelList };

/** The place of `instant` in the window, null when it is outside it. */
function placeIn(window: InsightWindow, instant: string): string | null {
  const place = placeAt(instant, window.tzOffset, window.granularity);
  return place !== null && window.bucketOf.has(place) ? place : null;
}

/** The whole column a place is in, though the period may cut it short: its week's Monday by the week, else the place itself. */
const columnOf = (place: string, granularity: Granularity): string => (granularity === "week" ? mondayOf(place) : place);

const isInWindow = (window: InsightWindow, instant: string): boolean => placeIn(window, instant) !== null;

const mostHeldFirst = (options: Iterable<InsightFilterOption>): InsightFilterOption[] =>
  [...options].sort((a, b) => b.runs + b.conversations - a.runs - a.conversations || (a.value === null ? 1 : b.value === null ? -1 : a.value.localeCompare(b.value)));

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

/** Whether each pull request or task that `reviews`, oldest first, judged passed its first one. A review of nothing named, or with no verdict, is in none, and one of a whole branch in no pull request yet is counted apart. */
function firstReviewsOf(reviews: readonly Row[], works: WorkBindings): { passed: boolean[]; notInPullRequest: number } {
  const passed = new Map<string, boolean>();
  let notInPullRequest = 0;
  for (const { verdict, feature_id: featureId, task_id: taskId, bound_work: work } of reviews) {
    if ((featureId === null && taskId === null) || (verdict !== VERDICT_PASS && verdict !== VERDICT_FAIL)) continue;
    const judged = featureId === null ? String(taskId) : works.pullRequestOf(work)?.id;
    if (judged === undefined) notInPullRequest += 1;
    else if (!passed.has(judged)) passed.set(judged, verdict === VERDICT_PASS);
  }
  return { passed: [...passed.values()], notInPullRequest };
}

const commandsOf = (check: Row) => parseJson(check.commands, []) as CheckCommand[];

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

  /** The period's days at the scope's offset, none before the record's first day, where All Time starts; its whole length, those days included, chooses what a chart draws a column for. A record with no first day has the period's last day alone. A read of several periods takes the list of models once and hands it to each. `drawnFrom` draws the days from it on, whether or not the record had begun. */
  private insightWindow(scope: InsightScope, models = this.reader.modelList(), drawnFrom?: string): InsightWindow {
    const { period, tzOffset } = scope;
    const recordStart = this.firstDay(tzOffset) ?? period.to;
    const from = firstDayOf(period, recordStart);
    const days = daysBetween(drawnFrom ?? (from < recordStart ? recordStart : from), period.to);
    const startOf = (day: string) => Date.parse(`${day}T00:00:00.000Z`) - tzOffset * MINUTE_MS;
    const since = new Date(startOf(days[0] ?? period.to) - DAY_MS).toISOString();
    const until = new Date(startOf(addDays(period.to, 1)) + DAY_MS).toISOString();
    const granularity = scope.granularity ?? defaultGranularity(dayCount(from, period.to));
    const buckets = timeBuckets(days, granularity);
    const bucketOf = new Map(buckets.flatMap((bucket, i) => (granularity === "hour" ? [bucket.from] : daysBetween(bucket.from, bucket.to)).map((place) => [place, i] as const)));
    return { granularity, period: { from, to: period.to }, recordStart, buckets, bucketOf, since, until, tzOffset, filters: scope.filters, keeps: intentFilter(this.reader.db, scope.filters.intent), models };
  }

  /** The window of a compared period, which draws the days before the record's first one too, unless they are too many. */
  private comparedWindow(scope: InsightScope, heldFrom: string | null): { window: InsightWindow; isCut: boolean } {
    const { from, to } = scope.period;
    const isCut = from !== null && dayCount(from, heldFrom !== null && heldFrom < to ? heldFrom : to) > MAX_COMPARED_DAYS_BEFORE_RECORD;
    return { window: this.insightWindow(scope, undefined, from === null || isCut ? undefined : from), isCut };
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
   * The sessions the window's filters keep, each with the usage of the chosen models on the
   * window's days and its amount there: what each reading added, on the day it was observed, and what no reading
   * accounts for, on the days the cost says it was used. The whole session is placed first and cut to the window after,
   * so its amount leaves a period only with its day. Use from before the record's first day, which no period
   * draws, is on the session's start day. A session with no usage at all is not measured, on its start day.
   * One in no conversation, a worker's or a reviewer's, has its usage on its run, so it is here only with a cost of its own.
   * None with a repo, an effort or an intent chosen: a session names none of them.
   */
  private sessionsInWindow(window: InsightWindow, repo: string | undefined): SessionUsage[] {
    const { filters } = window;
    if (repo !== undefined || filters.effort.length > 0) return [];
    const rows = this.reader.all(SESSION_USAGE_SQL, window.since, window.until);
    const recorded = new Map<string, { id: string; conversation: string | null; host: string; role: string; vendor: string | null; billing: string; startedAt: string; endedAt: string | null; cost: ModelUsage[] | null; amount: BilledAmount | null; readings: Array<{ at: string; cost: ModelUsage[] }> }>();
    for (const row of rows) {
      const id = String(row.id);
      let session = recorded.get(id);
      if (session === undefined) recorded.set(id, (session = { id, conversation: row.conversation_id === null ? null : String(row.conversation_id), host: String(row.host), role: String(row.role), vendor: servedBy(row as VendorSource, this.reader.subscriptionVendors), billing: billedName(billedOf(row as BillingSource)), startedAt: String(row.started_at), endedAt: row.ended_at === null ? null : String(row.ended_at), cost: measuredCost(row), amount: storedAmount(row), readings: [] }));
      const added = measuredCost({ cost: row.delta });
      if (added !== null && typeof row.at === "string") session.readings.push({ at: row.at, cost: added });
    }
    let prices: Map<number, PriceRow> | undefined;
    /** Read at the first line that is on several places, those of every session at once. */
    const pricesWithIds = (ids: readonly number[]): PriceRow[] => {
      prices ??= new Map(this.reader.store.prices.pricesWithIds([...new Set([...recorded.values()].flatMap(({ amount }) => amount?.lines.flatMap((line) => line.prices) ?? []))]).map((row) => [row.id, row]));
      return ids.flatMap((id) => prices!.get(id) ?? []);
    };
    return [...recorded.values()].flatMap(({ id, conversation, host, role, vendor, billing, startedAt, endedAt, cost, amount, readings }): SessionUsage[] => {
      const keeps = (...models: string[]) => sessionPassesFilters({ role, vendor, billing, models: models.map((id) => window.models.levelsOf(id)) }, filters);
      const placeOf = (at: string) => placeAt(at, window.tzOffset, window.granularity)!;
      const startPlace = placeOf(startedAt);
      const startDay = window.bucketOf.has(startPlace) ? startPlace : null;
      const timed: TimedUsage[] = [...readings.flatMap(({ at, cost: added }) => added.map((usage) => ({ at, usage }))), ...unaccountedUsage(cost ?? [], readings.flatMap((reading) => reading.cost), startedAt)];
      const usePlaceOf = (at: string) => {
        const place = placeOf(at);
        return dayOfPlace(place) < window.recordStart ? startPlace : place;
      };
      const placed = placedUsage(timed, usePlaceOf);
      const isShown = ({ model, day }: { model: string; day?: string }) => day !== undefined && window.bucketOf.has(day) && keeps(model);
      const whole = placedAmount(amount ?? { lines: [], missing: [], billing: null }, placed, startPlace, pricesWithIds);
      const shown: BilledAmount = { lines: whole.lines.filter(isShown), missing: whole.missing.filter(isShown), billing: amount?.billing ?? null };
      const isUndated = timed.some(({ at, usage, lastAt }) => {
        const last = lastAt === undefined ? null : (lastAt ?? endedAt);
        return last !== null && totalOf(usage) > 0 && isShown({ model: usage.model, day: usePlaceOf(at) }) && columnOf(placeOf(last), window.granularity) > columnOf(usePlaceOf(at), window.granularity);
      });
      const usedOn = new Map<string, ModelUsage[]>();
      for (const { place, usage } of placed) if (isShown({ model: usage.model, day: place })) usedOn.set(place, [...(usedOn.get(place) ?? []), usage]);
      for (const { day } of shown.lines) if (!usedOn.has(day)) usedOn.set(day, []);
      const unused = startDay !== null && placed.length === 0 && keeps() && (conversation !== null || cost !== null);
      if (unused && cost !== null && !usedOn.has(startDay)) usedOn.set(startDay, []);
      if (usedOn.size === 0 && !unused) return [];
      const used = [...usedOn].map(([day, cost]) => ({ day, cost }));
      return [{ id, unit: conversation === null ? { conversation, session: id } : { conversation }, host, role, vendor, billing, startDay, models: [...new Set(used.flatMap((entry) => entry.cost.map((usage) => usage.model)))].map((id) => window.models.levelsOf(id)), used, amount: shown, isUndated }];
    });
  }

  /**
   * The values each filter offers: those the period's runs in the repo and its conversations hold,
   * with how many of each hold them, a conversation once when any of its sessions does, under the other filters, and every chosen value even when none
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
        if (option === undefined) options.set(value, (option = { value, runs: 0, conversations: 0 }));
        return option;
      };
      const holders = new Map<string | null, UsageUnit[]>();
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
            optionOf(value);
            if (sessionPassesFilters({ ...session, models }, scope.filters, dimension)) holders.set(value, [...(holders.get(value) ?? []), session.unit]);
          }
        }
        for (const [value, units] of holders) {
          const held = unitsIn(units);
          optionOf(value).runs += held.runs;
          optionOf(value).conversations = held.conversations;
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
      const ofNone = unitsIn(sessions.filter(({ session }) => sessionPassesFilters(session, scope.filters, "intent")).map(({ session }) => session.unit));
      return mostHeldFirst([...new Set([null, ...ofIssues, ...ofRuns, ...scope.filters.intent])].map((value) => ({ value, runs: ofRuns.filter((id) => id === value).length + (value === null ? ofNone.runs : 0), conversations: value === null ? ofNone.conversations : 0 })));
    };
    return { role: optionsOf("role"), vendor: optionsOf("vendor"), family: optionsOf("family"), model: optionsOf("model"), model_id: optionsOf("model_id"), effort: optionsOf("effort"), billing: optionsOf("billing"), intent: intentOptions(), intents: intents.all };
  }

  /**
   * Tokens per model in each bucket of the period, over the measured runs and conversations the filters
   * keep: a run's in the bucket it started in, a conversation's in each bucket its usage was observed or, before it was read as it went, first used in. A
   * conversation counts once in every bucket it used tokens in, and once in the totals.
   */
  insightTokens(scope: InsightScope, window = this.insightWindow(scope)): InsightTokens {
    const held = window.buckets.map((bucket) => ({ bucket, units: new CountedUnits(), ofRuns: new CountedTokens(), ofSessions: new Map<string, CountedTokens>(), amounts: [] as AmountUse[] }));
    const all = new CountedUnits();
    let undatedSessions = 0;
    const heldOn = (day: string) => held[window.bucketOf.get(day)!]!;
    for (const run of this.runsInWindow(window, scope.repo, "r.cost, r.usage_source, r.amount, r.billing")) {
      const into = heldOn(run.day);
      const cost = measuredCost(run);
      const stored = storedAmount(run);
      into.amounts.push(useOfRun(heldAmountOf(stored)));
      for (const units of [all, into.units]) units.addRun(cost !== null);
      if (cost === null) continue;
      into.ofRuns.add(cost, { conversation: null }, (model) => heldAmountOf(stored, (part) => part.model === model));
    }
    for (const session of this.sessionsInWindow(window, scope.repo)) {
      const { unit } = session;
      all.addSession(unit, session.used.length > 0);
      if (session.isUndated) undatedSessions += 1;
      if (session.used.length === 0) {
        heldOn(session.startDay!).units.addSession(unit, false);
        heldOn(session.startDay!).amounts.push({ ...unit, amount: null, isEmpty: true });
      }
      const perBucket = new Map<(typeof held)[number], ModelUsage[]>();
      for (const { day, cost } of session.used) perBucket.set(heldOn(day), [...(perBucket.get(heldOn(day)) ?? []), ...cost]);
      for (const [into, cost] of perBucket) {
        into.units.addSession(unit, true);
        let ofRole = into.ofSessions.get(session.role);
        if (ofRole === undefined) into.ofSessions.set(session.role, (ofRole = new CountedTokens()));
        const isHere = ({ day }: { day?: string }) => day !== undefined && heldOn(day) === into;
        ofRole.add(cost, unit, (model) => heldAmountOf(session.amount, (part) => part.model === model && isHere(part)));
        into.amounts.push({ ...unit, amount: heldAmountOf(session.amount, isHere), isEmpty: cost.length === 0 });
      }
    }
    return {
      granularity: window.granularity,
      minSample: MIN_SAMPLE,
      amount: usageAmountOf(held.flatMap((h) => h.amounts)),
      buckets: held.map(({ bucket, units, ofRuns, ofSessions, amounts }) => ({
        ...bucket,
        ...units.counts(),
        amount: usageAmountOf(amounts),
        models: ofRuns.rows().map((row) => ({ ...row, runs: row.amount.runs })),
        mainModels: [...ofSessions].flatMap(([role, ofRole]) => ofRole.rows().map((row) => ({ role, ...row, conversations: row.amount.conversations }))),
      })),
      ...all.counts(),
      undatedSessions,
      conversationsLeftOut: conversationsLeftOut(scope),
    };
  }

  /**
   * How many reviewed pull requests and tasks passed their first review, and how many check runs passed. A review a
   * rebase carried to a new commit is no review here. The filters keep the reviews whose reviewer
   * run they keep; a check run names no run, so the check runs take only the intent.
   */
  private passRates(window: InsightWindow, repo: string | undefined, works: WorkBindings) {
    const reviews = this.reviewsInWindow(window, repo, `v.id, v.verdict, v.feature_id, v.task_id, ${REVIEW_WORK} AS bound_work`).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const { passed, notInPullRequest } = firstReviewsOf(reviews, works);
    const results = this.checksInWindow(window, repo, "c.result", ["c.result IS NOT NULL"]).map((check) => check.result);
    return {
      verdicts: reviews.filter(({ verdict }) => verdict === VERDICT_PASS || verdict === VERDICT_FAIL).length,
      notInPullRequest,
      reviewed: passed.length,
      passedFirst: passed.filter(Boolean).length,
      checkRuns: results.length,
      checksPassed: results.filter((result) => result === CHECK_PASSED).length,
    };
  }

  /** How often work passes first time and where it fails, each figure over the period's rows. */
  insightQuality(scope: InsightScope): InsightQuality {
    const window = this.insightWindow(scope);
    const works = this.work.workBindings();
    return {
      minSample: MIN_SAMPLE,
      firstChecks: this.firstChecks(window, scope.repo),
      rework: this.rework(window, scope.repo, works),
      remoteFailures: this.remoteFailures(window, scope.repo, works),
      rerunTasks: this.rerunTasks(window, scope.repo),
      reviewFailures: this.reviewFailures(window, scope.repo, works),
      failingChecks: this.failingChecks(window, scope.repo),
      expensiveTasks: this.expensiveTasks(window, scope.repo),
      stoppedRuns: this.stoppedRuns(window, scope.repo),
    };
  }

  /** Each task once, in the period its first check run started in. A first check run with no result, or whose commands did not run, is not measured. */
  private firstChecks(window: InsightWindow, repo: string | undefined): FirstChecks {
    const counts = { tasks: 0, passed: 0, failedWork: 0, failedSetup: 0, notMeasured: 0 };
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
    return { ...counts, interval: wilsonInterval(counts.passed, counts.tasks) };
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
    return { amount: usageAmountOf([...byTask.values()].flatMap((task) => task.amounts)), tasks: listed(measured), byAmount: listed(byAmount), measuredTasks: measured.length, notPriced: tasks.length - byAmount.length, notMeasured, withoutTask };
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

    const checked = this.checksInWindow(window, repo, "c.task_id", [FIRST_CHECK_RUN]).map((check) => String(check.task_id));

    const byPullRequest = this.reviewedPullRequests(window, repo, works);
    const notInPullRequest = (byPullRequest.get(null) ?? []).filter((review) => inPeriod(review.created_at)).length;
    const pullRequests = [...byPullRequest].filter(([id, held]) => id !== null && inPeriod(held[0]!.created_at));
    const pullRequestsReopened = pullRequests.filter(([id]) => works.tasksOf.get(id)?.some((task) => reopened.has(task.id)));

    const movesInPeriod = moves.filter((move) => inPeriod(move.at) && window.keeps({ issue: move.issueId }));
    return {
      tasks: {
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

  /** Every review of a whole branch the intents chosen keep, oldest first, by the pull request it judged, under null while its work is in none. */
  private reviewedPullRequests(window: InsightWindow, repo: string | undefined, works: WorkBindings): Map<string | null, Row[]> {
    const reviews = this.reader.allIn(repo, `SELECT v.created_at, v.verdict, v.feature_id, ${REVIEW_WORK} AS bound_work ${REVIEW_FROM}`, REVIEW_IN_REPO, WHOLE_BRANCH_REVIEWS, "ORDER BY v.id").filter((review) => window.keeps({ feature: review.feature_id }));
    return Map.groupBy(reviews, (review) => works.pullRequestOf(review.bound_work)?.id ?? null);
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

  /** The passed reviews of a pull request in the window, each with the failed remote checks on its commit and whether one failed after it, and how many passed reviews are of work in no pull request yet. */
  private passedReviews(window: InsightWindow, repo: string | undefined, checks: FailedRemoteCheck[], works: WorkBindings) {
    const passed = this.inWindow(window, repo, `SELECT v.created_at AS at, v.feature_id, v.commit_sha, ${REVIEW_WORK} AS bound_work ${REVIEW_FROM}`, REVIEW_IN_REPO, "v.created_at", [...WHOLE_BRANCH_REVIEWS, `v.verdict = '${VERDICT_PASS}'`]).filter((review) =>
      window.keeps({ feature: review.feature_id }),
    );
    const failuresOn = Map.groupBy(checks.flatMap((check) => check.pull_requests.map((held) => ({ id: check.id, on: JSON.stringify([held.id, held.head_commit]) }))), ({ on }) => on);
    const escapedAt = new Map(checks.filter((check) => check.escaped_review).map((check) => [check.id, Date.parse(check.ended_at ?? check.recorded_at)]));
    const reviews = passed.flatMap((review) => {
      const pullRequest = works.pullRequestOf(review.bound_work);
      if (pullRequest === null) return [];
      const at = String(review.at);
      const failures = failuresOn.get(JSON.stringify([pullRequest.id, review.commit_sha])) ?? [];
      return [{ at, commit: String(review.commit_sha), pullRequest, failures, failedAfter: failures.some(({ id }) => (escapedAt.get(id) ?? Number.NEGATIVE_INFINITY) >= Date.parse(at)) }];
    });
    return { reviews, notInPullRequest: passed.length - reviews.length };
  }

  private pullRequestReviewsPassed(window: InsightWindow, repo: string | undefined, checks: FailedRemoteCheck[], works: WorkBindings, recorded: (held: ReadonlyArray<BoundPullRequest | null>) => boolean): PullRequestReviewsPassed {
    const { reviews, notInPullRequest } = this.passedReviews(window, repo, checks, works);
    const failed = reviews.filter((review) => review.failures.length > 0);
    const failedAfter = reviews.filter((review) => review.failedAfter);
    const measured = recorded(reviews.map((review) => review.pullRequest));
    const pullRequestsOf = (held: typeof reviews) => new Set(held.map((review) => review.pullRequest.id)).size;
    return {
      failed: recordedRateOf(failed.length, reviews.length, measured),
      pullRequests: pullRequestsOf(reviews),
      pullRequestsFailed: pullRequestsOf(failed),
      failedAfter: recordedRateOf(failedAfter.length, reviews.length, measured),
      pullRequestsFailedAfter: pullRequestsOf(failedAfter),
      notInPullRequest,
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

  /** How work flows: lead time and the backlog over the period, and what waits on the user now, with each feature branch's tip read from git in the project at `projectDir`. */
  insightFlow(projectDir: string, scope: InsightScope, milestone?: string): InsightFlow {
    const window = this.insightWindow(scope);
    const timelines = this.issueTimelines(window, scope.repo);
    return {
      granularity: window.granularity,
      minSample: MIN_SAMPLE,
      leadTime: this.leadTimes(window, scope.repo),
      waiting: this.waitingOnHuman(projectDir, scope.repo, window.keeps),
      backlog: { buckets: backlogOf([...timelines.byIssue.values()], window.buckets, timelines.heldFrom), milestones: this.milestoneBacklogs(window, scope.repo, timelines), issues: issuesChangedIn([...timelines.byIssue.values()], window.buckets, timelines.heldFrom), notMeasured: timelines.notMeasured },
      statusToday: this.statusToday(scope.repo, window.keeps),
      burnUp: this.burnUp(window, scope.repo, timelines, milestone),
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
          mergedAt,
        },
      ];
    });
    const unbound = started.filter((task) => task.state !== ABANDONED && works.pullRequestOf(task.id) === null && isInWindow(window, String(task.at)) && window.keeps({ issue: task.issue_id }));
    return { leads, notInPullRequest: unbound.length };
  }

  private leadTimes(window: InsightWindow, repo: string | undefined): LeadTimes {
    const { leads, notInPullRequest } = this.pullRequestLeads(window, repo, this.work.workBindings());
    const pullRequests = leads.map(({ day: _, mergedAt: _merged, ...lead }) => lead);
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

  /** The period's stopped runs by cause. */
  insightOutcomes(scope: InsightScope): InsightOutcomes {
    const counts = new Map<StopCause, number>(STOP_CAUSES.map((cause) => [cause, 0]));
    let notMeasured = 0;
    for (const { stop_cause: cause } of this.runsInWindow(this.insightWindow(scope), scope.repo, "r.outcome, r.stop_cause").filter((run) => run.outcome === STOPPED)) {
      const held = counts.get(cause as StopCause);
      if (held === undefined) notMeasured += 1;
      else counts.set(cause as StopCause, held + 1);
    }
    return { minSample: MIN_SAMPLE, causes: [...counts].map(([cause, runs]) => ({ cause, slot: STOP_CAUSE_SLOTS.get(cause)!, runs })), notMeasured };
  }

  private workIssues(repo: string | undefined): LabelledIssue[] {
    const spelled = typeSpelling(this.reader);
    return this.reader.allIn(repo, "SELECT i.id, i.type, i.labels FROM issues i", ISSUE_OR_ITS_TASK_IN_REPO, [], "ORDER BY i.id").map((issue) => {
      const labels = parseJson(issue.labels, []);
      return { id: String(issue.id), type: issue.type ? spelled(String(issue.type)) : null, labels: Array.isArray(labels) ? labels.map(String) : [] };
    });
  }

  insightCost(scope: InsightScope): InsightCost {
    const window = this.insightWindow(scope);
    const everyRun = this.costRuns(scope.repo, window);
    const runs = everyRun.filter((run) => isInWindow(window, run.startedAt));
    const ownRuns = Map.groupBy(everyRun.filter((run) => run.taskId !== null), (run) => run.taskId!);
    const worked = new Set(runs.flatMap((run) => run.taskId ?? []));
    const workedTasks = this.reader.allIn(scope.repo, "SELECT t.id, t.issue_id, t.state FROM tasks t", TASK_IN_REPO, [], "ORDER BY t.id").filter((task) => worked.has(String(task.id)));
    const tasks = workedTasks.map((task): CostTask => ({ id: String(task.id), issueId: String(task.issue_id) }));
    const issues = new Map(this.workIssues(scope.repo).map((issue) => [issue.id, issue]));
    const turns = this.taskTurns(scope.repo);
    const works = this.work.workBindings();
    return {
      minSample: MIN_SAMPLE,
      tasks: taskCostsOf(tasks, ownRuns, issues),
      pullRequests: pullRequestCostsOf(this.mergedPullRequests(window, scope.repo, works), ownRuns, workedTasks.filter((task) => deliveryOf(String(task.state), works.pullRequestOf(task.id)) === "none").length),
      rework: reworkCostsOf(runs, turns),
    };
  }

  /** Every run the filters keep, whenever it ran, under the task it is an own run of: the one it worked on, or the one its review judged. */
  private costRuns(repo: string | undefined, { filters, keeps, models }: InsightWindow): CostRun[] {
    return this.reader.allIn(repo, `SELECT r.started_at, r.cost, r.usage_source, r.amount, r.billing, COALESCE(r.task_id, vt.id) AS own_task_id, ${INTENT_ISSUE}, ${dimensionColumns("r")}${RUN_FROM}`, RUN_IN_REPO, [], "ORDER BY r.id")
      .filter((run) => passesFilters(this.reader.dimensionsOf(run, models), filters) && keeps({ issue: run.intent_issue_id }))
      .map((run) => {
        const { model_id: model } = this.reader.dimensionsOf(run, models);
        const cost = measuredCost(run);
        return {
          startedAt: String(run.started_at),
          model,
          taskId: run.own_task_id as string | null,
          tokens: cost === null ? null : cost.reduce((sum, usage) => sum + totalOf(usage), 0),
          amount: heldAmountOf(storedAmount(run)),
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
      return [{ id: String(pull.id), url: String(pull.url), name: titleOf(pull as Pick<BoundPullRequest, "title" | "url">), mergedAt: pull.at, mergedOn: dayAt(pull.at, window.tzOffset)!, taskIds: (works.tasksOf.get(String(pull.id)) ?? []).map((task) => task.id) }];
    });
  }

  /** The pivot over the runs the filters keep, in the period or, when `compared` is given, in each period, Period 1 first. */
  insightExplore(scope: InsightScope, pivot: Pivot, compared?: ComparedWith): InsightExplore {
    const models = this.reader.modelList();
    const windows = (compared === undefined ? [scope.period] : [compared.baseline, scope.period, ...compared.later]).map((period) => this.insightWindow({ ...scope, period, granularity: "day" }, models));
    const issues = this.issuesById();
    const intents = workIntents(this.reader.db);
    const works = this.work.workBindings();
    const runs = windows.map((window) => this.exploredRuns(window, scope.repo, issues, intents, works));
    return { periods: windows.map((window) => window.period), ...pivotOf(this.reader.db, runs, pivot) };
  }

  /** Every issue, whichever repo it is in, as a run may be for an issue of another repo. */
  private issuesById(): ReadonlyMap<string, LabelledIssue> {
    return new Map(this.workIssues(undefined).map((issue) => [issue.id, issue]));
  }

  private exploredRuns(window: InsightWindow, repo: string | undefined, issues: ReadonlyMap<string, LabelledIssue>, intents: WorkIntents, works: WorkBindings): ExploredRun[] {
    const columns = `r.task_id, r.host, r.started_at, r.ended_at, r.tool_calls, r.cost, r.usage_source, r.amount, r.billing, ${RUN_WORK} AS bound_work, vt.id AS reviewed_task_id,
      (SELECT path FROM repos WHERE id = COALESCE(t.repo_id, vt.repo_id, f.repo_id)) AS repo_path`;
    return this.runsInWindow(window, repo, columns).map((run): ExploredRun => {
      const tokens = tokensOf(measuredCost(run));
      const dimensions = this.reader.dimensionsOf(run, window.models);
      const pullRequest = works.pullRequestOf(run.bound_work);
      const reviewKind = pullRequest === null ? "unbound_review" : "pull_request_review";
      return {
        day: run.day,
        dimensions,
        host: (run.host as string | null) || null,
        repo: run.repo_path as string | null,
        pullRequest: pullRequest && { id: pullRequest.id, title: pullRequest.title, url: pullRequest.url },
        issue: issues.get(String(run.intent_issue_id)) ?? null,
        intent: intents.of({ issue: run.intent_issue_id })[0] ?? null,
        work: run.task_id !== null || run.reviewed_task_id !== null ? "task" : dimensions.role === REVIEWER ? reviewKind : "no_task",
        tokens: tokens && { output: tokens.output, total: allTokens(tokens), cacheRead: tokens.cacheRead },
        durationMs: durationMs(run.started_at, run.ended_at),
        toolCalls: typeof run.tool_calls === "number" ? run.tool_calls : null,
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
   * and each measure's change from Period 1. All are drawn at the one granularity comparedGranularity
   * gives them, whatever the scope's own.
   */
  insightCompare(scope: InsightScope, { baseline, later }: ComparedWith): InsightCompare {
    const works = this.work.workBindings();
    const heldFrom = this.firstDay(scope.tzOffset);
    const granularity = comparedGranularity(scope.period, { baseline, later }, heldFrom);
    const over = (period: Period) => this.comparedPeriod({ ...scope, period, granularity }, works, heldFrom);
    const first = over(baseline);
    const compared = [first, over(scope.period), ...later.map(over)];
    const held = heldFrom !== null && first.period.to >= heldFrom;
    return {
      granularity,
      minSample: MIN_SAMPLE,
      conversationsLeftOut: conversationsLeftOut(scope),
      periods: compared.map(({ period }) => period),
      heldFrom,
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
   * Whether each key figure of delivery is better, steady or worse than usual, over the whole record up to today,
   * or over the days picked against as many right before them. Each counts its items as its own card does. Only the amount counts runs, so only it takes the filters; every one takes the intent.
   */
  insightSignals(projectDir: string, scope: InsightScope, split: { before: DayRange; after: DayRange } | null = null): InsightSignals {
    const window = this.insightWindow({ ...scope, period: { from: null, to: this.today(scope.tzOffset) }, granularity: "day" });
    const held = this.signalItems(window, scope.repo);
    const { pullRequests, tasks, work, issues } = this.waitingOnHuman(projectDir, scope.repo, window.keeps);
    return {
      signals: SIGNALS.map((measure) => (split === null ? signalOf(measure, held[measure.key]) : splitSignalOf(measure, held[measure.key], split))),
      split,
      waiting: pullRequests.count + tasks.count + work.count + issues.count,
    };
  }

  /** The items each signal counts in the window, oldest first. */
  private signalItems(window: InsightWindow, repo: string | undefined): Record<SignalKey, SignalItems> {
    const works = this.work.workBindings();
    const inOrder = (rows: ReadonlyArray<{ id: string; at: string; value: number | boolean }>): SignalItem[] =>
      rows
        .flatMap(({ id, at, value }) => {
          const day = placeIn(window, at);
          return day === null ? [] : [{ id, day, value: Number(value), time: Date.parse(at) }];
        })
        .sort((a, b) => a.time - b.time || a.id.localeCompare(b.id))
        .map(({ time: _, ...item }) => item);

    const firstChecks = this.checksInWindow(window, repo, "c.task_id, c.result", [FIRST_CHECK_RUN, `c.result IN ('${CHECK_PASSED}', '${CHECK_FAILED}')`]);
    const firstReviews = [...this.reviewedPullRequests(window, repo, works)].flatMap(([id, reviews]) => (id === null ? [] : [{ id, at: String(reviews[0]!.created_at), value: reviews[0]!.verdict === VERDICT_PASS }]));
    const checks = failedRemoteChecks(this.reader.store, { repoId: this.reader.repoIdOf(repo) });
    const ranOn = this.remoteCheckRuns();
    const passedReviews = this.passedReviews(window, repo, checks, works).reviews.filter((review) => review.failures.length > 0 || ranOn(review.pullRequest.id, review.commit));
    const moves = this.reworkMoves(repo);
    const reopened = new Set(moves.map((move) => move.taskId));
    const closed = this.work.closings(repo).filter((task) => typeof task.at === "string" && window.keeps({ issue: task.issue_id }));
    const merges = this.pullRequestLeads(window, repo, works).leads.flatMap(({ id, mergeMs, mergedAt }) => (mergeMs === null || mergedAt === null ? [] : [{ id, at: mergedAt, value: mergeMs }]));

    const ownRuns = Map.groupBy(this.costRuns(repo, window).filter((run) => run.taskId !== null), (run) => run.taskId!);
    const merged = this.mergedPullRequests(window, repo, works).map((pull) => ({ ...pull, runs: pull.taskIds.flatMap((id) => ownRuns.get(id) ?? []) }));
    const values = amountValues(merged.map(({ runs }) => wholeAmount(runs)));
    const usesOfPull = new Map(merged.map(({ id, runs }) => [id, usesOf(runs)]));
    const priced = inOrder(merged.flatMap(({ id, mergedAt }, i) => (values[i] == null ? [] : [{ id, at: mergedAt, value: values[i] }])));
    return {
      firstCheckPassed: { items: inOrder(firstChecks.map((check) => ({ id: String(check.task_id), at: String(check.at), value: check.result === CHECK_PASSED }))) },
      firstReviewPassed: { items: inOrder(firstReviews) },
      remoteFailedAfterReview: { items: inOrder(passedReviews.map(({ pullRequest, at, failedAfter }) => ({ id: pullRequest.id, at, value: failedAfter }))) },
      tasksReopened: { items: inOrder(closed.map((task) => ({ id: String(task.id), at: String(task.at), value: reopened.has(String(task.id)) }))), recorded: moves.length > 0 },
      timeToMerge: { items: inOrder(merges) },
      amountPerPullRequest: { items: priced.map((item) => ({ ...item, uses: usesOfPull.get(item.id)! })) },
    };
  }

  /** Whether the record holds that remote checks ran on a pull request's commit, by a check that passed on it, or by the result of all its checks when it is the newest commit. */
  private remoteCheckRuns(): (pullRequestId: string, commit: string) => boolean {
    const keyOf = (id: unknown, commit: unknown) => JSON.stringify([id, commit]);
    const ran = this.reader.all("SELECT pull_request_id AS id, head_commit FROM passed_checks UNION SELECT id, head_commit FROM pull_requests WHERE checks NOT IN ('pending', 'expected')");
    const held = new Set(ran.map(({ id, head_commit: commit }) => keyOf(id, commit)));
    return (id, commit) => held.has(keyOf(id, commit));
  }

  /** One period of a comparison: its days, its output tokens over time, and each measure's value. */
  private comparedPeriod(scope: InsightScope, works: WorkBindings, heldFrom: string | null): { granularity: Granularity; period: ComparedPeriod; values: Record<CompareMeasureKey, IntervalValue> } {
    const { window, isCut } = this.comparedWindow(scope, heldFrom);
    const tokens = this.insightTokens(scope, window);
    const quality = this.passRates(window, scope.repo, works);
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
    const sessions = this.sessionsInWindow(window, scope.repo).flatMap(({ id, used }) => (used.length === 0 ? [] : [{ issueKey: `session ${id}`, tokens: tokensOf(used.flatMap(({ cost }) => cost))! }]));
    const tokenTotal = (valueOf: (tokens: Tokens) => number): IntervalValue => {
      const total = totalValue([...ofTokens(valueOf), ...sessions.map(({ issueKey, tokens }) => ({ issueKey, value: valueOf(tokens) }))]);
      return { ...total, basis: tokens.runs + tokens.conversations, value: total.basis === 0 ? null : total.value, conversations: tokens.conversations };
    };
    const amounts = [...runs, ...this.sessionsInWindow(window, scope.repo).map(({ id, amount }) => ({ issueKey: `session ${id}`, amount: heldAmountOf(amount) }))];
    const amountTotal = totalValue(amountIssueValues(amounts));
    const totalAmount = { ...amountTotal, basis: amountTotal.basis === 0 ? 0 : tokens.amount.priced + tokens.amount.pricedConversations, value: amountTotal.basis === 0 ? null : amountTotal.value, conversations: tokens.amount.pricedConversations, tally: tokens.amount };
    const amountPerRun = { ...meanValue(amountIssueValues(runs)), tally: usageAmountOf(runs.map((run) => useOfRun(run.amount))) };
    const durations = ofRuns((run) => run.ms);
    const buckets = tokens.buckets.map(({ models, mainModels, ...bucket }): ComparedBucket => {
      const { from, to, partial } = bucket;
      if (heldFrom === null || to < heldFrom) return { from, to, partial, outputTokens: null, runs: null, notMeasured: null, conversations: null, conversationsNotMeasured: null, amount: null };
      const output = [...models, ...mainModels].reduce((sum, m) => sum + m.output, 0);
      const noneMeasured = bucket.runs + bucket.conversations === 0 && bucket.notMeasured + bucket.conversationsNotMeasured > 0;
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
    const hasData = runs.length > 0 || tokens.conversations + tokens.conversationsNotMeasured > 0 || closed.basis > 0 || quality.verdicts > 0 || quality.checkRuns > 0;
    const period = { amount: tokens.amount, ...window.period, hasData, isCut, notInPullRequest: quality.notInPullRequest, runs: tokens.runs, notMeasured: tokens.notMeasured, conversations: tokens.conversations, conversationsNotMeasured: tokens.conversationsNotMeasured, buckets };
    return { granularity: tokens.granularity, period, values };
  }
}

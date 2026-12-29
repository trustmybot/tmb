// The dashboard's reads: plain SELECTs over the record's projections, on a read-only
// connection. Each returns rows in the shape the web pages show, snake_case as stored, with
// `created_by` parsed back into its actor and an `author` name for display.
import type { Database } from "bun:sqlite";
import {
  type ActivitySource,
  type Actor,
  type Connections,
  runLastEventAt,
  runSigns,
  sessionLiveness,
  type SessionSigns,
  DONE,
  type ExceptionCause,
  type FeatureTipOf,
  featureTipReader,
  FINISHED,
  HUMAN,
  labelsInForce,
  OPEN_ISSUE_STATUSES,
  PANEL_REPORT,
  readSettings,
  SettingError,
  type Settings,
  triageMarks,
  memoisedTipOf,
  type ModelUsage,
  pendingExceptions,
  PIN_LISTS,
  type PinKind,
  type PinList,
  pinsByRepo,
  pinsIn,
  type PriceRow,
  PINS_PER_LIST,
  PLANNER_ROLE,
  RENAMED_STATES,
  runCostOf,
  STOP_CAUSES,
  type StopCause,
  STOPPED,
  Store,
  tasksOfBranchReviews,
  type ToolUse,
  type UsageSource,
  ABANDONED,
  CHECK_PASSED,
  DAY_MS,
  IN_PROGRESS,
  IN_REVIEW,
  MINUTE_MS,
  REVIEWER,
  SYNTHETIC_MODEL,
  TRIAGE_LABEL,
  VERDICT_FAIL,
  VERDICT_PASS,
  WORKER,
  type ListedRemoteEdit,
  listRemoteEdits,
  remoteEditsOfIssue,
  shownPending,
  ticksToConfirm,
} from "../../engine/index.ts";
import { type AmountRow, type BilledAmount, billedAmountOf, type HeldAmount, heldAmountOf, type PriceReader, type ShownAmount, shownAmountOf, taskAmountOf, type TaskAmountTotal } from "./amounts.ts";
import { type CostRun, COST_TOKENS, type CostTask, type MergedPullRequest, type ModelCost, modelCostsOf, type PullRequestCosts, pullRequestCostsOf, type ReworkCosts, reworkCostsOf, type RoleCosts, roleCostsOf, type TaskCosts, taskCostsOf, type TaskTurns } from "./cost.ts";
import { type ChangeImpact, changeImpactOf, type ExploredRun, type Pivot, type PivotMeasure, pivotOf, type PivotResult } from "./explore.ts";
import { type Intent, intentFilter, keepsIntents, type WorkIntents, workIntents, type WorkRef } from "./intents.ts";
import { type FailedRemoteCheck, failedRemoteCheckCount, failedRemoteChecks, failedRemoteChecksOfTask, type LinkedTask, type ShownEnding, shownEnding } from "./failed-checks.ts";
import {
  addDays,
  amountChange,
  amountIssueValues,
  type AmountUse,
  type AmountValue,
  amountValues,
  type BacklogBucket,
  backlogOf,
  type BurnUpBucket,
  burnUpOf,
  CHANGE_THRESHOLDS,
  canStandUnder,
  clearChange,
  COMPARE_MEASURES,
  type CompareMeasure,
  type CompareMeasureKey,
  type ComparedWith,
  dayOfPlace,
  daysBetween,
  DEFAULT_LABEL_GROUP,
  defaultGranularity,
  type DimensionValues,
  type DurationSpread,
  durationSpreadOf,
  type Granularity,
  type HistogramBucket,
  type FilterName,
  type InsightDimension,
  type InsightFilters,
  type InsightScope,
  isPriced,
  isSetupFailure,
  issuesChangedIn,
  type IssueTimeline,
  labelGroupOf,
  listed,
  type MeasureChange,
  MIN_SAMPLE,
  type ModelChange,
  modelChangesOf,
  type ModelLevel,
  type ModelLevels,
  type ModelRun,
  type ModelSession,
  type ModelsMix,
  modelsMixOf,
  ModelList,
  isModelLevel,
  NO_MODEL_LEVELS,
  type ClosesPerDay,
  closesPerDayOf,
  rowsPerBucket,
  type RunHours,
  type RoleTokens,
  roleTokensOf,
  type RoleUse,
  runHoursOf,
  type Interval,
  type IntervalValue,
  type IssueValue,
  meanValue,
  medianValue,
  rateValue,
  SUMMARY_MEASURES,
  type SummaryMeasure,
  type SummaryMeasureKey,
  totalValue,
  type PromptRole,
  type PromptRun,
  promptVersionsOf,
  type UsageAmount,
  usageAmountOf,
  useOfRun,
  wilsonInterval,
  NO_FILTERS,
  offeredUnder,
  hasFilters,
  passesFilters,
  highPercentile,
  type HostsMix,
  hostsMixOf,
  type HostTask,
  percentile,
  placeAt,
  slotsOf,
  type Period,
  periodOverlap,
  RUN_DIMENSIONS,
  type RunDimension,
  sessionDimensionValues,
  sessionPassesFilters,
  type SessionsLeftOut,
  sessionsLeftOut,
  type SessionValues,
  type Spread,
  spreadOf,
  type TimeBucket,
  timeBuckets,
  type TimedRun,
  NEWEST_REFUSALS,
  TASK_STRIP_LIMIT,
  TOP_RERUN_TASKS,
  TOP_TOOLS,
  topWithOther,
  type WithTally,
  type WorkIssue,
  type WorkMix,
  workMixOf,
  type WorkRun,
} from "./insights.ts";
import type { LiveRun, LiveSession, LiveTask, LiveWork } from "./live-work.ts";
import { type HearingReader, type MessageFilters, messageThread, type MessageThreadDetail, messageThreads, type MessageThreads } from "./messages.ts";
import { type NamedSession, NamedSessions, type WorkPlanner } from "./named-sessions.ts";
import { billedName, billedOf, type BillingSource, NOT_RECORDED, ranAnotherModel, type RanOn, ranOn, type RanOnRow, runRanOn, servedBy, type SubscriptionVendors, type VendorSource } from "./ran-on.ts";
import { workBillings } from "./work-billings.ts";
import { type BoundPullRequest, closedIssuesByPullRequest, closingPullRequests, type IssueOfPullRequest, MERGED_ON_FEATURE_SQL, type OpenerReader, PULL_REQUEST_STATE_SQL, type PullRequestDetail, pullRequestDetail, type PullRequestRow, type PullRequestTask, pullRequestRows, taskBindings, type TaskGroup, type TasksUsage } from "./pull-request-reads.ts";
import { type Delivery, deliveryOf } from "./deliveries.ts";
import { hasRunFilters, type ListedRun, NO_RUN_FILTERS, type OfferedRuns, pageOfRuns, passesRunFilters, type RunFilters, type RunSort } from "./run-filters.ts";

export type Row = Record<string, unknown>;

const RECENT_RUNS = 10;
/** How long a feature branch's tip, as read from git, serves every Needs attention read, so the Overview tabs that poll share one run of git per branch. */
export const TIP_CACHE_MS = 1500;
/** The most runs the Overview's Live activity card lists: the running ones first, then the newest ended. */
export const LIVE_ACTIVITY_ROWS = 8;
/** GET /api/run-totals. */
export type RunTotals = { runs: number; sessions: number; days: number; checks: number; failedChecks: number; gateDecisions: number };
/** GET /api/run-list: one page of the agent runs, check runs and failed remote checks the filters keep, of the `matching` ones; `intents` are all the record's. */
export type RunList = { rows: Array<{ kind: "run" | "check"; row: Row } | { kind: "remote_check"; row: FailedRemoteCheck }>; matching: number; offered: OfferedRuns[]; intents: Intent[] };
export const LIST_LIMIT_MAX = 1000;
const LIST_LIMIT_DEFAULT = 300;

/**
 * The user, the agent's role, or tmb; the host and source stay in `created_by`. A row the syncer
 * mirrored names the remote account that wrote it, not tmb.
 */
export function authorOf(actor: Actor): string {
  if (actor.kind === "tmb" && actor.remote) return actor.remote;
  return actor.kind === "agent" ? actor.role : actor.kind;
}

function parseJson(text: unknown, fallback: unknown): unknown {
  if (typeof text !== "string") return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * A task's spec as the pages show it: the record stores it as text, which holds a JSON object for
 * a spec written as fields and plain Markdown for an older one. Anything but an object stays text.
 */
function specOf(text: unknown): unknown {
  const parsed = parseJson(text, null);
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : text;
}

/** The id of the planner's session an actor acted in; null for any other actor and for a planner the record names no session for. */
const plannerIdOf = (actor: Actor | null): string | null => (actor?.kind === "agent" && actor.role === PLANNER_ROLE && actor.session ? actor.session : null);

/** The planner's session a row's actor acted in, as plannerIdOf tells it. */
function plannerSessionOf(names: NamedSessions, actor: Actor | null): NamedSession | null {
  const id = plannerIdOf(actor);
  return id === null ? null : names.find(id);
}

/** Who made a row, whether its `created_by` was parsed or not. */
const makerOf = ({ created_by }: Row): Actor | null => (typeof created_by === "string" ? parseJson(created_by, null) : (created_by ?? null)) as Actor | null;

/** The planners' sessions that made the rows given, the newest row's first. */
const plannersThatMade = (names: NamedSessions, rows: readonly Row[]): WorkPlanner[] =>
  names.behind([...rows].sort((a, b) => (String(a.id) < String(b.id) ? 1 : -1)).map((row) => plannerIdOf(makerOf(row))));

/** The planner's session a run or a check ran under, `session` being the one it ran in; else the one that made its task. */
const plannersOfRun = (names: NamedSessions, session: unknown, taskCreatedBy: unknown): WorkPlanner[] =>
  names.behind([(typeof session === "string" ? names.plannerOver(session) : null) ?? plannerIdOf(makerOf({ created_by: taskCreatedBy }))]);

/** The session a check ran in, as whoever recorded it names it. */
function sessionOfCheck(check: Row): string | undefined {
  const actor = makerOf(check);
  return actor?.kind === "agent" ? actor.session : undefined;
}

/** The planners' sessions that made a pull request's tasks; with none of those, the one that made its feature branch. */
function plannersOfPullRequest(names: NamedSessions, tasks: readonly Row[], feature: Row | null): WorkPlanner[] {
  const ofTasks = plannersThatMade(names, tasks);
  return ofTasks.length > 0 || feature === null ? ofTasks : plannersThatMade(names, [feature]);
}

/** What a list of runs sorts its planners by; null for none. */
const plannerNameIn = ([planner]: readonly WorkPlanner[]): string | null => (planner === undefined ? null : (planner.name ?? planner.address?.replaceAll("-", " ") ?? planner.host));

/** The session of a planner's own run; null for any other role's run, whose session is the one that started it. */
const plannerSessionOfRun = (names: NamedSessions, role: unknown, session: unknown): NamedSession | null =>
  role === PLANNER_ROLE && typeof session === "string" ? names.find(session) : null;

/**
 * Parses `created_by` and any JSON columns named, and adds `author`, the user for an entry an agent recorded that carries
 * the user's decision, `author_session`, the planner's session that made the row, and `author_ran_on`, what any other
 * agent that made it ran on, by the run the row names in `own_run_id` where its read finds one.
 */
function shape(names: NamedSessions, { own_run_id = null, ...row }: Row, jsonColumns: Record<string, unknown> = {}): Row {
  const out: Row = { ...row };
  if (typeof row.created_by === "string") {
    const actor = parseJson(row.created_by, null) as Actor | null;
    out.created_by = actor;
    out.author = actor?.kind === "agent" && row.decided_by === HUMAN.kind ? HUMAN.kind : actor && authorOf(actor);
    out.author_session = plannerSessionOf(names, actor);
    out.author_ran_on = names.ranOnOf(actor, own_run_id as string | null);
  }
  for (const [column, fallback] of Object.entries(jsonColumns)) {
    if (column in row) out[column] = parseJson(row[column], fallback);
  }
  return out;
}

export function clampLimit(raw: string | null): number {
  const n = Number(raw ?? LIST_LIMIT_DEFAULT);
  return Number.isInteger(n) ? Math.min(Math.max(n, 1), LIST_LIMIT_MAX) : LIST_LIMIT_DEFAULT;
}

/**
 * A read narrowed to one repo starts with this: the chosen repo's `repos` row, found by its path,
 * which is the name the workspace settings give it. Each kind of row then belongs to it by a foreign key.
 */
const CHOSEN_REPO = "WITH chosen AS (SELECT id FROM repos WHERE path = ?) ";
const CHOSEN_ID = "(SELECT id FROM chosen)";

/**
 * Every issue, task and feature branch names its repo (schema v39); an issue from before issues did
 * got its remote's repo, else its tasks' (schema v30).
 */
const ISSUE_IN_REPO = `i.repo_id = ${CHOSEN_ID}`;
const TASK_IN_REPO = `t.repo_id = ${CHOSEN_ID}`;
/** An issue may belong to one repo and have tasks in another, whose runs a read of that repo counts. */
const ISSUE_OR_ITS_TASK_IN_REPO = `(${ISSUE_IN_REPO} OR EXISTS (SELECT 1 FROM tasks t WHERE t.issue_id = i.id AND ${TASK_IN_REPO}))`;
const FEATURE_IN_REPO = `f.repo_id = ${CHOSEN_ID}`;
const PULL_REQUEST_IN_REPO = `p.repo_id = ${CHOSEN_ID}`;

/** One condition per kind of row in a read, true when the row is in the chosen repo. */
type RepoCondition = string;

/**
 * A read's SQL and parameters: `select` with the `conditions` that hold, and, when `repo` names
 * one, `inRepo` as well, ahead of `tail`.
 */
function narrowed(repo: string | undefined, select: string, inRepo: RepoCondition, conditions: string[], tail: string): { sql: string; params: string[] } {
  const where = repo === undefined ? conditions : [...conditions, inRepo];
  const sql = `${repo === undefined ? "" : CHOSEN_REPO}${select}${where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`} ${tail}`;
  return { sql, params: repo === undefined ? [] : [repo] };
}

/** The `repos.path` of the project folder itself, which tools name as no repo. */
const PROJECT_FOLDER = ".";

/** The Issues list's rows: each issue with its repo's name, null for the project folder, its tasks, and its sub-issues from the live parent links that name it, in one grouped read. */
const ISSUE_LIST_SQL = `
SELECT i.id, i.title, i.state, i.status, i.status_category, m.title AS milestone, i.type, i.priority, i.labels, i.assignees, i.decided_by, i.created_by, i.created_at, i.updated_at, r.url AS remote, i.remote_url, i.remote_created_at, nullif(p.path, '${PROJECT_FOLDER}') AS repo,
  COALESCE(i.remote_created_at, i.created_at) AS opened_at,
  (SELECT count(*) FROM tasks t WHERE t.issue_id = i.id) AS task_count,
  (SELECT count(*) FROM tasks t WHERE t.issue_id = i.id AND t.state = 'done') AS tasks_done,
  (SELECT count(*) FROM comments d WHERE d.issue_id = i.id) AS comment_count,
  COALESCE(s.total, 0) AS sub_issue_count, COALESCE(s.closed, 0) AS sub_issues_closed
FROM issues i LEFT JOIN remotes r ON r.id = i.remote LEFT JOIN milestones m ON m.id = i.milestone_id LEFT JOIN repos p ON p.id = i.repo_id
LEFT JOIN (SELECT l.target_id, count(*) AS total, count(*) FILTER (WHERE c.state = 'closed') AS closed
  FROM issue_links l JOIN issues c ON c.id = l.issue_id
  WHERE l.kind = 'parent' AND l.removed_at IS NULL GROUP BY l.target_id) s ON s.target_id = i.id`;

// A mirrored row's `remote` holds its remotes id (trustmybot/tmb#467); readers show the remote's
// host/owner/name instead. The joined `remote` comes after `*`, so it replaces the stored id.
const ISSUE_SQL = "SELECT i.*, r.url AS remote, m.title AS milestone FROM issues i LEFT JOIN remotes r ON r.id = i.remote LEFT JOIN milestones m ON m.id = i.milestone_id";
const COMMENT_SQL = "SELECT d.*, r.url AS remote FROM comments d LEFT JOIN remotes r ON r.id = d.remote";

/**
 * The pull requests of an issue: those of its tasks and their feature branches, and those that close
 * it by its number on the same remote.
 */
const ISSUE_PULL_REQUEST_SQL = `
SELECT p.id, p.url, p.title, p.draft, p.checks,
  ${PULL_REQUEST_STATE_SQL} AS state
FROM pull_requests p
JOIN issues i ON i.id = ?
LEFT JOIN features f ON f.id = p.feature_id
WHERE p.task_id IN (SELECT t.id FROM tasks t WHERE t.issue_id = i.id)
  OR p.feature_id IN (SELECT t.feature_id FROM tasks t WHERE t.issue_id = i.id)
  OR (p.remote = i.remote AND EXISTS (SELECT 1 FROM json_each(p.closes) c WHERE i.remote_url LIKE '%/issues/' || c.value))
ORDER BY p.id`;

/** What every read of a task holds: what a row of a list, its filters, its sorts and its search use, and what its pull request is found by. */
const TASK_COLUMNS = `
SELECT t.id, t.issue_id, i.title AS issue_title, t.title, t.state, t.kind, t.branch, t.commit_sha, t.feature_id,
  t.created_by, t.created_at, t.updated_at,
  (SELECT c.result FROM check_runs c WHERE c.task_id = t.id ORDER BY c.id DESC LIMIT 1) AS last_check`;
const TASK_FROM = `
FROM tasks t
JOIN issues i ON i.id = t.issue_id
LEFT JOIN features f ON f.id = t.feature_id`;
/** A task's own page: the spec and where its work went besides, which a list of every task would hold for nothing. */
const TASK_SQL = `${TASK_COLUMNS}, t.spec, t.worktree, t.base_commit, f.name AS feature_name, f.state AS feature_state,
  (SELECT p.url FROM pull_requests p WHERE p.feature_id = f.id AND p.link_source = 'tmb' ORDER BY p.id DESC LIMIT 1) AS feature_pr_url,
  t.review_mode, t.push_result, t.push_detail${TASK_FROM}`;
/** Tasks with their number of agent runs, every role counted, from one grouped read. */
const taskListSql = (columns: string) => `${columns}, COALESCE(n.agent_runs, 0) AS agent_runs${TASK_FROM}
LEFT JOIN (SELECT task_id, count(*) AS agent_runs FROM runs WHERE task_id IS NOT NULL GROUP BY task_id) n ON n.task_id = t.id`;
/** The Tasks list's rows. */
const TASK_LIST_SQL = taskListSql(TASK_COLUMNS);
/** The rows of the few tasks behind one pull request or issue, whose page shows each spec's intent. */
const TASK_LIST_WITH_SPEC_SQL = taskListSql(`${TASK_COLUMNS}, t.spec`);

const withPullRequests = (tasks: readonly Row[], boundTo: ReadonlyMap<string, BoundPullRequest | null>): Row[] =>
  tasks.map((task) => ({ ...task, pull_request: boundTo.get(String(task.id)) ?? null }));

// A run's feature branch: its own, else its task's, else, for a reviewer run that names neither, the
// branch its first review judged, or that review's task's branch.
const RUN_FROM = `
FROM runs r LEFT JOIN tasks t ON t.id = r.task_id
LEFT JOIN reviews v ON v.id = (SELECT id FROM reviews WHERE run_id = r.id ORDER BY id LIMIT 1)
LEFT JOIN tasks vt ON vt.id = v.task_id
LEFT JOIN features f ON f.id = COALESCE(r.feature_id, t.feature_id, v.feature_id, vt.feature_id)`;
/** The issue of a run's task, or of the task its review judged; null for a run on no task, a review of a whole feature branch included. */
const RUN_ISSUE = "COALESCE(t.issue_id, vt.issue_id)";
const INTENT_ISSUE = `${RUN_ISSUE} AS intent_issue_id`;
const RUN_ISSUE_COLUMNS = `${RUN_ISSUE} AS issue_id, (SELECT title FROM issues WHERE id = ${RUN_ISSUE}) AS issue_title`;
/** Who made a run's task, or the task its review judged. */
const RUN_TASK_MAKER = "COALESCE(t.created_by, vt.created_by) AS task_created_by";
/** What a run's work was for, for issueKeyOf. */
const ISSUE_KEY_COLUMNS = `r.id AS key_run_id, ${RUN_ISSUE} AS key_issue_id, f.id AS key_feature_id`;
/** The issue a run worked for, else the feature branch it judged, else the run itself. */
const issueKeyOf = (run: Row) => String(run.key_issue_id ?? run.key_feature_id ?? run.key_run_id);
const RUN_SQL = `
SELECT r.id, r.task_id, t.title AS task_title, COALESCE(r.feature_id, t.feature_id, v.feature_id, vt.feature_id) AS feature_id, f.name AS feature_name, ${RUN_ISSUE_COLUMNS},
  r.role, r.started_at, r.ended_at, r.outcome, r.cost, r.amount, r.billing, r.provider, r.host_report, r.host, r.model, r.requested_model, r.runner, r.stop_cause, r.usage_source, r.tool_calls,
  r.session_id, r.created_by, r.created_at, ${RUN_TASK_MAKER}${RUN_FROM}`;
/** A run is in its task's repo, else in the repo of the task its review judged, else in its feature branch's. */
const RUN_IN_REPO = `COALESCE(t.repo_id, vt.repo_id, f.repo_id) = ${CHOSEN_ID}`;
/** The runs of the chosen repo, for a row that names its run. */
const RUNS_IN_REPO = `(SELECT r.id${RUN_FROM} WHERE ${RUN_IN_REPO})`;
/** The run of the agent that gate decision `g` answered: the one it names, unless that run is another role's, such as one a planner starts. */
const GATE_ACTOR_RUN = "(SELECT own.id FROM runs own WHERE own.id = g.run_id AND own.role = json_extract(g.created_by, '$.role'))";
const GATE_IN_REPO = `g.run_id IN ${RUNS_IN_REPO}`;
/** Who asked for gate decision `g`, as authorOf names them. */
const GATE_AUTHOR = "CASE json_extract(g.created_by, '$.kind') WHEN 'agent' THEN json_extract(g.created_by, '$.role') WHEN 'tmb' THEN COALESCE(json_extract(g.created_by, '$.remote'), 'tmb') ELSE json_extract(g.created_by, '$.kind') END";
/** The type of gate decision `g`'s event, or the event's own text when it names none. */
const GATE_EVENT_TYPE = "COALESCE(CASE WHEN json_valid(g.event) THEN json_extract(g.event, '$.type') END, g.event)";
/** Each column the gate decisions sort by, under its key in the page's table. */
const GATE_SORTS = { created_at: "g.created_at", author: GATE_AUTHOR, event: GATE_EVENT_TYPE, decision: "g.decision", reason: "g.reason" };
/** What a search of the gate decisions looks in: every column, the event's type in the words the page shows too. */
const GATE_SEARCHED = [...Object.values(GATE_SORTS), "g.event", `replace(${GATE_EVENT_TYPE}, '-', ' ')`].map((column) => `COALESCE(${column}, '')`).join(" || char(10) || ");
/** How many gate decisions one read answers. */
const GATE_PAGE_SIZE = 100;
/** `sort` is a column's key; newest first for one the table does not have. */
type GateDecisionsAsk = { search: string; sort: string; desc: boolean; offset: number };
/** `matching` counts the decisions the search keeps, over every page. */
type GateDecisionPage = { rows: Row[]; matching: number };

/** A run's host: its own, else its session's, else that of the agent that recorded it. */
const RUN_HOST = "COALESCE(r.host, (SELECT s.host FROM sessions s WHERE s.id = r.session_id), json_extract(r.created_by, '$.host'))";
const LIVE_RUN_SQL = `
SELECT r.id, r.session_id, f.id AS feature_id, r.role, ${RUN_HOST} AS host, r.model, r.requested_model, r.billing, r.provider, r.effort, r.task_id, t.title AS task_title,
  ${RUN_ISSUE_COLUMNS}, r.started_at,
  ${runLastEventAt("r")} AS last_event_at${RUN_FROM}`;
const LIVE_TASK_SQL = `
SELECT t.id, t.title, t.state, t.issue_id, i.title AS issue_title, t.feature_id, t.commit_sha, nullif(p.path, '.') AS repo,
  r.id AS run_id, r.role AS run_role, ${RUN_HOST} AS run_host, r.session_id AS run_session_id, r.model, r.requested_model, r.billing, r.provider, r.outcome AS run_outcome, r.ended_at AS run_ended_at
FROM tasks t JOIN issues i ON i.id = t.issue_id LEFT JOIN repos p ON p.id = t.repo_id
LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE task_id = t.id ORDER BY started_at DESC, id DESC LIMIT 1)`;
/** Each repo a session worked in, by the tasks it made and the work of the runs it started. */
const SESSION_REPOS_SQL = `
SELECT w.session_id, p.path FROM (
  SELECT session_id, repo_id FROM tasks WHERE session_id IS NOT NULL
  UNION SELECT r.session_id, COALESCE(t.repo_id, vt.repo_id, f.repo_id)${RUN_FROM} WHERE r.session_id IS NOT NULL
) w JOIN repos p ON p.id = w.repo_id WHERE w.session_id IN (SELECT value FROM json_each(?)) ORDER BY p.path`;

/** The runs of one role on the tasks given, oldest first. */
const WORKER_RUNS_SQL = `
SELECT r.task_id, r.model, r.requested_model, r.billing, r.provider, r.started_at, r.ended_at FROM runs r
WHERE r.role = ?1 AND r.task_id IN (SELECT value FROM json_each(?2)) ORDER BY r.started_at, r.id`;

/** The run that made check run `c`: the one of its maker's role on its task that was open when it started. */
const CHECK_MAKER_RUN = "(SELECT own.id FROM runs own WHERE own.task_id = c.task_id AND own.role = json_extract(c.created_by, '$.role') AND own.started_at <= c.started_at AND (own.ended_at IS NULL OR own.ended_at >= c.started_at) ORDER BY own.id DESC LIMIT 1)";
// A check run's row names no feature branch, so it is its task's.
const CHECK_RUN_SQL = `
SELECT c.id, ${CHECK_MAKER_RUN} AS own_run_id, c.task_id, t.title AS task_title, t.feature_id, f.name AS feature_name, c.commit_sha, c.started_at, c.ended_at, c.result, c.commands, c.created_by, c.created_at, t.created_by AS task_created_by
FROM check_runs c JOIN tasks t ON t.id = c.task_id LEFT JOIN features f ON f.id = t.feature_id`;

/** The runs each task's totals add up, once each: the agent runs on it, the runs that reviewed it, those of every panel report of its feature branch, and those of ?2, pairs of a task and the run of a branch review that covered it. */
const TASK_RUNS_SQL = `
SELECT u.task_id, r.id, r.cost, r.usage_source, r.amount, r.billing FROM (
  SELECT task_id, id AS run_id FROM runs
  UNION SELECT task_id, run_id FROM reviews
  UNION SELECT t.id, v.run_id FROM tasks t JOIN reviews v ON v.feature_id = t.feature_id AND v.verdict = '${PANEL_REPORT}'
  UNION SELECT value ->> 0, value ->> 1 FROM json_each(?2)
) u JOIN runs r ON r.id = u.run_id
WHERE u.task_id IN (SELECT value FROM json_each(?1))`;

/** The reviews of a task, the branch reviews of ?2, the ids of those that covered it, and every panel report of its feature branch, each report with how many tasks the branch has. */
const TASK_REVIEW_SQL = `
SELECT v.*, CASE WHEN v.verdict = '${PANEL_REPORT}' THEN (SELECT nullif(count(*), 0) FROM tasks n WHERE n.feature_id = v.feature_id) END AS shared_with FROM reviews v
WHERE v.task_id = ?1 OR v.id IN (SELECT value FROM json_each(?2))
  OR (v.verdict = '${PANEL_REPORT}' AND v.feature_id = (SELECT feature_id FROM tasks WHERE id = ?1))
ORDER BY v.id`;

/** The branch reviews that covered each task, each with how many tasks it covered. */
type BranchReviewsOfTasks = Map<string, { id: string; runId: string | null; sharedWith: number }[]>;

/** A run's or a day's token counts, summed over its models; never money (trustmybot/tmb#133). */
type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
/** One model's tokens in a session or a day. */
type ModelTokens = Tokens & { model: string };

const allTokens = (tokens: Tokens) => tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;

const noTokens = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

function addUsage(into: Tokens, usage: ModelUsage): void {
  into.input += usage.inputTokens;
  into.output += usage.outputTokens;
  into.cacheRead += usage.cacheReadTokens;
  into.cacheWrite += usage.cacheWriteTokens;
}

/** A run's tokens summed over its models; null when it was not measured. */
function tokensOf(cost: ModelUsage[] | null): Tokens | null {
  if (cost === null) return null;
  const total = noTokens();
  for (const usage of cost) addUsage(total, usage);
  return total;
}

const NOT_MEASURED: UsageSource = "not_measured";
/** The name a host's transcript gives messages no model wrote; its usage is all zeros. */

/** A run's or session's cost when its usage was measured, without the synthetic entry; null when no model's cost was recorded or its usage source says it was not measured. */
function measuredCost(run: Row): ModelUsage[] | null {
  if (run.usage_source === NOT_MEASURED) return null;
  const cost = runCostOf(run.cost)?.filter((usage) => usage.model !== SYNTHETIC_MODEL) ?? [];
  return cost.length === 0 ? null : cost;
}

/** A run's measured tokens: each kind its record holds, and their sum. */
export type TokenUsage = { total: number; kinds: Array<{ kind: string; tokens: number }> };
/** A task's tokens: null when none was measured, `notMeasured` of the `runs` left out. */
export type TaskTokenTotal = { total: number | null; runs: number; notMeasured: number };

/** The kinds in the order the pages list them, each under the key a per-model cost and the plugin's flat cost give it. */
const TOKEN_KINDS = [
  { kind: "input", keys: ["inputTokens", "tokens_in"] },
  { kind: "output", keys: ["outputTokens", "tokens_out"] },
  { kind: "cache read", keys: ["cacheReadTokens", "cache_read_tokens"] },
  { kind: "cache write", keys: ["cacheWriteTokens", "cache_creation_tokens"] },
];

/** The kind a cost's key counts, null for a key that counts no kind, such as a sum of them all. */
function tokenKindOf(key: string): string | null {
  const known = TOKEN_KINDS.find(({ keys }) => keys.includes(key));
  if (known !== undefined) return known.kind;
  const other = /^(.+?)_?tokens$/i.exec(key)?.[1]?.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ").toLowerCase();
  return other === undefined || other === "total" ? null : other;
}

/** A run's tokens by the kinds its stored cost names, summed over its models; null when it was not measured. */
function usageOf(run: Row): TokenUsage | null {
  if (measuredCost(run) === null) return null;
  const stored: unknown = typeof run.cost === "string" ? JSON.parse(run.cost) : run.cost;
  const held = new Map<string, number>();
  for (const entry of (Array.isArray(stored) ? stored : [stored]) as Row[]) {
    for (const [key, count] of Object.entries(entry)) {
      const kind = tokenKindOf(key);
      if (kind !== null && typeof count === "number") held.set(kind, (held.get(kind) ?? 0) + count);
    }
  }
  const known = TOKEN_KINDS.map(({ kind }) => kind).filter((kind) => held.has(kind));
  const kinds = [...new Set([...known, ...held.keys()])].map((kind) => ({ kind, tokens: held.get(kind)! }));
  return { total: kinds.reduce((sum, { tokens }) => sum + tokens, 0), kinds };
}

function tokenTotalOf(runs: Row[]): TaskTokenTotal {
  const measured = runs.map(usageOf).filter((usage) => usage !== null);
  return { total: measured.length === 0 ? null : measured.reduce((sum, { total }) => sum + total, 0), runs: runs.length, notMeasured: runs.length - measured.length };
}

const usageOfRuns = (runs: Row[]): TasksUsage => ({ tokens: tokenTotalOf(runs), amount: taskAmountOf(runs.map(runAmount)) });

/**
 * Sums stored costs per model, in TypeScript over runCostOf so the v25 shape and the plugin's flat
 * one both count. Each model once, by name.
 */
class TokensPerModel {
  private readonly byModel = new Map<string, ModelTokens>();

  add(cost: ModelUsage[] | null): void {
    for (const usage of cost ?? []) {
      let held = this.byModel.get(usage.model);
      if (held === undefined) this.byModel.set(usage.model, (held = { model: usage.model, ...noTokens() }));
      addUsage(held, usage);
    }
  }

  rows(): ModelTokens[] {
    return [...this.byModel.values()].sort((a, b) => a.model.localeCompare(b.model));
  }
}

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

const storedAmount = (row: Row): BilledAmount | null => billedAmountOf(row as AmountRow);
/** What a run was priced at, whichever models it used. */
const runAmount = (run: Row): HeldAmount => heldAmountOf(storedAmount(run));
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

/** The furthest a time zone sits from UTC, in minutes: UTC+14:00. */
export const TZ_OFFSET_MAX = 14 * 60;

/** The calendar day a UTC instant falls on at `tzOffset` minutes east of UTC, as YYYY-MM-DD. */
const dayAt = (instant: string, tzOffset: number): string | null => placeAt(instant, tzOffset, "day");

function durationMs(startedAt: unknown, endedAt: unknown): number | null {
  if (typeof startedAt !== "string" || typeof endedAt !== "string") return null;
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  return Number.isNaN(ms) ? null : ms;
}

const runRow = (names: NamedSessions) => ({ task_created_by, ...r }: Row): Row => {
  const out = shape(names, r);
  out.planners = plannersOfRun(names, r.session_id, task_created_by);
  out.author_session = plannerSessionOfRun(names, r.role, r.session_id);
  Object.assign(out, runRanOn(r as RanOnRow));
  const cost = runCostOf(r.cost);
  out.cost = cost;
  out.tokens = tokensOf(cost);
  out.usage = usageOf(r);
  return out;
};
const checkRow = (names: NamedSessions) => ({ task_created_by, ...r }: Row): Row => ({ ...shape(names, r, { commands: [] }), planners: plannersOfRun(names, sessionOfCheck(r), task_created_by) });
const issueRow = (names: NamedSessions) => (r: Row) => shape(names, r, { labels: [], assignees: [] });

/** A task as every read answers it: its spec, where the read holds it, through `specOf`. */
const taskRow = (names: NamedSessions) => (r: Row): Row => {
  const out = shape(names, r);
  out.planners = plannersThatMade(names, [r]);
  if ("spec" in out) out.spec = specOf(out.spec);
  return out;
};

/** What every read of counted rows says of its figures: below this many rows, a figure is one of few. */
type Sampled = { minSample: number };
/** What a read over time says of its columns. */
type Timed = Sampled & { granularity: Granularity };

/** What token figures rest on: the runs measured and not, and the main sessions measured and not, never summed together. */
type TokenCounts = { runs: number; notMeasured: number; sessions: number; sessionsNotMeasured: number };
/** What a read with token figures says of main sessions: why they are left out, empty when they are counted. */
type WithSessions = { sessionsLeftOut: SessionsLeftOut[] };
/** One bucket's tokens per model, over the runs that used it, and per role and model, over the main sessions that did, each with its series' slot; its output tokens per role over both; each with its amount; and how many of its runs and sessions were measured and not. */
export type TokenBucket = TimeBucket & TokenCounts & { amount: UsageAmount; models: Array<ModelTokens & { runs: number; slot: number; amount: UsageAmount }>; mainModels: Array<ModelTokens & { role: string; sessions: number; slot: number; amount: UsageAmount }>; roles: RoleTokens[]; toolUses: ToolUses };
/** The tool calls of a bucket's runs, over those whose calls were counted; a main session's are never recorded. */
export type ToolUses = { calls: number; runs: number; notMeasured: number };
/** GET /api/insights/tokens: each day or week of the period, oldest first, with its tokens per model over the measured runs, each in the bucket it started in, and per role and model over the measured main sessions, in the buckets their usage was observed in; `roles` are each role's output tokens over the whole period. */
export type InsightTokens = Timed & WithSessions & TokenCounts & { amount: UsageAmount; buckets: TokenBucket[]; roles: RoleTokens[] };
/** A token measure's spread over runs and main sessions together; `sessions` of its `count` and `sessionsNotMeasured` of its `notMeasured` are sessions. */
export type TokenSpread = Spread & { sessions: number; sessionsNotMeasured: number };
/** One role's runs and main sessions in the period, each measure's spread over the rows that have it; only the token measures count sessions. */
export type RoleSpreads = { role: string; runs: number; sessions: number; durationMs: DurationSpread; toolCalls: Spread; outputTokens: TokenSpread; amount: WithTally<TokenSpread>; cacheHitShare: TokenSpread };
/** GET /api/insights/time: per role, by name; notMeasured counts the runs that lack any of the four measures. */
export type InsightTime = Sampled & WithSessions & { amount: UsageAmount; roles: RoleSpreads[]; notMeasured: number };
/** A pull request or task the period's reviews judged: reviews until its first pass, all of them when none passed. `url` is a pull request's. */
export type ReviewedThing = { kind: "pull_request" | "task"; id: string; name: string; url: string | null; attempts: number; passed: boolean };
/** The first `rows` of a ranked list, and how many are past it. */
export type Listed<T> = { rows: T[]; more: number };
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
export type GateRefusal = { id: string; gate: string; reason: string; by: string | null; by_host: string | null; by_session: NamedSession | null; by_ran_on: RanOn | null; task: Pick<LinkedTask, "id" | "title"> | null; at: string };
/** The gate's refusals, newest first, over its answered decisions; `withoutRepo` counts the refusals a read of one repo leaves out as they name none. */
export type GateRefusals = { refusals: Listed<GateRefusal>; refused: number; decisions: number; notMeasured: number; withoutRepo: number };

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
/** How many of `total` tasks, pull requests, reviews or failed checks, and the Wilson interval of that share, null of none. */
export type ReworkRate = { count: number; total: number; interval: Interval | null };
/** `count` is null when the record holds nothing of the kind it counts, so none was measured. */
export type RecordedRate = Omit<ReworkRate, "count"> & { count: number | null };
export type ReworkRates = { passedFirst: ReworkRate; reopened: RecordedRate };
/**
 * How work held up after it first ended, over its whole life: tasks by the period of their first
 * check run, and pull requests by that of their first review, one being reopened when a task of it
 * went back to work. `notInPullRequest` reviews of the period judged work in no pull request yet.
 * `causes` are why tasks went back to work in the period, most first, in `tasksReopened` tasks.
 */
export type Rework = { tasks: ReworkRates; pullRequests: ReworkRates; notInPullRequest: number; causes: Array<{ cause: ReworkCause; count: number }>; tasksReopened: number };
/**
 * The remote checks that failed in the period, `passedReview` of them after our own review had passed
 * the commit, by how they ended, null while that is not known. The record holds failures alone, never
 * how many checks ran. A rate of `pullRequestReviews` or `tasks` is not measured when no check failed in the period and no pull
 * request of the work it counts has a check result. `pullRequestReviews` and `tasks` count the reviews and the tasks beside the checks. `escapes` are the pull requests of
 * the checks our review had passed first, the newest failure first.
 */
export type RemoteFailures = { pullRequestReviews: PullRequestReviewsPassed; passedReview: ReworkRate; escapes: EscapedPullRequest[]; endings: Array<{ ending: ShownEnding; failed: number; passedReview: number }>; tasks: TasksPastReview };
/**
 * `failed` are, of the reviews of a pull request that passed in the period, those with a failed remote check, at any time,
 * on the commit they reviewed. The reviews are of `pullRequests` pull requests, and the failed ones of
 * `pullRequestsFailed`. `failedAfter` and `pullRequestsFailedAfter` count only a check that failed after the
 * review, while the latest verdict on the commit was a pass. A review a rebase carried is its first review again, so it is in none of these,
 * nor are the `notInPullRequest` passed reviews of work in no pull request yet.
 */
export type PullRequestReviewsPassed = { failed: RecordedRate; pullRequests: number; pullRequestsFailed: number; failedAfter: RecordedRate; pullRequestsFailedAfter: number; notInPullRequest: number };
/** A pull request our own review had passed when a remote check failed on it: `name` is its title, its url until that is read, and `reviewedAt` its newest such pass. */
export type EscapedPullRequest = { id: string; url: string; name: string; verdict: typeof VERDICT_PASS; reviewedAt: string; checks: Array<{ id: string; name: string; url: string | null }> };
/**
 * `failedAfter` are, of the tasks a review that passed in the period covers (its own task, or tasksOfBranchReviews), those that then had a failed
 * remote check that may come from them, or went back to work to fix one, at any time since, their latest verdict before
 * it being a pass. Of the tasks it is out of, `reviewedAlone` passed a review of their own in the period and
 * `reviewedTogether` only one of the whole change they are part of. `withoutReview` are the tasks finished in the period that no
 * passing review ever covered, in none of these.
 */
export type TasksPastReview = { failedAfter: RecordedRate; reviewedAlone: number; reviewedTogether: number; withoutReview: number };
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
/** GET /api/insights/prompts: each role's runs by the tmb version they ran on, which stands for its prompts and skills; `historyFrom` is the day of the first run in the scope's repo, null with none, and `notInPullRequest` the period's reviews of work in no pull request yet, which are in no version's. */
export type InsightPrompts = Sampled & { notInPullRequest: number; amount: UsageAmount; runs: number; historyFrom: string | null; hosts: number; models: number; roles: PromptRole[] };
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
/**
 * One pull request: from the start of its first task to its opening, and from there to its merge.
 * Null for a time the record does not hold; `merged` is true for a merge the record holds, timed or not.
 */
export type PullRequestLeadTime = { id: string; name: string; url: string; leadMs: number | null; mergeMs: number | null; merged: boolean };
/** A pull request's lead time and the day that places it in the period. */
type PullRequestLead = PullRequestLeadTime & { day: string };
/** A median and how many values it rests on, null on none. */
/** A median time, the interval around it, resampled by pull request, and how many of them it rests on. */
export type Median = { medianMs: number | null; measured: number; interval: Interval | null };
/** The period's pull requests, longest lead time first; `notMeasured` have no lead time, `mergeNotRecorded` were merged at a time the record does not hold, and `notInPullRequest` tasks started in the period are in none yet. */
export type LeadTimes = { notInPullRequest: number; pullRequests: Listed<PullRequestLeadTime>; count: number; lead: Median; merge: Median; notMeasured: number; mergeNotRecorded: number };
/** What waits on the user and since when; `atLeast` when the record learned of the wait after it began. */
export type WaitingItem = { kind: "work" | "task" | "issue" | "pull_request"; id: string; name: string; since: string; waitedMs: number; atLeast: boolean };
export type WaitingGroup<T = WaitingItem> = Listed<T> & { count: number };
/** An open pull request; `reviewed` when its head commit passed review, which its wait then counts from. */
export type WaitingPullRequest = WaitingItem & { url: string; reviewed: boolean };
/** Work that passed review and is in no pull request yet, by the issues its tasks serve. */
export type WaitingWork = WaitingItem & Pick<WorkDelivery, "issues">;
/** What waits on the user now, oldest first, every open pull request listed; `notMeasured` pieces of work and issues have a commit or a mark time the record or git does not hold. */
export type WaitingOnHuman = { pullRequests: WaitingGroup<WaitingPullRequest>; tasks: WaitingGroup; work: WaitingGroup<WaitingWork>; issues: WaitingGroup; notMeasured: number };
/** Issues opened and closed over the period; `notMeasured` closed issues have no recorded closing, and are in no count. */
type ClosedIssue = { id: string; day: string; runs: number; notMeasured: number; outputTokens: number; amounts: HeldAmount[] };
const tokensMeasured = (issue: ClosedIssue) => issue.runs > issue.notMeasured;

export type Backlog = { buckets: BacklogBucket[]; milestones: MilestoneBacklog[]; issues: number; notMeasured: number };
/** The issues a milestone holds today: how many were opened and closed in each bucket and open at its end, null in one before the record held issues; `id` and `title` are null for the issues of no milestone. `slot` is the milestone's place among all, in the order the record first held them. */
export type MilestoneBacklog = { id: string | null; title: string | null; repo: string | null; slot: number; opened: Array<number | null>; closed: Array<number | null>; open: Array<number | null>; issues: number; notMeasured: number };
/** Output tokens of the runs of each issue closed in the period; `notMeasured` issues have runs and none measured, `withoutRuns` have none, and `runsNotMeasured` runs are missing from the issues counted. */
export type IssueTokens = Omit<Spread, "buckets"> & { buckets: Array<HistogramBucket & { amount: UsageAmount }>; withoutRuns: number; runsNotMeasured: number; amount: IssueAmounts };
/** The amount of the priced runs of each closed issue; `notMeasured` issues have runs and none priced, and `runsNotPriced` runs are missing from the issues counted. A bucket's `outputTokens` are those its issues' runs wrote. */
export type IssueAmounts = WithTally<Omit<Spread, "buckets"> & { buckets: Array<HistogramBucket & { outputTokens: number; amount: UsageAmount }>; runsNotPriced: number }>;
/** GET /api/insights/flow: how work moves from its first task to a closed issue, and what waits on the user now. */
/** The issues in the record now: the open ones by status, null for none, each at its slot in the order work moves, or, from a record that holds no statuses, every issue as open or closed. */
export type StatusToday = { held: true; statuses: Array<{ status: string | null; slot: number; count: number }> } | { held: false; open: number; closed: number };

export type MilestoneChoice = { id: string; title: string; repo: string | null; state: string; open: number; closed: number };

/** The chosen milestone's scope and closed issues over the period, of the issues it holds today, and every milestone there is to choose. */
export type BurnUp = { milestones: MilestoneChoice[]; chosen: string | null; buckets: BurnUpBucket[]; notMeasured: number };

export type InsightFlow = Timed & { leadTime: LeadTimes; waiting: WaitingOnHuman; backlog: Backlog; issueTokens: IssueTokens; statusToday: StatusToday; burnUp: BurnUp; closes: ClosesPerDay; hours: RunHours };

/** A measure in one bucket of the period; its value null where nothing was there to measure. */
export type SummaryPoint = TimeBucket & { value: number | null; basis: number };

/** A token measure as an amount: its value over the period, over time and against the baseline, as for the tokens; `notMeasured` rows have no price. */
export type SummaryAmount = { period: AmountValue; series: Array<WithTally<SummaryPoint>>; notMeasured: number; baseline: AmountValue | null; change: MeasureChange | null; later: Array<AmountValue & Changed> };

/** A later period's change from Period 1. */
type Changed = { change: MeasureChange };
/** One headline measure over the period; `amount` is the same of a token measure in money, null for any other; `series` is null for one the record holds only as of now, and `baseline` and `change` are null when no baseline was asked for; `later` is its value in Periods 3 and on, each with its change from the baseline. */
export type SummaryValue = SummaryMeasure & { period: IntervalValue; series: SummaryPoint[] | null; notMeasured: number; baseline: IntervalValue | null; change: MeasureChange | null; later: Array<IntervalValue & Changed>; amount: SummaryAmount | null };

/** One measure's rows in a window, each on the day it counts on, and the value any of them give. */
type Headline = { rows: Array<IssueValue & { day: string }>; valueOf: (rows: readonly IssueValue[]) => IntervalValue; notMeasured: number; amount?: HeadlineAmount };
/** A token measure's rows by their amount, each on its day with the amounts of the runs it is made of. */
type HeadlineAmount = Array<{ day: string; issueKey: string; amounts: HeldAmount[] }>;

/** The median amount of the rows, an issue's or a run's, over the runs they are made of. */
const headlineAmount = (rows: HeadlineAmount): AmountValue => ({
  ...medianValue(amountIssueValues(rows.map(({ issueKey, amounts }) => ({ issueKey, amount: taskAmountOf(amounts) })))),
  tally: usageAmountOf(rows.flatMap(({ amounts }) => amounts.map(useOfRun))),
});

type DaySpan = { from: string; to: string };
/** GET /api/insights/summary: the headline measures, and the days of the baseline and of Periods 3 and on when they were asked for. */
export type InsightSummary = Timed & { measures: SummaryValue[]; baseline: DaySpan | null; later: DaySpan[] };
/** GET /api/insights/throughput: tasks closed in each day or week of the period, oldest first. */
export type InsightThroughput = Timed & { buckets: Array<TimeBucket & { closed: number }>; notMeasured: number };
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
/**
 * GET /api/insights/outcomes. notMeasured counts the runs with neither outcome (still running, or an
 * older outcome); stopCauseNotMeasured the stopped runs that name no cause.
 */
export type InsightOutcomes = Timed & { causes: ReadonlyArray<{ cause: StopCause; slot: number }>; buckets: OutcomeBucket[]; notMeasured: number; stopCauseNotMeasured: number };
/** GET /api/insights/work-mix: where the period's run tokens and time went, by one label group, by issue type, by area and type, and by issue. */
export type InsightWorkMix = Sampled & WorkMix;
/** GET /api/insights/models: what the period's runs, each role and host apart, ran on and used, and the main sessions apart from them; with a baseline period, each model's change in median output tokens per run from it to this period and to Periods 3 and on, in `compared`. */
export type InsightModels = Sampled & WithSessions & ModelsMix & { sessionsMeasured: number; sessionsNotMeasured: number; baseline: PeriodAmount | null; compared: Array<PeriodAmount & { changes: ModelChange[] }> };
/** A compared period's days and what its runs' amounts add up to. */
type PeriodAmount = DaySpan & { amount: UsageAmount };
/**
 * GET /api/insights/cost: what the period's work cost, over the runs the filters keep. `models`, `rework` and
 * `roles` count the period's runs; `tasks` every kept own run, whenever it ran, of the tasks with one in the
 * period; `pullRequests` those of the tasks each pull request merged in the period holds.
 */
export type InsightCost = Sampled & WithSessions & { perTokens: number; amount: UsageAmount; models: ModelCost[]; tasks: TaskCosts; pullRequests: PullRequestCosts; rework: ReworkCosts; roles: RoleCosts };
/** GET /api/insights/hosts: the period's runs, each role apart, by the host they ran on, and the first check runs of tasks by the host of the worker run they judged; notChecked tasks have a first check run with no result, and withoutWorker ones no worker run before it. */
export type InsightHosts = Sampled & HostsMix & { notChecked: number; withoutWorker: number };
/** GET /api/insights/explore: the pivot over the agent runs of each period, main sessions left out, and each period's days. */
export type InsightExplore = PivotResult & { periods: Array<{ from: string; to: string }> };
/** GET /api/insights/checks: per command, slowest median first, over its runs with both times. */
export type InsightChecks = Sampled & { commands: Array<{ command: string; runs: number; p50Ms: number; p90Ms: number | null }>; notMeasured: number };

/** One day's or week's output tokens in a compared period, null when none of its runs and main sessions was measured, and the runs and sessions behind them. */
export type ComparedBucket = TimeBucket & TokenCounts & { outputTokens: number | null; amount: UsageAmount };
/** One period of a comparison: its days, whether any run, main session, review, check run or closed task fell on them, its output tokens over time, oldest first, its runs and sessions measured and not, and its reviews of work in no pull request yet, which the first-pass rate leaves out. */
export type ComparedPeriod = TokenCounts & { notInPullRequest: number; amount: UsageAmount; from: string; to: string; hasData: boolean; buckets: ComparedBucket[] };
/** One row of GET /api/insights/compare: the measure, its value in each period, in order, and its change from Period 1, null for Period 1 itself. */
export type ComparedMeasure = CompareMeasure & { periods: Array<ComparedFigure & { change: MeasureChange | null }> };
/** A measure's value in one period, and for an amount what it covers. */
export type ComparedFigure = IntervalValue & { tally?: UsageAmount };
/** GET /api/insights/compare: two periods or more under one repo and one set of filters, measure by measure, and the days each two of them share, by their numbers. */
export type InsightCompare = Timed & WithSessions & {
  periods: ComparedPeriod[];
  overlaps: Array<DaySpan & { periods: [number, number] }>;
  thresholds: typeof CHANGE_THRESHOLDS;
  measures: ComparedMeasure[];
};

const figureChange = (measure: CompareMeasure, before: ComparedFigure, after: ComparedFigure): MeasureChange =>
  before.tally && after.tally ? amountChange({ ...before, tally: before.tally }, { ...after, tally: after.tally }) : clearChange(measure, before, after);

/** A task being worked on, as the record names its state. */

/** The task states an event sets when it closes a task: done, and the name an older event used for it. */
const DONE_NAMES = [DONE, ...Object.entries(RENAMED_STATES.task).flatMap(([old, now]) => (now === DONE ? [old] : []))];
/** When task `t` was last marked done; its one parameter is the JSON list of the names done has had. */
const CLOSED_AT_SQL = "(SELECT e.at FROM events e WHERE e.record_kind = 'task' AND e.record_id = t.id AND json_extract(e.data, '$.state') IN (SELECT value FROM json_each(?)) ORDER BY e.id DESC LIMIT 1)";
/** Orders pull requests oldest first by when each was opened, then by id. */
const byOpening = (a: BoundPullRequest, b: BoundPullRequest) => Date.parse(a.opened_at) - Date.parse(b.opened_at) || (a.id < b.id ? -1 : 1);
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

/** The columns that give a row its run's role, model, effort, billing and vendor, from the run aliased `alias`; the host is its own, else its creator's. */
const dimensionColumns = (alias: string) =>
  [...[...RUN_DIMENSIONS, "billing", "provider"].map((d) => `${alias}.${d} AS run_${d}`), `NULLIF(COALESCE(${alias}.host, json_extract(${alias}.created_by, '$.host')), '') AS run_host`].join(", ");
/** The billing of a row's run, null for a row that names no run. */
const runBilling = (row: Row): string | null => (row.run_role === null ? null : billedName(billedOf({ billing: row.run_billing, provider: row.run_provider } as BillingSource)));
/** Who served a row's run, null for a row that names no run. */
const runVendor = (row: Row, subscriptionVendors: SubscriptionVendors): string | null =>
  row.run_role === null ? null : servedBy({ billing: row.run_billing, provider: row.run_provider, host: row.run_host } as VendorSource, subscriptionVendors);
const dimensionValues = (row: Row, subscriptionVendors: SubscriptionVendors, models: ModelList): DimensionValues => {
  const valueOf = (d: RunDimension) => (row[`run_${d}`] === null || row[`run_${d}`] === undefined || row[`run_${d}`] === "" ? null : String(row[`run_${d}`]));
  const model = valueOf("model");
  return { role: valueOf("role"), vendor: runVendor(row, subscriptionVendors), ...(model === null ? NO_MODEL_LEVELS : models.levelsOf(model)), effort: valueOf("effort"), billing: runBilling(row) };
};

/** The values of a JSON list given as a parameter. */
const LISTED = "(SELECT value FROM json_each(?))";
const RUN_FILTER_SQL = `
SELECT r.id, ${dimensionColumns("r")}, r.requested_model, r.runner, r.stop_cause, r.started_at, r.ended_at, r.outcome, r.cost, r.usage_source, r.amount, r.billing, t.title AS task_title, r.session_id, ${RUN_TASK_MAKER}, ${INTENT_ISSUE}${RUN_FROM}`;
/** A run as the Runs & Gates list shows it: running until it ends, on its own host or else its creator's, its id after its kind. */
const listedRunOf = (run: Row, dimensions: DimensionValues, intents: WorkIntents, names: NamedSessions): ListedRun => ({
  kind: "run",
  id: String(run.id),
  title: run.task_title as string | null,
  dimensions,
  outcome: run.ended_at ? String(run.outcome ?? "ended") : "running",
  ending: null,
  host: run.run_host as string | null,
  stopCause: run.stop_cause as string | null,
  startedAt: run.started_at as string,
  planner: () => plannerNameIn(plannersOfRun(names, run.session_id, run.task_created_by)),
  intents: intents.of({ issue: run.intent_issue_id }),
  durationMs: durationMs(run.started_at, run.ended_at),
  tokens: () => usageOf(run)?.total ?? null,
  amount: () => runAmount(run).totals,
  texts: [`run:${String(run.id)}`, run.task_title, run.run_model, run.requested_model, run.run_role, run.run_host, run.runner, run.stop_cause],
});

const NO_MODEL = { vendor: null, ...NO_MODEL_LEVELS, effort: null, billing: null };
const NO_USAGE = { tokens: () => null, amount: () => [] };

const LISTED_CHECK_SQL = `
SELECT c.id, t.title AS task_title, t.issue_id, c.commit_sha, c.started_at, c.ended_at, c.result, c.created_by, t.created_by AS task_created_by
FROM check_runs c JOIN tasks t ON t.id = c.task_id`;
/** A check run as the list shows it, under the role and the host of whoever ran it. */
function listedCheckOf(check: Row, intents: WorkIntents, names: NamedSessions): ListedRun {
  const actor = parseJson(check.created_by, null) as Actor | null;
  const role = actor === null ? null : actor.kind === "agent" ? actor.role : actor.kind;
  const host = actor?.kind === "agent" ? actor.host : null;
  return {
    kind: "check",
    id: String(check.id),
    title: check.task_title as string,
    dimensions: { role, ...NO_MODEL },
    outcome: check.ended_at ? String(check.result ?? "ended") : "running",
    ending: null,
    host,
    stopCause: null,
    startedAt: check.started_at as string,
    planner: () => plannerNameIn(plannersOfRun(names, sessionOfCheck(check), check.task_created_by)),
    intents: intents.of({ issue: check.issue_id }),
    durationMs: durationMs(check.started_at, check.ended_at),
    ...NO_USAGE,
    texts: [`check:${String(check.id)}`, check.task_title, role, actor?.kind === "human" ? "user" : null, host, check.commit_sha],
  };
}

/** A failed remote check as the list shows it: placed by its end, with nothing of a run. */
const listedRemoteCheckOf = (check: FailedRemoteCheck, intents: WorkIntents): ListedRun => ({
  kind: "remote_check",
  id: check.id,
  title: check.name,
  dimensions: { role: null, ...NO_MODEL },
  outcome: `check_${shownEnding(check) ?? "not_known"}`,
  ending: shownEnding(check),
  host: null,
  stopCause: null,
  startedAt: check.ended_at,
  intents: [...new Set(check.pull_requests.flatMap(({ id }) => intents.of({ pullRequest: id })))],
  durationMs: null,
  ...NO_USAGE,
  texts: [`remote_check:${check.id}`, check.name, check.branch, ...check.pull_requests.map(({ url }) => url)],
});

const mostHeldFirst = (options: Iterable<FilterOption>): FilterOption[] =>
  [...options].sort((a, b) => b.runs + b.sessions - a.runs - a.sessions || (a.value === null ? 1 : b.value === null ? -1 : a.value.localeCompare(b.value)));

/** One value a filter offers, null for "names none", and how many of the period's runs and main sessions hold it under the other filters. */
export type FilterOption = { value: string | null; runs: number; sessions: number };
/** GET /api/insights/filters: per filter, the values the period's runs and main sessions hold, most held first, and every intent of the repo's issues; `intents` are all the record's; and the granularity the period's charts over time have when none is chosen. */
export type InsightFilterOptions = Record<FilterName, FilterOption[]> & { intents: Intent[]; granularity: Granularity };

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
const REWORK_CAUSES = ["reopened", "failed_check", "review_comment", "human_feedback", "pull_request_fix", "review_failed", "rebase_conflict", "rebase_checks_failed"] as const;
export type ReworkCause = (typeof REWORK_CAUSES)[number];

const rateOf = (count: number, total: number): ReworkRate => ({ count, total, interval: wilsonInterval(count, total) });
/** `recorded` says whether the record holds anything of the kind it counts: without it, a zero was never measured. */
const recordedRateOf = (count: number, total: number, recorded: boolean): RecordedRate => (count > 0 || total === 0 || recorded ? rateOf(count, total) : { count: null, total, interval: null });

/** A check run that is its task's first. */
const FIRST_CHECK_RUN = "NOT EXISTS (SELECT 1 FROM check_runs e WHERE e.task_id = c.task_id AND (e.started_at < c.started_at OR (e.started_at = c.started_at AND e.id < c.id)))";

/** A task as the reads by pull request take it. */
type WorkTask = { id: string; issue_id: string; feature_id: string | null };
/**
 * The pull request each task, each review of a whole branch and each run on no task belongs to, all by the
 * rule of pullRequestOfTask: a review by the commit it judged and its time, and a run that recorded no review
 * by its end.
 */
type WorkBindings = {
  /** The pull request of the work a row names as its `bound_work`; null while it is in none. */
  pullRequestOf: (work: unknown) => BoundPullRequest | null;
  /** The tasks of each pull request, by its id; a pull request with none has no entry. */
  tasksOf: ReadonlyMap<string | null, readonly WorkTask[]>;
};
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

/** One command of a check run, as `check_runs.commands` holds it. */
type CheckCommand = { command: string; status: string; outputTail?: string | null };
const commandsOf = (check: Row) => parseJson(check.commands, []) as CheckCommand[];

/** The repo a gate decision's event names, as a push does; null for an event that names none or is no JSON. */
const GATE_EVENT_REPO = "CASE WHEN json_valid(g.event) THEN json_extract(g.event, '$.repo') END";

/** The gate that made a decision: its event's type, or the event's own text when it is no JSON, as an older one is. */
function gateOf(event: string): string {
  const parsed = parseJson(event, null) as { type?: unknown } | null;
  return typeof parsed?.type === "string" ? parsed.type : event;
}

const firstLine = (text: string) => text.trim().split("\n", 1)[0]!;

/** The label the engine marks an issue that needs triage with; its unit test holds it to the engine's own. */
export { TRIAGE_LABEL };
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

/** What the work on a feature branch delivers or decides: the pull request its tasks are in, null while one is in none, then the issues of those, and how many tasks it is. */
export type WorkDelivery = { pull_request: BoundPullRequest | null; issues: Array<{ id: string; title: string }>; tasks: number };
/** The Live page's work, a reviewer's run on a whole feature branch with the `delivery` it judges. */
type LiveWorkRead = Omit<LiveWork, "runs"> & { runs: Array<LiveRun & { delivery?: WorkDelivery }> };
/** Work on a feature branch, `covers` telling which of the branch's tasks it is on. */
type BranchWork = { id: string; feature: string; covers: (task: Row) => boolean };

/** What a Needs attention entry is about; a page tells work on a feature branch by its delivery. */
export type AttentionWorkKind = "task" | "feature" | "issue";

/** The label of an issue where the planner decided on the user's behalf and the user has not reviewed it; an integration test holds it to the engine's default label list. */
export const NEEDS_HUMAN_LABEL = "decision/needs-human";

/** Why an open issue with NEEDS_HUMAN_LABEL is in Needs attention; no exception of the engine's. */
export const DECISION_WAITS = "decision_waits";

/** One entry of the Overview's Needs attention: an exception the engine's derivation holds, or an open issue whose decision waits for the user. */
export type AttentionEntry = {
  work_id: string;
  work_name: string;
  work_kind: AttentionWorkKind;
  /** Null for work on no feature branch. */
  delivery: WorkDelivery | null;
  cause: ExceptionCause | typeof DECISION_WAITS;
  /** The commit or event an exception rests on; the label a waiting decision rests on. */
  revision: string;
  resolved_by: string;
  /** When its condition arose: the time of the event it rests on, else when its work last changed. */
  at: string | null;
};

const WORK_TABLES: Record<AttentionWorkKind, string> = { task: "tasks", feature: "features", issue: "issues" };

/** The work each cause is on, as the engine derives it: a failed task, a feature branch's review, an open issue. */
const WORK_OF_CAUSE: Record<ExceptionCause, AttentionWorkKind> = { task_failed: "task", review_failed: "feature", review_stale: "feature", outcomes_unmet: "issue", outcomes_missing: "issue", close_missed: "issue", text_edited: "issue", ticks_unconfirmed: "issue" };

/** Whether a piece of work, by its id, is in the chosen repo. */
const WORK_IN_REPO: Record<AttentionWorkKind, string> = {
  task: `${CHOSEN_REPO}SELECT 1 FROM tasks t WHERE t.id = ? AND ${TASK_IN_REPO}`,
  feature: `${CHOSEN_REPO}SELECT 1 FROM features f WHERE f.id = ? AND ${FEATURE_IN_REPO}`,
  issue: `${CHOSEN_REPO}SELECT 1 FROM issues i WHERE i.id = ? AND ${ISSUE_IN_REPO}`,
};

/**
 * The lists the dashboard shows pins on, and their kinds of row. The engine also knows the list
 * `audit`, whose page is gone: a pin stored for it stays in the record, unread.
 */
export type PagePinList = Exclude<PinList, "audit">;
type PagePinKind = Exclude<PinKind, "audit">;

export const PAGE_PIN_LISTS: readonly PagePinList[] = PIN_LISTS.filter((list) => list !== "audit");

const isPagePinKind = (kind: PinKind): kind is PagePinKind => kind !== "audit";

/** Each kind of pinned row's repo_id, by the row's id; no row when the record holds none. */
const PIN_REPO_SQL: Record<PagePinKind, string> = {
  issue: "SELECT repo_id FROM issues WHERE id = ?",
  task: "SELECT repo_id FROM tasks WHERE id = ?",
  check: "SELECT t.repo_id FROM check_runs c JOIN tasks t ON t.id = c.task_id WHERE c.id = ?",
  run: `SELECT COALESCE(t.repo_id, vt.repo_id, f.repo_id) AS repo_id${RUN_FROM} WHERE r.id = ?`,
};

/** Each kind of pinned row as its list's own read gives it, by the JSON list of the rows' ids. */
const PINNED_ROW: Record<PagePinKind, { sql: string; row: (names: NamedSessions) => (r: Row) => Row }> = {
  issue: { sql: `${ISSUE_LIST_SQL} WHERE i.id IN ${LISTED}`, row: issueRow },
  task: { sql: `${TASK_LIST_SQL} WHERE t.id IN ${LISTED}`, row: taskRow },
  run: { sql: `${RUN_SQL} WHERE r.id IN ${LISTED}`, row: runRow },
  check: { sql: `${CHECK_RUN_SQL} WHERE c.id IN ${LISTED}`, row: checkRow },
};

/** A milestone as the Milestones pages show it: its due date as YYYY-MM-DD, null for none, its repo by name, null for the project folder, whether it is mirrored from a remote and from which, such as github.com/owner/name, null for a local one, and its open and closed issues counted. */
export type MilestoneRow = { id: string; title: string; description: string; due_on: string | null; state: string; updated_at: string; repo: string | null; mirrored: boolean; remote: string | null; open_issues: number; closed_issues: number };

/** GET /api/milestones/:id: the milestone, and its issues as the Issues list reads them, open ones first, then newest first. */
export type MilestoneDetail = { milestone: MilestoneRow; issues: Row[] };

const MILESTONE_SQL = `
SELECT m.id, m.title, m.description, m.due_on, m.state, m.updated_at, m.remote_id IS NOT NULL AS mirrored, r.url AS remote, nullif(p.path, '${PROJECT_FOLDER}') AS repo,
  COALESCE(n.open_issues, 0) AS open_issues, COALESCE(n.closed_issues, 0) AS closed_issues
FROM milestones m JOIN repos p ON p.id = m.repo_id LEFT JOIN remotes r ON r.id = m.remote
LEFT JOIN (
  SELECT milestone_id, count(*) FILTER (WHERE state = 'open') AS open_issues, count(*) FILTER (WHERE state <> 'open') AS closed_issues
  FROM issues WHERE milestone_id IS NOT NULL GROUP BY milestone_id
) n ON n.milestone_id = m.id`;
const milestoneRow = (row: Row): MilestoneRow => ({ ...(row as MilestoneRow), mirrored: row.mirrored === 1 });
const MILESTONE_IN_REPO = `m.repo_id = ${CHOSEN_ID}`;
/** A milestone deleted on its remote stays in the record, marked gone, and no page shows it. */
const MILESTONE_PRESENT = "m.remote_gone_at IS NULL";

/** One pinned row of a list: what it names, the repo it belongs to, when it was pinned and the row itself. */
export type PinnedRow = { kind: PagePinKind; id: string; repo: string | null; at: string; row: Row };

/** GET /api/pins/:list: the list's pinned rows, newest pin first, and how many one repo keeps. */
export type ListPins = { cap: number; pins: PinnedRow[] };

/** How many issues are open and how many closed. */
export type IssueCount = { open: number; closed: number };

const ISSUE_COUNT_COLUMNS = "count(DISTINCT i.id) FILTER (WHERE i.state = 'open') AS open, count(DISTINCT i.id) FILTER (WHERE i.state <> 'open') AS closed";

const issueCounts = (rows: Row[]): Record<string, IssueCount> => Object.fromEntries(rows.map((r) => [String(r.name), { open: Number(r.open), closed: Number(r.closed) }]));

/** The dashboard's reads of the record, on the read-only connection it is given. */
export class RecordQueries {
  /** The engine's reads over the same read-only connection, for the derivations the dashboard shows as the engine computes them. */
  private readonly store: Store;
  /** Each feature branch's last tip read from git, by its project folder, repo and name, with when it was read. */
  private readonly tips = new Map<string, { at: number; commit: string | null }>();

  constructor(
    private readonly db: Database,
    /** How a feature branch's tip is read from git; a test hands one that counts its reads. */
    private readonly tipReader: (store: Store, projectDir: string) => FeatureTipOf = featureTipReader,
    /** The clock the tip cache runs on; a test hands one it moves itself. */
    private readonly now: () => number = Date.now,
    /** Without it, a subscription run that names no provider has no vendor recorded. */
    private readonly subscriptionVendors: SubscriptionVendors = new Map(),
  ) {
    this.store = new Store(db);
  }

  private dimensionsOf(row: Row, models: ModelList): DimensionValues {
    return dimensionValues(row, this.subscriptionVendors, models);
  }

  /** The record's list of models, which a read takes once for all its rows. */
  private modelList(): ModelList {
    return new ModelList(this.db.query("SELECT id, family, model FROM models").all() as ConstructorParameters<typeof ModelList>[0]);
  }

  private all(sql: string, ...params: (string | number)[]): Row[] {
    return this.db.query(sql).all(...params) as Row[];
  }

  /** Changes whenever another connection commits to the database, so the page knows to refetch. */
  dataVersion(): number {
    return (this.db.query("PRAGMA data_version").get() as { data_version: number }).data_version;
  }

  /** A read of `select`, narrowed to `repo` by `inRepo` when it names one. */
  private allIn(repo: string | undefined, select: string, inRepo: RepoCondition, conditions: string[], tail: string, ...params: (string | number)[]): Row[] {
    const read = narrowed(repo, select, inRepo, conditions, tail);
    return this.all(read.sql, ...read.params, ...params);
  }

  /** How many rows `from` holds where `conditions` hold, in `repo` when it names one. */
  private countIn(repo: string | undefined, from: string, inRepo: RepoCondition, conditions: string[]): number {
    const read = narrowed(repo, `SELECT count(*) AS n ${from}`, inRepo, conditions, "");
    return (this.db.query(read.sql).get(...read.params) as { n: number }).n;
  }

  issues(repo?: string): Row[] {
    return this.listedIssues(this.allIn(repo, ISSUE_LIST_SQL, ISSUE_IN_REPO, [], "ORDER BY i.id")).map(this.withPendingChange()).map(this.withIntents((issue) => ({ issue: issue.id }))).map(this.withBillings("issue"));
  }

  private listedIssues(issues: Row[]): Row[] {
    const names = new NamedSessions(this.store);
    return this.withPlanners(issues.map(issueRow(names)), names);
  }

  /** The issues given, each with the planners' sessions that made its tasks; with no task, the one that wrote it. */
  private withPlanners(issues: Row[], names: NamedSessions): Row[] {
    const tasks = Map.groupBy(this.all(`SELECT t.id, t.issue_id, t.created_by FROM tasks t WHERE t.issue_id IN ${LISTED}`, JSON.stringify(issues.map((issue) => issue.id))), (task) => task.issue_id);
    return issues.map((issue) => ({ ...issue, planners: plannersThatMade(names, tasks.get(issue.id) ?? [issue]) }));
  }

  /** Gives an issue's row its `pending_change`: `conflict` when one of its changes waits for the user, else `waiting` when one waits for GitHub, else null. One read, however many rows. */
  private withPendingChange(): (row: Row) => Row {
    const states = new Map<string, string>();
    for (const { issueId, state } of this.store.pendingChanges.outstanding(null)) {
      if (state === "conflict" || !states.has(issueId)) states.set(issueId, state);
    }
    return (row) => ({ ...row, pending_change: states.get(String(row.id)) ?? null });
  }

  /** Gives a list's row its `intents`, those of the work `refOf` reads from it. */
  private withIntents<T extends object>(refOf: (row: T) => WorkRef): (row: T) => T & { intents: Intent[] } {
    const intents = workIntents(this.db);
    return (row) => ({ ...row, intents: intents.of(refOf(row)) });
  }

  /** Gives a list's row its `billings`, those of its agent runs. */
  private withBillings(of: "task" | "issue"): <T extends object>(row: T) => T & { billings: string[] } {
    const billingsOf = workBillings(this.db, of);
    return (row) => ({ ...row, billings: billingsOf([(row as Row).id]) });
  }

  /** What an issue can name in `repo`: its milestones, each with whether it is open, closed or gone from the remote, and the types and assignees its issues use. */
  issueChoices(repo?: string): { milestones: Row[]; types: string[]; assignees: string[] } {
    const state = "CASE WHEN m.remote_gone_at IS NULL THEN m.state ELSE 'gone' END AS state";
    return {
      milestones: this.allIn(repo, `SELECT m.title, ${state}, m.remote_id IS NOT NULL AND m.remote_gone_at IS NULL AS on_remote FROM milestones m`, `m.repo_id = ${CHOSEN_ID}`, [], "ORDER BY m.title").map((m) => ({ ...m, on_remote: m.on_remote === 1 })),
      types: this.allIn(repo, "SELECT DISTINCT i.type FROM issues i", ISSUE_IN_REPO, ["i.type <> ''"], "ORDER BY i.type").map((r) => String(r.type)),
      assignees: this.allIn(repo, "SELECT DISTINCT a.value AS name FROM issues i, json_each(i.assignees) a", ISSUE_IN_REPO, [], "ORDER BY lower(a.value), a.value").map((r) => String(r.name)),
    };
  }

  /** How many open issues carry each label, over every repo; a label none carries is left out. */
  openIssuesByLabel(): Record<string, number> {
    const rows = this.all("SELECT l.value AS label, count(DISTINCT i.id) AS n FROM issues i, json_each(i.labels) l WHERE i.state = 'open' GROUP BY l.value");
    return Object.fromEntries(rows.map((r) => [String(r.label), Number(r.n)]));
  }

  /** How many open issues have each type, over every repo; a type none has is left out. */
  openIssuesByType(): Record<string, number> {
    const rows = this.all("SELECT i.type, count(*) AS n FROM issues i WHERE i.state = 'open' AND i.type <> '' GROUP BY i.type");
    return Object.fromEntries(rows.map((r) => [String(r.type), Number(r.n)]));
  }

  /** The issues of `repo`, or of every repo, that carry each label, by name; a label none carries is left out. */
  issuesByLabel(repo?: string): Record<string, IssueCount> {
    return issueCounts(this.allIn(repo, `SELECT l.value AS name, ${ISSUE_COUNT_COLUMNS} FROM issues i, json_each(i.labels) l`, ISSUE_IN_REPO, [], "GROUP BY l.value ORDER BY lower(l.value), l.value"));
  }

  /** The issues of `repo`, or of every repo, that have each type, by name; a type none has is left out. */
  issuesByType(repo?: string): Record<string, IssueCount> {
    return issueCounts(this.allIn(repo, `SELECT i.type AS name, ${ISSUE_COUNT_COLUMNS} FROM issues i`, ISSUE_IN_REPO, ["i.type <> ''"], "GROUP BY i.type ORDER BY lower(i.type), i.type"));
  }

  /** Asks the engine what it would answer to a change, over the connection that can write nothing. */
  onReadOnlyStore<T>(ask: (store: Store) => T): T {
    return ask(this.store);
  }

  milestones(repo?: string): MilestoneRow[] {
    return this.allIn(repo, MILESTONE_SQL, MILESTONE_IN_REPO, [MILESTONE_PRESENT], "ORDER BY m.title COLLATE NOCASE, m.id").map(milestoneRow);
  }

  milestoneDetail(id: string): MilestoneDetail | null {
    const milestone = this.db.query(`${MILESTONE_SQL} WHERE m.id = ? AND ${MILESTONE_PRESENT}`).get(id) as Row | null;
    if (!milestone) return null;
    const issues = this.all(`${ISSUE_LIST_SQL} WHERE i.milestone_id = ? ORDER BY i.state = 'open' DESC, opened_at DESC, i.id DESC`, id);
    return { milestone: milestoneRow(milestone), issues: this.listedIssues(issues).map(this.withPendingChange()) };
  }

  /** GET /api/remote-edits: somebody else's edits of issue titles that wait for the user, the oldest first, each with its issue. */
  editedTitles(repo?: string): ListedRemoteEdit[] {
    return listRemoteEdits(this.store, "open", { withhold: false }).filter(({ on, edit }) => on.kind === "issue" && edit.field === "title" && (repo === undefined || on.repo === repo));
  }

  issueDetail(id: string): Row | null {
    const issue = this.db.query(`${ISSUE_SQL} WHERE i.id = ?`).get(id) as Row | null;
    if (!issue) return null;
    const names = new NamedSessions(this.store);
    const comments = this.all(`${COMMENT_SQL} WHERE d.issue_id = ? ORDER BY d.id`, id).map((r) => shape(names, r));
    const decision = [...comments].reverse().find((d) => d.kind === "decision") ?? null;
    return {
      issue: this.withPendingChange()(this.withPlanners([shape(names, issue, { labels: [], assignees: [], linked_branches: [] })], names)[0]!),
      pending: shownPending(this.store, id),
      remote_edits: remoteEditsOfIssue(this.store, id),
      ticks_to_confirm: ticksToConfirm(this.store, id),
      repo: (this.db.query("SELECT path FROM repos WHERE id = ?").get(issue.repo_id as string | null) as { path: string } | null)?.path ?? null,
      relationships: this.relationships(id),
      intent: workIntents(this.db).of({ issue: id }).find((intent) => intent.id !== id) ?? null,
      pull_requests: this.all(ISSUE_PULL_REQUEST_SQL, id).map((r) => ({ ...r, draft: r.draft === 1 })),
      comments,
      decision_in_force: decision?.id ?? null,
      ...this.taskGroups(id, names),
      milestones: this.all("SELECT DISTINCT m.title AS milestone FROM issues i JOIN milestones m ON m.id = i.milestone_id ORDER BY m.title").map((r) => r.milestone),
    };
  }

  /** The issues linked to this one by live links, each group oldest link first; `links` are its own, `linked` those other issues hold to it. */
  private relationships(id: string): { links: Row[]; linked: Row[] } {
    const read = (own: string, other: string) =>
      this.all(
        `SELECT l.kind, l.stage, i.id, i.title, i.state, i.updated_at FROM issue_links l JOIN issues i ON i.id = l.${other}
          WHERE l.${own} = ? AND l.removed_at IS NULL ORDER BY l.id`,
        id,
      );
    return { links: read("issue_id", "target_id"), linked: read("target_id", "issue_id") };
  }

  /** The Tasks list, narrowed to the tasks in one of `deliveries` when it names any. */
  tasks(repo?: string, deliveries: readonly Delivery[] = []): Row[] {
    const tasks = this.allIn(repo, TASK_LIST_SQL, TASK_IN_REPO, [], "ORDER BY t.id").map(taskRow(new NamedSessions(this.store)));
    const closings = this.closings(repo);
    const boundTo = this.bindings(tasks, closings);
    const kept = tasks.filter((task) => {
      const delivery = deliveryOf(String(task.state), boundTo.get(String(task.id)) ?? null);
      return deliveries.length === 0 || (delivery !== null && deliveries.includes(delivery));
    });
    return this.listedTasks(kept, failedRemoteChecks(this.store), closings, boundTo).map(this.withIntents((task) => ({ issue: task.issue_id }))).map(this.withBillings("task"));
  }

  /** How many tasks the Tasks list keeps under the delivery `none`, in a fixed number of reads. */
  private tasksInNoPullRequest(repo?: string): number {
    const tasks = this.allIn(repo, "SELECT t.id, t.feature_id, t.commit_sha, t.state FROM tasks t", TASK_IN_REPO, [], "");
    const boundTo = this.bindings(tasks, this.closings(repo));
    return tasks.filter((task) => deliveryOf(String(task.state), boundTo.get(String(task.id)) ?? null) === "none").length;
  }

  /** Tasks as the Tasks page lists them: their totals, the pull request each is bound to, their failed remote checks and when each was closed. */
  private listedTasks(tasks: Row[], checks: ReturnType<typeof failedRemoteChecks>, closings: Row[], boundTo = this.bindings(tasks, closings), branchReviews = this.branchReviewsOfTasks()): Row[] {
    const closedAt = new Map(closings.map((task) => [task.id, task.at]));
    return this.withRemoteChecks(this.withTotals(withPullRequests(tasks, boundTo), branchReviews), checks).map((task) => ({ ...task, closed_at: closedAt.get(task.id) ?? null }));
  }

  /** The tasks given, each with how `checks` tie it to a failed remote check: one may come from it, or it fixes one. */
  private withRemoteChecks(tasks: Row[], checks: FailedRemoteCheck[]): Row[] {
    const idsOf = (linked: (check: FailedRemoteCheck) => LinkedTask[]) => new Set(checks.flatMap((check) => linked(check).map((task) => task.id)));
    const mayComeFrom = idsOf((check) => check.may_come_from);
    const fixes = idsOf((check) => check.fixed_by);
    return tasks.map((task) => {
      const id = String(task.id);
      return { ...task, remote_checks: [...(mayComeFrom.has(id) ? ["may_come_from"] : []), ...(fixes.has(id) ? ["fixes"] : [])] };
    });
  }

  private branchReviewsOfTasks(): BranchReviewsOfTasks {
    const reviewsOf: BranchReviewsOfTasks = new Map();
    for (const { review, tasks } of tasksOfBranchReviews(this.store)) {
      for (const task of tasks) reviewsOf.set(task.id, [...(reviewsOf.get(task.id) ?? []), { id: review.id, runId: review.runId, sharedWith: tasks.length }]);
    }
    return reviewsOf;
  }

  /** The runs behind each task given, those of the branch reviews that covered it included: a run that served several has a row for each. */
  private runsBehind(tasks: Row[], branchReviews: BranchReviewsOfTasks): Row[] {
    const reviewerRuns = tasks.flatMap((task) => (branchReviews.get(String(task.id)) ?? []).map((review) => [task.id, review.runId]));
    return this.all(TASK_RUNS_SQL, JSON.stringify(tasks.map((task) => task.id)), JSON.stringify(reviewerRuns));
  }

  /** The tasks given, each with the tokens and the amount of its runs. */
  private withTotals(tasks: Row[], branchReviews: BranchReviewsOfTasks): Row[] {
    const runsOf = Map.groupBy(this.runsBehind(tasks, branchReviews), (run) => run.task_id);
    return tasks.map((task) => ({ ...task, ...usageOfRuns(runsOf.get(task.id) ?? []) }));
  }

  /** The runs given, each with its amount as the pages show it in place of the columns it is read from. */
  private withAmounts(runs: Row[]): Row[] {
    const shown = this.amountReader();
    return runs.map((run) => {
      const { billing: _billing, provider: _provider, host_report: _report, ...rest } = run;
      return { ...rest, amount: shown(run) };
    });
  }

  /** Reads stored amounts as the pages show them, the same prices read once. */
  private amountReader(): (run: Row) => ShownAmount | null {
    const held = new Map<string, PriceRow[]>();
    const once = (key: unknown, read: () => PriceRow[]): PriceRow[] => {
      const text = JSON.stringify(key);
      if (!held.has(text)) held.set(text, read());
      return held.get(text)!;
    };
    const prices: PriceReader = {
      withIds: (ids) => once(ids, () => this.store.prices.pricesWithIds(ids)),
      ofModel: (model, provider) => once({ model, provider }, () => this.store.prices.pricesOf([model], provider)),
    };
    return (run) => shownAmountOf(run as AmountRow & { host_report: string | null; provider: string | null }, prices);
  }

  taskDetail(id: string): Row | null {
    const task = this.db.query(`${TASK_SQL} WHERE t.id = ?`).get(id) as Row | null;
    if (!task) return null;
    const names = new NamedSessions(this.store);
    const branchReviews = this.branchReviewsOfTasks();
    const sharedWith = new Map((branchReviews.get(id) ?? []).map((review) => [review.id, review.sharedWith]));
    return {
      task: this.withTotals(withPullRequests([taskRow(names)(task)], this.bindings([task], this.closingsOf([task]))), branchReviews)[0],
      check_runs: this.all(`${CHECK_RUN_SQL} WHERE c.task_id = ? ORDER BY c.id DESC`, id).map(checkRow(names)),
      runs: this.withAmounts(this.all(`${RUN_SQL} WHERE r.task_id = ? ORDER BY r.id DESC`, id).map(runRow(names))),
      reviews: this.all(TASK_REVIEW_SQL, id, JSON.stringify([...sharedWith.keys()])).map((r) => ({ ...shape(names, r, { findings: [] }), shared_with: sharedWith.get(String(r.id)) ?? r.shared_with, run: this.runById(r.run_id, names) })),
      ...failedRemoteChecksOfTask(this.store, id),
    };
  }

  private runById(id: unknown, names: NamedSessions): Row | null {
    const run = this.db.query(`${RUN_SQL} WHERE r.id = ?`).get(id as string | null) as Row | null;
    return run && this.withAmounts([runRow(names)(run)])[0]!;
  }

  /** The Pull Requests list, each with the issues it is linked to, once each: those it closes, then those of the tasks bound to it. */
  pullRequests(repo?: string): Array<PullRequestRow & { intents: Intent[]; billings: string[]; linked_issues: IssueOfPullRequest[]; planners: WorkPlanner[] }> {
    const tasks = this.all("SELECT t.id, t.issue_id, t.feature_id, t.commit_sha, t.created_by, i.title AS issue_title FROM tasks t JOIN issues i ON i.id = t.issue_id ORDER BY t.id");
    const boundTo = this.bindings(tasks, this.closings(undefined));
    const served = Map.groupBy(tasks, (task) => boundTo.get(String(task.id))?.id ?? null);
    const closed = closedIssuesByPullRequest(this.db);
    const linkedIssues = (id: string): IssueOfPullRequest[] => {
      const issues = [...(closed.get(id) ?? []), ...(served.get(id) ?? []).map((task) => ({ id: String(task.issue_id), title: String(task.issue_title) }))];
      return [...new Map(issues.map((issue) => [issue.id ?? issue.number, issue])).values()];
    };
    const names = new NamedSessions(this.store);
    const features = new Map(this.all("SELECT f.id, f.created_by FROM features f").map((feature) => [feature.id, feature]));
    const taskOf = new Map(tasks.map((task) => [task.id, task]));
    const tasksOf = ({ id, task_id }: PullRequestRow) => [served.get(id) ?? [], taskOf.get(task_id) ?? []].flat();
    const billingsOf = workBillings(this.db, "task");
    return pullRequestRows(this.db, repo ?? null, this.openerReader(names))
      .map(this.withIntents((pullRequest) => ({ pullRequest: pullRequest.id })))
      .map((pullRequest) => ({ ...pullRequest, linked_issues: linkedIssues(pullRequest.id), billings: billingsOf(tasksOf(pullRequest).map((task) => task.id)), planners: plannersOfPullRequest(names, tasksOf(pullRequest), features.get(pullRequest.feature_id) ?? null) }));
  }

  /** Reads who a pull request's row says made it, in which session when that was a planner, and what any other agent ran on. */
  private openerReader(names: NamedSessions): OpenerReader {
    return (createdBy) => {
      const actor = parseJson(createdBy, null) as Actor | null;
      return { created_by: actor, author_session: plannerSessionOf(names, actor), author_ran_on: names.ranOnOf(actor, null) };
    };
  }

  pullRequestDetail(id: string): (PullRequestDetail & { pull_request: { planners: WorkPlanner[] } }) | null {
    const names = new NamedSessions(this.store);
    const detail = pullRequestDetail(this.db, this.store, id, this.openerReader(names), (pullRequest, closedIssues) => this.pullRequestTasks(pullRequest, closedIssues));
    if (detail === null) return null;
    const { task_id, feature_id } = detail.pull_request;
    const tasks = this.all(`SELECT t.id, t.created_by FROM tasks t WHERE t.id IN ${LISTED}`, JSON.stringify([task_id, ...detail.tasks.map((task) => task.id)]));
    const [feature = null] = this.all("SELECT f.id, f.created_by FROM features f WHERE f.id = ?", feature_id ?? "");
    return { ...detail, pull_request: { ...detail.pull_request, planners: plannersOfPullRequest(names, tasks, feature) } };
  }

  /** The tasks bound to a pull request, and how each issue it closes or serves shares its tasks out between this pull request and others. */
  private pullRequestTasks(pullRequest: { id: string; task_id: string | null; feature_id: string | null }, closedIssues: string[]): Pick<PullRequestDetail, "tasks" | "tasks_usage" | "issue_tasks"> {
    const ofIssues = this.all(
      "SELECT t.id, t.issue_id, t.feature_id, t.commit_sha, t.state FROM tasks t WHERE t.issue_id IN (SELECT issue_id FROM tasks WHERE id = ?1 OR feature_id = ?2 UNION SELECT value FROM json_each(?3)) ORDER BY t.id",
      pullRequest.task_id as string,
      pullRequest.feature_id as string,
      JSON.stringify(closedIssues),
    );
    const closings = this.closingsOf(ofIssues);
    const boundTo = this.bindings(ofIssues, closings);
    const here = (task: Row) => boundTo.get(String(task.id))?.id === pullRequest.id;
    const issueIds = [...new Set([...closedIssues, ...ofIssues.filter(here).map((task) => String(task.issue_id))])].sort();
    const counted = Map.groupBy(ofIssues.filter((task) => task.state !== ABANDONED), (task) => String(task.issue_id));
    const issues = new Map(this.all("SELECT i.id, i.title, i.state FROM issues i WHERE i.id IN (SELECT value FROM json_each(?))", JSON.stringify(issueIds)).map((issue) => [String(issue.id), issue]));
    return {
      ...this.asPullRequestTasks(this.all(`${TASK_LIST_WITH_SPEC_SQL} WHERE t.id IN (SELECT value FROM json_each(?)) ORDER BY t.id`, JSON.stringify(ofIssues.filter(here).map((task) => task.id))).map(taskRow(new NamedSessions(this.store))), closings),
      issue_tasks: issueIds.map((id) => {
        const tasks = counted.get(id) ?? [];
        const elsewhere = new Map<string, BoundPullRequest & { tasks: number }>();
        for (const task of tasks) {
          const other = boundTo.get(String(task.id)) ?? null;
          if (other !== null && other.id !== pullRequest.id) elsewhere.set(other.id, { ...other, tasks: (elsewhere.get(other.id)?.tasks ?? 0) + 1 });
        }
        const issue = issues.get(id)!;
        return {
          issue: { id, title: String(issue.title), state: String(issue.state) },
          here: tasks.filter(here).length,
          total: tasks.length,
          elsewhere: [...elsewhere.values()].sort(byOpening),
          in_no_pull_request: tasks.filter((task) => (boundTo.get(String(task.id)) ?? null) === null).length,
        };
      }),
    };
  }

  /** One group for each pull request that cites the issue, as it closes it or holds a task of it, oldest first, with the tasks bound to it; those bound to none last. */
  private taskGroups(issueId: string, names: NamedSessions): { task_groups: TaskGroup[]; tasks_usage: TasksUsage } {
    const listed = this.all(`${TASK_LIST_WITH_SPEC_SQL} WHERE t.issue_id = ? ORDER BY t.id`, issueId).map(taskRow(names));
    const closings = this.closingsOf(listed);
    const boundTo = this.bindings(listed, closings);
    const closing = closingPullRequests(this.db, issueId);
    const { tasks, tasks_usage } = this.asPullRequestTasks(listed, closings);
    const tasksIn = Map.groupBy(tasks, (task) => boundTo.get(task.id)?.id ?? null);
    const citing = new Map([...closing.values(), ...boundTo.values()].flatMap((pullRequest) => (pullRequest === null ? [] : [[pullRequest.id, pullRequest] as const])));
    const unbound = tasksIn.get(null);
    const task_groups = [
      ...[...citing.values()].sort(byOpening).map((pull_request) => ({ pull_request, closes_issue: closing.has(pull_request.id), tasks: tasksIn.get(pull_request.id) ?? [] })),
      ...(unbound === undefined ? [] : [{ pull_request: null, closes_issue: false, tasks: unbound }]),
    ];
    return { task_groups, tasks_usage };
  }

  /** What each piece of work on a feature branch delivers, by its id, in a fixed number of reads; one on no task is in its branch's open pull request. */
  private deliveriesOf(works: readonly BranchWork[]): Map<string, WorkDelivery> {
    if (works.length === 0) return new Map();
    const features = [...new Set(works.map((work) => work.feature))];
    const tasks = this.all(
      `SELECT t.id, t.feature_id, t.issue_id, i.title AS issue_title, t.commit_sha, t.state, t.created_at FROM tasks t JOIN issues i ON i.id = t.issue_id WHERE t.feature_id IN ${LISTED} ORDER BY t.id`,
      JSON.stringify(features),
    );
    const boundTo = this.bindings([...tasks, ...features.map((id) => ({ id, feature_id: id, commit_sha: null }))], this.closingsOf(tasks));
    const boundOf = (id: unknown) => boundTo.get(String(id)) ?? null;
    return new Map(
      works.map(({ id, feature, covers }) => {
        const own = tasks.filter((task) => task.feature_id === feature && covers(task));
        const unbound = own.filter((task) => boundOf(task.id) === null);
        const newest = own.length === 0 ? boundOf(feature) : (own.flatMap((task) => boundOf(task.id) ?? []).sort(byOpening).at(-1) ?? null);
        const issues = new Map(unbound.map((task) => [task.issue_id, { id: String(task.issue_id), title: String(task.issue_title) }]));
        return [id, { pull_request: unbound.length > 0 ? null : newest, issues: [...issues.values()], tasks: own.length }];
      }),
    );
  }

  /** The runs given, a reviewer's run on a whole feature branch with the `delivery` it judged: the tasks its reviews covered, or with none recorded the branch's tasks made by its start. */
  private withDeliveries(runs: Row[]): Row[] {
    const onBranch = runs.filter((run) => run.role === REVIEWER && run.feature_id !== null && run.issue_id === null);
    if (onBranch.length === 0) return runs;
    const covered = new Map<string, Set<string>>();
    for (const [task, reviews] of this.branchReviewsOfTasks()) {
      for (const { runId } of reviews) if (runId !== null) covered.set(runId, (covered.get(runId) ?? new Set()).add(task));
    }
    const deliveries = this.deliveriesOf(
      onBranch.map((run) => {
        const tasks = covered.get(String(run.id));
        const madeByStart = (task: Row) => task.state !== ABANDONED && String(task.created_at) <= String(run.started_at);
        return { id: String(run.id), feature: String(run.feature_id), covers: (task) => tasks?.has(String(task.id)) ?? madeByStart(task) };
      }),
    );
    return runs.map((run) => {
      const delivery = deliveries.get(String(run.id));
      return delivery === undefined ? run : { ...run, delivery };
    });
  }

  /** The pull request each task is bound to, by the one rule every read shares. Each task has an object of its own, so compare pull requests by id. */
  private bindings(tasks: Row[], closings: Row[]): Map<string, BoundPullRequest | null> {
    const closedAt = new Map(closings.map((task) => [task.id, task.at as string | null]));
    return taskBindings(
      this.db,
      tasks.map((task) => ({ id: String(task.id), feature_id: task.feature_id as string | null, commit_sha: task.commit_sha as string | null, closed_at: closedAt.get(task.id) ?? null })),
      this.baseBranchReader(),
    );
  }

  /** Each repo's base branch by the settings in force, read once and only when asked for; null when none is set or the settings cannot be read. */
  private baseBranchReader(): (repo: string) => string | null {
    let settings: Settings | null | undefined;
    return (repo) => {
      if (settings === undefined) settings = this.readableSettings();
      if (settings === null) return null;
      return (settings.repos === null ? settings.base_branch : settings.repos[repo]?.base_branch) ?? null;
    };
  }

  /** The settings in force; null while they cannot be read. */
  private readableSettings(): Settings | null {
    try {
      return readSettings(this.store);
    } catch (error) {
      if (!(error instanceof SettingError)) throw error;
      return null;
    }
  }

  /** The tasks given as a pull request's page draws them, from the rows the Tasks page lists: each with its issue, its newest worker run's model and how long its ended worker runs took; and what they used together. */
  private asPullRequestTasks(listed: Row[], closings: Row[]): { tasks: PullRequestTask[]; tasks_usage: TasksUsage } {
    const branchReviews = this.branchReviewsOfTasks();
    const runs = new Map(this.runsBehind(listed, branchReviews).map((run) => [run.id, run]));
    const ids = JSON.stringify(listed.map((task) => task.id));
    const workOf = Map.groupBy(this.all(WORKER_RUNS_SQL, WORKER, ids), (run) => run.task_id);
    const issueStates = new Map(this.all("SELECT i.id, i.state FROM issues i WHERE i.id IN (SELECT t.issue_id FROM tasks t WHERE t.id IN (SELECT value FROM json_each(?)))", ids).map((issue) => [issue.id, String(issue.state)]));
    const tasks = this.listedTasks(listed, [], closings, undefined, branchReviews).map((task): PullRequestTask => {
      const work = workOf.get(task.id) ?? [];
      const newest = work.at(-1);
      const ended = work.filter((run) => run.ended_at !== null);
      const intent = (task.spec as { intent?: unknown } | null)?.intent;
      return {
        id: String(task.id),
        title: String(task.title),
        state: String(task.state),
        kind: task.kind as string | null,
        intent: typeof intent === "string" && intent !== "" ? intent : null,
        commit_sha: task.commit_sha as string | null,
        agent_runs: Number(task.agent_runs),
        tokens: task.tokens as TaskTokenTotal,
        amount: task.amount as TaskAmountTotal,
        closed_at: task.closed_at as string | null,
        ...(newest === undefined ? { ...NOT_RECORDED, ran_another_model: false } : runRanOn(newest as RanOnRow)),
        model: (newest?.model ?? null) as string | null,
        requested_model: (newest?.requested_model ?? null) as string | null,
        work_ms: ended.length === 0 ? null : ended.reduce((sum, run) => sum + Date.parse(String(run.ended_at)) - Date.parse(String(run.started_at)), 0),
        issue: { id: String(task.issue_id), title: String(task.issue_title), state: issueStates.get(task.issue_id)! },
      };
    });
    return { tasks, tasks_usage: usageOfRuns([...runs.values()]) };
  }

  /** The pull request of all the record's work, in a fixed number of reads. */
  private workBindings(): WorkBindings {
    const tasks = this.all("SELECT t.id, t.issue_id, t.feature_id, t.commit_sha FROM tasks t ORDER BY t.id");
    const reviews = this.all("SELECT v.id, v.feature_id, v.commit_sha, v.created_at AS at FROM reviews v WHERE v.feature_id IS NOT NULL");
    const runs = this.all("SELECT r.id, r.feature_id, NULL AS commit_sha, r.ended_at AS at FROM runs r WHERE r.task_id IS NULL AND r.feature_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM reviews v WHERE v.run_id = r.id)");
    const boundTo = this.bindings([...tasks, ...reviews, ...runs], [...this.closings(undefined), ...reviews, ...runs]);
    const pullRequestOf = (work: unknown) => boundTo.get(String(work)) ?? null;
    const held = tasks.map((task): WorkTask => ({ id: String(task.id), issue_id: String(task.issue_id), feature_id: task.feature_id as string | null }));
    return { pullRequestOf, tasksOf: Map.groupBy(held, (task) => pullRequestOf(task.id)?.id ?? null) };
  }

  /** The newest `limit` of the runs the filters keep. */
  runs(limit: number, repo?: string, filters: RunFilters = NO_RUN_FILTERS): Row[] {
    const kept = this.keptRuns(filters);
    return this.withAmounts(this.allIn(repo, RUN_SQL, RUN_IN_REPO, kept.conditions, "ORDER BY r.id DESC LIMIT ?", ...kept.params, limit).map(runRow(new NamedSessions(this.store))));
  }

  /** The page of Runs & Gates' list from row `offset` on: its rows are filtered, searched and sorted over the whole record before the page is cut. */
  runList(ask: { filters: RunFilters; sort: RunSort; offset: number }, repo?: string): RunList {
    const remoteChecks = this.failedChecks(Number.MAX_SAFE_INTEGER, repo);
    const names = new NamedSessions(this.store);
    const intents = workIntents(this.db);
    const models = this.modelList();
    const listed = [
      ...this.allIn(repo, RUN_FILTER_SQL, RUN_IN_REPO, [], "").map((run) => listedRunOf(run, this.dimensionsOf(run, models), intents, names)),
      ...this.allIn(repo, LISTED_CHECK_SQL, TASK_IN_REPO, [], "").map((check) => listedCheckOf(check, intents, names)),
      ...remoteChecks.map((check) => listedRemoteCheckOf(check, intents)),
    ];
    const { page, ...counts } = pageOfRuns(listed, ask);
    const idsOf = (kind: ListedRun["kind"]) => JSON.stringify(page.filter((row) => row.kind === kind).map((row) => row.id));
    const byId = <T extends { id?: unknown }>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
    const runs = byId(this.withDeliveries(this.withAmounts(this.all(`${RUN_SQL} WHERE r.id IN ${LISTED}`, idsOf("run")).map(runRow(names)))));
    const checks = byId(this.all(`${CHECK_RUN_SQL} WHERE c.id IN ${LISTED}`, idsOf("check")).map(checkRow(names)));
    const remote = byId(remoteChecks);
    const rows = page.map(({ kind, id }) => (kind === "remote_check" ? { kind, row: remote.get(id)! } : { kind, row: (kind === "run" ? runs : checks).get(id)! }));
    return { rows, ...counts, intents: intents.all };
  }

  /**
   * The condition on a run `r`, and its parameters, that keeps what the filters keep; none without a
   * filter. The Runs & Gates list, Per Session and Per Day all read through it, so they count the same runs.
   */
  private keptRuns(filters: RunFilters): { conditions: string[]; params: string[] } {
    if (!hasRunFilters(filters)) return { conditions: [], params: [] };
    const intents = workIntents(this.db);
    const names = new NamedSessions(this.store);
    const models = this.modelList();
    const kept = this.all(RUN_FILTER_SQL).filter((run) => passesRunFilters(listedRunOf(run, this.dimensionsOf(run, models), intents, names), filters));
    return { conditions: [`r.id IN ${LISTED}`], params: [JSON.stringify(kept.map((run) => run.id))] };
  }

  /** How many rows each list of Runs & Gates has before its limit cuts it: the runs the filters keep, their sessions and their days at `tzOffset` minutes east of UTC, and every check, failed remote check and gate decision. */
  runTotals(tzOffset: number, repo?: string, filters: RunFilters = NO_RUN_FILTERS): RunTotals {
    const kept = this.keptRuns(filters);
    const [runs] = this.allIn(repo, `SELECT count(*) AS n, count(DISTINCT r.session_id) AS sessions${RUN_FROM}`, RUN_IN_REPO, kept.conditions, "", ...kept.params) as [{ n: number; sessions: number }];
    const every = repo === undefined && !hasRunFilters(filters);
    return {
      runs: runs.n,
      sessions: every ? (this.db.query("SELECT count(*) AS n FROM sessions").get() as { n: number }).n : runs.sessions,
      days: this.runDays(tzOffset, repo, kept).size,
      checks: this.countIn(repo, "FROM check_runs c JOIN tasks t ON t.id = c.task_id", TASK_IN_REPO, []),
      failedChecks: failedRemoteCheckCount(this.store, this.repoIdOf(repo)),
      gateDecisions: this.countIn(repo, "FROM gate_decisions g", GATE_IN_REPO, []),
    };
  }

  /** The days the kept runs started on, as Per Day lists them. */
  private runDays(tzOffset: number, repo: string | undefined, kept: { conditions: string[]; params: string[] }): Set<string> {
    const runs = this.allIn(repo, `SELECT DISTINCT r.started_at${RUN_FROM}`, RUN_IN_REPO, kept.conditions, "", ...kept.params);
    return new Set(runs.map((run) => dayAt(String(run.started_at), tzOffset)).filter((day) => day !== null));
  }

  /**
   * One row per session, newest first: its name, its runs, those with no cost, and its tokens per model, the
   * session's own cost and its runs' summed. Narrowed to a repo or filtered: only the sessions with a
   * run kept, each with only those runs and their tokens, as a session's own cost is no run's.
   */
  sessionMeasures(limit: number, repo?: string, filters: RunFilters = NO_RUN_FILTERS): Row[] {
    const every = repo === undefined && !hasRunFilters(filters);
    const kept = this.keptRuns(filters);
    const runsOf = new Map<unknown, Row[]>();
    for (const run of this.allIn(repo, `SELECT r.session_id, r.cost${RUN_FROM}`, RUN_IN_REPO, ["r.session_id IS NOT NULL", ...kept.conditions], "", ...kept.params)) {
      runsOf.set(run.session_id, [...(runsOf.get(run.session_id) ?? []), run]);
    }
    const select = "SELECT s.id, s.role, s.host, s.started_at, s.ended_at, s.cost FROM sessions s";
    const newest = "ORDER BY s.started_at DESC, s.id DESC LIMIT ?";
    const sessions = every ? this.all(`${select} ${newest}`, limit) : this.all(`${select} WHERE s.id IN ${LISTED} ${newest}`, JSON.stringify([...runsOf.keys()]), limit);
    const names = new NamedSessions(this.store);
    return sessions.map((s) => {
      const costs = (runsOf.get(s.id) ?? []).map((run) => runCostOf(run.cost));
      const tokens = new TokensPerModel();
      if (every) tokens.add(runCostOf(s.cost));
      for (const cost of costs) tokens.add(cost);
      return { ...names.now(String(s.id)), id: s.id, role: s.role, started_at: s.started_at, ended_at: s.ended_at, runs: costs.length, unmeasured: costs.filter((cost) => cost === null).length, tokens: tokens.rows() };
    });
  }

  /**
   * One row per day a run started on, newest first, the day read at `tzOffset` minutes east of UTC:
   * its runs, those with no cost, its tokens per model, and the summed duration of those that ended.
   * Filtered: only the runs the filters keep.
   */
  dayMeasures(tzOffset: number, limit: number, repo?: string, filters: RunFilters = NO_RUN_FILTERS): Row[] {
    type Day = { day: string; runs: number; unmeasured: number; tokens: TokensPerModel; duration_ms: number };
    const days = new Map<string, Day>();
    const kept = this.keptRuns(filters);
    for (const run of this.allIn(repo, `SELECT r.started_at, r.ended_at, r.cost${RUN_FROM}`, RUN_IN_REPO, kept.conditions, "", ...kept.params)) {
      const day = dayAt(String(run.started_at), tzOffset);
      if (day === null) continue;
      let held = days.get(day);
      if (held === undefined) days.set(day, (held = { day, runs: 0, unmeasured: 0, tokens: new TokensPerModel(), duration_ms: 0 }));
      held.runs += 1;
      const cost = runCostOf(run.cost);
      if (cost === null) held.unmeasured += 1;
      held.tokens.add(cost);
      held.duration_ms += durationMs(run.started_at, run.ended_at) ?? 0;
    }
    return [...days.values()]
      .sort((a, b) => b.day.localeCompare(a.day))
      .slice(0, limit)
      .map((d) => ({ day: d.day, runs: d.runs, unmeasured: d.unmeasured, tokens: d.tokens.rows(), duration_ms: d.duration_ms }));
  }

  /** Today, as YYYY-MM-DD, at `tzOffset` minutes east of UTC. */
  today(tzOffset: number): string {
    return dayAt(new Date(this.now()).toISOString(), tzOffset)!;
  }

  /** The first day at `tzOffset` that any Insights read buckets a row on, null for an empty record. */
  private firstDay(tzOffset: number): string | null {
    const first = this.db
      .query("SELECT min(at) AS at FROM (SELECT min(started_at) AS at FROM runs UNION ALL SELECT min(created_at) FROM reviews UNION ALL SELECT min(started_at) FROM check_runs UNION ALL SELECT min(started_at) FROM sessions UNION ALL SELECT min(at) FROM events)")
      .get() as { at: string | null } | null;
    return typeof first?.at === "string" ? dayAt(first.at, tzOffset) : null;
  }

  /** The period's days at the scope's offset; All Time starts on the record's first day, or on `to` when that is later. A read of several periods takes the list of models once and hands it to each. */
  private insightWindow(scope: InsightScope, models = this.modelList()): InsightWindow {
    const { period, tzOffset } = scope;
    const first = period.from ?? this.firstDay(tzOffset) ?? period.to;
    const days = daysBetween(first < period.to ? first : period.to, period.to);
    const startOf = (day: string) => Date.parse(`${day}T00:00:00.000Z`) - tzOffset * MINUTE_MS;
    const since = new Date(startOf(days[0]!) - DAY_MS).toISOString();
    const until = new Date(startOf(addDays(period.to, 1)) + DAY_MS).toISOString();
    const granularity = scope.granularity ?? defaultGranularity(days.length);
    const buckets = timeBuckets(days, granularity);
    const bucketOf = new Map(buckets.flatMap((bucket, i) => (granularity === "hour" ? [bucket.from] : daysBetween(bucket.from, bucket.to)).map((place) => [place, i] as const)));
    return { granularity, days, buckets, bucketOf, since, until, tzOffset, filters: scope.filters, keeps: intentFilter(this.db, scope.filters.intent), models };
  }

  /** The rows of `select` whose `at` column falls in the window, each with its place there. */
  private inWindow(window: InsightWindow, repo: string | undefined, select: string, inRepo: RepoCondition, at: string, conditions: string[] = []): Array<Row & { day: string }> {
    return this.allIn(repo, select, inRepo, [`${at} >= ?`, `${at} < ?`, ...conditions], "", window.since, window.until).flatMap((row) => {
      const day = placeIn(window, String(row.at));
      return day === null ? [] : [{ ...row, day }];
    });
  }

  /** The window's runs with `columns`, those the filters keep but `except`'s. */
  private runsInWindow(window: InsightWindow, repo: string | undefined, columns: string, except?: InsightDimension): Array<Row & { day: string }> {
    return this.inWindow(window, repo, `SELECT r.started_at AS at, ${columns}, ${INTENT_ISSUE}, ${dimensionColumns("r")}${RUN_FROM}`, RUN_IN_REPO, "r.started_at").filter(
      (run) => passesFilters(this.dimensionsOf(run, window.models), window.filters, except) && window.keeps({ issue: run.intent_issue_id }),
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
      (review) => passesFilters(this.dimensionsOf(review, window.models), window.filters) && window.keeps({ issue: review.intent_issue_id, feature: review.intent_feature_id }),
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
    const rows = this.all(SESSION_USAGE_SQL, window.since, window.until);
    const recorded = new Map<string, { host: string; role: string; vendor: string | null; billing: string; startedAt: string; cost: ModelUsage[] | null; amount: BilledAmount | null; readings: Array<{ at: string; cost: ModelUsage[] }> }>();
    for (const row of rows) {
      const id = String(row.id);
      let session = recorded.get(id);
      if (session === undefined) recorded.set(id, (session = { host: String(row.host), role: String(row.role), vendor: servedBy(row as VendorSource, this.subscriptionVendors), billing: billedName(billedOf(row as BillingSource)), startedAt: String(row.started_at), cost: measuredCost(row), amount: storedAmount(row), readings: [] }));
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
    const intents = workIntents(this.db);
    const runs = this.runsInWindow(unfiltered, scope.repo, "r.id").map((run) => {
      const { intent_issue_id: issue } = run;
      return { values: this.dimensionsOf(run, window.models), intents: intents.of({ issue }), kept: window.keeps({ issue }) };
    });
    const sessions = this.sessionsInWindow(unfiltered, scope.repo).map((session) => ({ session, held: sessionDimensionValues(session) }));
    /** The filters with each value a choice above it excludes left out, filled from the highest down. */
    const standing: InsightFilters = { ...scope.filters };
    const optionsOf = (dimension: InsightDimension): FilterOption[] => {
      const options = new Map<string | null, FilterOption>();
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
    const intentOptions = (): FilterOption[] => {
      const idsOf = (held: readonly Intent[]) => (held.length === 0 ? [null] : held.map(({ id }) => id));
      const ofIssues = this.allIn(scope.repo, "SELECT i.id FROM issues i", ISSUE_IN_REPO, [], "").flatMap((issue) => idsOf(intents.of({ issue: issue.id })));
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
    return { series: slotsOf([...ofRuns, ...ofSessions]), roles: slotsOf([...runs.map((run) => this.dimensionsOf(run, models).role!), ...sessions.map((session) => session.role)]) };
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
      into.uses.push({ ...use, role: this.dimensionsOf(run, window.models).role!, outputTokens: tokensOf(cost)!.output });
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
    const works = this.workBindings();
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
    const checks = this.allIn(repo, "SELECT c.task_id, c.result FROM check_runs c JOIN tasks t ON t.id = c.task_id", TASK_IN_REPO, [FIRST_CHECK_RUN, `c.result IN ('${CHECK_PASSED}', '${CHECK_FAILED}')`], "");
    return new Map(checks.map((check) => [String(check.task_id), check.result === CHECK_PASSED]));
  }

  /** Every move of a task back to work, with why; a task newly started to fix something was never at work before, so its start is none. */
  private reworkMoves(repo: string | undefined): Array<{ taskId: string; issueId: string; cause: ReworkCause; at: string }> {
    const cause = "json_extract(e.data, '$.cause')";
    return this.allIn(repo, `SELECT e.record_id AS task_id, t.issue_id, ${cause} AS cause, e.at FROM events e JOIN tasks t ON t.id = e.record_id`, TASK_IN_REPO, ["e.record_kind = 'task'", "e.type <> 'created'", `${cause} IN (${REWORK_CAUSES.map((name) => `'${name}'`).join(", ")})`], "ORDER BY e.id").map((move) => ({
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

    const reviews = this.allIn(repo, `SELECT v.created_at, v.verdict, v.feature_id, ${REVIEW_WORK} AS bound_work ${REVIEW_FROM}`, REVIEW_IN_REPO, WHOLE_BRANCH_REVIEWS, "ORDER BY v.id").filter((review) => window.keeps({ feature: review.feature_id }));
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
    const checks = this.failedChecks(Number.MAX_SAFE_INTEGER, repo);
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
    const checked = this.all("SELECT p.id FROM pull_requests p WHERE p.checks NOT IN ('pending', 'expected') OR EXISTS (SELECT 1 FROM failed_checks c WHERE c.pull_request_id = p.id) OR EXISTS (SELECT 1 FROM failed_check_pull_requests tie WHERE tie.pull_request_id = p.id)");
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
    const pullRequests = new Map(this.all("SELECT p.id, p.url, COALESCE(p.title, p.url) AS name FROM pull_requests p").map((p) => [String(p.id), { url: String(p.url), name: String(p.name) }]));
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
    const tasksHere = new Set(this.allIn(repo, "SELECT t.id, t.issue_id FROM tasks t", TASK_IN_REPO, [], "").filter((task) => window.keeps({ issue: task.issue_id })).map((task) => String(task.id)));
    const reviews = [
      ...this.allIn(repo, "SELECT v.id, v.task_id, v.verdict, v.created_at FROM reviews v JOIN tasks t ON t.id = v.task_id", TASK_IN_REPO, ["v.carried_from IS NULL", `v.verdict IN ('${VERDICT_PASS}', '${VERDICT_FAIL}')`], "").filter((review) => tasksHere.has(String(review.task_id))).map((review) =>
        ofReview(String(review.task_id), true, String(review.id), String(review.verdict), String(review.created_at)),
      ),
      ...tasksOfBranchReviews(this.store)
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
      this.all(`SELECT DISTINCT i.id, l.value AS label FROM issues i, json_each(i.labels) l WHERE i.id IN ${LISTED}`, JSON.stringify([...issuesOf.values()].flatMap((issues) => [...issues]))).filter((row) => labelGroupOf(String(row.label)) === DEFAULT_LABEL_GROUP),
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
    const works = this.workBindings();
    const passedFirst = this.firstCheckPassed(scope.repo);
    const { things } = reviewedThingsOf(this.allIn(scope.repo, `SELECT v.verdict, v.feature_id, v.task_id, ${REVIEW_WORK} AS bound_work, vt.title AS task_title ${REVIEW_FROM}`, REVIEW_IN_REPO, ["v.carried_from IS NULL"], "ORDER BY v.id"), works);
    const begun = new Set<string>();
    const begins = (run: Row, key: string) => {
      const work = JSON.stringify([run.role, key]);
      if (begun.has(work)) return false;
      begun.add(work);
      return true;
    };
    const allRuns = this.allIn(scope.repo, `SELECT r.id, r.role, r.started_at, COALESCE(r.task_id, v.task_id) AS worked_task_id, ${RUN_WORK} AS bound_work${RUN_FROM}`, RUN_IN_REPO, [], "ORDER BY r.started_at, r.id");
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
      const { role, model_id: model } = this.dimensionsOf(run, window.models);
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
    const names = new NamedSessions(this.store);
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

  private milestoneBacklogs(window: InsightWindow, repo: string | undefined, timelines: ReturnType<RecordQueries["issueTimelines"]>): MilestoneBacklog[] {
    const milestones = this.milestones().sort((a, b) => a.id.localeCompare(b.id));
    const shown = new Set(this.milestones(repo).map((m) => m.id));
    const members = Map.groupBy(this.allIn(repo, "SELECT i.id, i.milestone_id FROM issues i", ISSUE_IN_REPO, [], "").filter((issue) => window.keeps({ issue: issue.id })), (issue) => (shown.has(String(issue.milestone_id)) ? String(issue.milestone_id) : null));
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
    const held = this.all("SELECT 1 FROM pragma_table_info('issues') WHERE name = 'status'").length > 0;
    if (held) {
      const order: readonly unknown[] = OPEN_ISSUE_STATUSES;
      const slotOf = (status: unknown) => (order.includes(status) ? order.indexOf(status) : order.length);
      const statuses = Map.groupBy(this.allIn(repo, "SELECT i.id, i.status FROM issues i", ISSUE_IN_REPO, ["i.state = 'open'"], "ORDER BY i.status").filter((issue) => keeps({ issue: issue.id })), (issue) => issue.status as string | null);
      return { held, statuses: [...statuses].map(([status, issues]) => ({ status, slot: slotOf(status), count: issues.length })).sort((a, b) => a.slot - b.slot) };
    }
    const issues = this.allIn(repo, "SELECT i.id, i.state FROM issues i", ISSUE_IN_REPO, [], "").filter((issue) => keeps({ issue: issue.id }));
    const open = issues.filter((issue) => issue.state === "open").length;
    return { held, open, closed: issues.length - open };
  }

  /**
   * The burn-up of the milestone `chosen` names, else of the open one with the most open issues,
   * over the issues it holds today: the record keeps no history of a milestone's issues. An issue
   * recorded as closed already has no closing time, so it is not measured.
   */
  private burnUp(window: InsightWindow, repo: string | undefined, timelines: ReturnType<RecordQueries["issueTimelines"]>, chosen: string | undefined): BurnUp {
    const milestones = this.milestones(repo)
      .map((m): MilestoneChoice => ({ id: m.id, title: m.title, repo: m.repo, state: m.state, open: m.open_issues, closed: m.closed_issues }))
      .sort((a, b) => Number(b.state === "open") - Number(a.state === "open") || b.open - a.open || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    const milestone = milestones.find((m) => m.id === chosen) ?? milestones[0];
    if (milestone === undefined) return { milestones, chosen: null, buckets: [], notMeasured: 0 };
    const members = this.all("SELECT id FROM issues WHERE milestone_id = ?", milestone.id).filter((issue) => window.keeps({ issue: issue.id })).map((issue) => timelines.byIssue.get(String(issue.id)));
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
    const started = this.allIn(
      repo,
      "SELECT t.id, t.issue_id, t.state, min(e.at) AS at FROM events e JOIN tasks t ON t.id = e.record_id",
      TASK_IN_REPO,
      [`json_extract(e.data, '$.state') IN (${STARTED_NAMES.map((name) => `'${name}'`).join(", ")})`],
      "GROUP BY t.id",
    );
    const startOf = new Map(started.map((task) => [String(task.id), String(task.at)]));
    const merges = Map.groupBy(
      this.allIn(
        repo,
        "SELECT e.record_id AS feature_id, e.at, json_extract(e.data, '$.merged_with') IS NOT NULL AS made_by_tmb FROM events e JOIN features f ON f.id = e.record_id",
        FEATURE_IN_REPO,
        ["(json_extract(e.data, '$.state') = 'merged' OR json_extract(e.data, '$.merged_with') IS NOT NULL)"],
        "ORDER BY e.id",
      ),
      (merge) => merge.feature_id,
    );
    const pullRequests = this.allIn(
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
    const { leads, notInPullRequest } = this.pullRequestLeads(window, repo, this.workBindings());
    const pullRequests = leads.map(({ day: _, ...lead }) => lead);
    const medianOf = (stretch: "leadMs" | "mergeMs"): Median => {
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
    for (const review of this.all("SELECT verdict, created_at FROM reviews WHERE commit_sha = ? AND verdict <> ? ORDER BY id", commit, PANEL_REPORT)) {
      since = review.verdict === VERDICT_PASS ? (since ?? String(review.created_at)) : null;
    }
    return since;
  }

  /**
   * What waits on the user now, whatever the period and the filters but the intent: every open pull request, tasks
   * in review, work whose branch tip passed review while a task of it is in no pull request, and open issues marked for triage.
   * A branch still at the commit it was cut from holds no work to wait on.
   */
  /** Each repo's triage marks, by its list in force; `status/triage` alone while the settings cannot be read. */
  private triageMarksReader(): (repoId: string) => ReadonlySet<string> {
    const settings = this.readableSettings();
    const read = new Map<string, ReadonlySet<string>>();
    return (repoId) => {
      let marks = read.get(repoId);
      if (marks === undefined) read.set(repoId, (marks = new Set(settings === null ? [TRIAGE_LABEL] : triageMarks(labelsInForce(this.store, settings, this.store.repoNameById(repoId)).list))));
      return marks;
    };
  }

  private waitingOnHuman(projectDir: string, repo: string | undefined, keeps: InsightWindow["keeps"]): WaitingOnHuman {
    let notMeasured = 0;
    const now = this.now();
    const item = (kind: WaitingItem["kind"], id: string, name: string, since: string, atLeast = false): WaitingItem => ({ kind, id, name, since, waitedMs: Math.max(0, now - Date.parse(since)), atLeast });
    const group = <T extends WaitingItem>(items: T[], limit?: number): WaitingGroup<T> => ({ ...listed(items.sort((a, b) => b.waitedMs - a.waitedMs || a.id.localeCompare(b.id)), limit), count: items.length });

    const pullRequests = this.allIn(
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

    const tasks = this.allIn(
      repo,
      `SELECT t.id, t.title, t.issue_id, COALESCE((SELECT e.at FROM events e WHERE e.record_id = t.id AND json_extract(e.data, '$.state') = '${IN_REVIEW}' ORDER BY e.id DESC LIMIT 1), t.updated_at) AS since FROM tasks t`,
      TASK_IN_REPO,
      [`t.state = '${IN_REVIEW}'`],
      "",
    ).filter((task) => keeps({ issue: task.issue_id })).map((task) => item("task", String(task.id), String(task.title), String(task.since)));

    const tipOf = this.cachedTipOf(projectDir);
    const states = FEATURE_BEFORE_PULL_REQUEST.map((state) => `'${state}'`).join(", ");
    const passed = this.allIn(repo, "SELECT f.id FROM features f", FEATURE_IN_REPO, [`f.state IN (${states})`], "").filter(({ id }) => keeps({ feature: id })).flatMap(({ id }) => {
      const feature = this.store.getFeature(String(id))!;
      const tip = tipOf(feature);
      if (tip === null) {
        notMeasured += 1;
        return [];
      }
      const since = tip === feature.baseCommit ? null : this.passedSince(tip);
      return since === null ? [] : [{ id: feature.id, since }];
    });
    const deliveries = this.deliveriesOf(passed.map(({ id }) => ({ id, feature: id, covers: (task) => task.state !== ABANDONED })));
    const work = passed.flatMap(({ id, since }): WaitingWork[] => {
      const { pull_request, issues } = deliveries.get(id)!;
      return pull_request === null ? [{ ...item("work", id, issues[0]?.title ?? "", since), issues }] : [];
    });

    const marks = this.triageMarksReader();
    const open = this.allIn(repo, "SELECT i.id, i.title, i.repo_id, i.labels FROM issues i", ISSUE_IN_REPO, ["i.state = 'open'"], "").filter((issue) => keeps({ issue: issue.id }));
    const marked = open.filter((issue) => (parseJson(issue.labels, []) as string[]).some((label) => marks(String(issue.repo_id)).has(label)));
    const issues = marked.flatMap((issue) => {
      let since: { at: string; atLeast: boolean } | null = null;
      for (const event of this.all("SELECT at, actor_kind, json_extract(data, '$.labels') AS labels FROM events WHERE record_id = ? AND json_extract(data, '$.labels') IS NOT NULL ORDER BY id", String(issue.id))) {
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
    const rows = this.allIn(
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
    for (const run of this.all(`SELECT t.issue_id, r.cost, r.usage_source, r.amount, r.billing, ${dimensionColumns("r")} FROM runs r JOIN tasks t ON t.id = r.task_id`)) {
      const held = closed.get(String(run.issue_id));
      if (held === undefined || !passesFilters(this.dimensionsOf(run, window.models), window.filters)) continue;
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
    const models = this.modelList();
    const windows = (compared === undefined ? [scope.period] : [compared.baseline, scope.period, ...compared.later]).map((period) => this.insightWindow({ ...scope, period, granularity: "day" }, models));
    const closed = this.closings(scope.repo).filter((task) => windows[0]!.keeps({ issue: task.issue_id }));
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
    const runs = this.all(`SELECT r.task_id, r.cost, r.usage_source, r.tool_calls, ${dimensionColumns("r")} FROM runs r WHERE r.task_id IN ${LISTED}`, JSON.stringify(taskIds)).filter((run) => passesFilters(this.dimensionsOf(run, models), filters));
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

  /** The done tasks, each with when it was last marked done, null when no event tells. */
  private closings(repo: string | undefined): Row[] {
    const read = narrowed(repo, `SELECT t.id, t.issue_id, t.title, ${CLOSED_AT_SQL} AS at FROM tasks t`, TASK_IN_REPO, ["t.state = ?"], "");
    return this.all(read.sql, ...(repo === undefined ? [JSON.stringify(DONE_NAMES), DONE] : [repo, JSON.stringify(DONE_NAMES), DONE]));
  }

  /** The done ones of the tasks given, as closings reads them. */
  private closingsOf(tasks: Row[]): Row[] {
    return this.all(`SELECT t.id, t.issue_id, t.title, ${CLOSED_AT_SQL} AS at FROM tasks t WHERE t.state = ? AND t.id IN (SELECT value FROM json_each(?))`, JSON.stringify(DONE_NAMES), DONE, JSON.stringify(tasks.map((task) => task.id)));
  }

  private closedTasks(window: InsightWindow, repo: string | undefined): { tasks: Array<{ day: string; issueKey: string }>; notMeasured: number } {
    const closed = this.closings(repo).filter((task) => window.keeps({ issue: task.issue_id })).map((task) => ({ at: task.at as string | null, issueKey: String(task.issue_id) }));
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
    const works = this.workBindings();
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

  private workIssues(repo: string | undefined): WorkIssue[] {
    return this.allIn(repo, "SELECT i.id, i.title, i.type, i.labels FROM issues i", ISSUE_OR_ITS_TASK_IN_REPO, [], "ORDER BY i.id").map((issue) => {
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
    const workedTasks = this.allIn(scope.repo, "SELECT t.id, t.title, t.issue_id, t.state FROM tasks t", TASK_IN_REPO, [], "ORDER BY t.id").filter((task) => worked.has(String(task.id)));
    const tasks = workedTasks.map((task): CostTask => ({ id: String(task.id), title: String(task.title), issueId: String(task.issue_id) }));
    const issues = new Map(this.workIssues(scope.repo).map((issue) => [issue.id, issue]));
    const turns = this.taskTurns(scope.repo);
    const works = this.workBindings();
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
    return this.allIn(repo, `SELECT r.started_at, r.cost, r.usage_source, r.amount, r.billing, COALESCE(r.task_id, vt.id) AS own_task_id, ${INTENT_ISSUE}, ${dimensionColumns("r")}${RUN_FROM}`, RUN_IN_REPO, [], "ORDER BY r.id")
      .filter((run) => passesFilters(this.dimensionsOf(run, models), filters) && keeps({ issue: run.intent_issue_id }))
      .map((run) => {
        const { role, model_id: model } = this.dimensionsOf(run, models);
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
    for (const move of this.allIn(repo, "SELECT e.record_id AS id, e.at, json_extract(e.data, '$.state') AS state FROM events e JOIN tasks t ON t.id = e.record_id", TASK_IN_REPO, ["e.record_kind = 'task'", "json_extract(e.data, '$.state') IS NOT NULL"], "ORDER BY e.id")) {
      const held = turnsOf(String(move.id));
      const state = String(move.state);
      if (CLOSED_NAMES.includes(state)) held.closed = true;
      if (DONE_NAMES.includes(state)) held.doneAt ??= String(move.at);
      if (held.closed && STARTED_NAMES.includes(state)) held.reopenedAt ??= String(move.at);
    }
    for (const review of this.allIn(repo, "SELECT t.id, v.created_at FROM reviews v JOIN tasks t ON t.id = v.task_id", TASK_IN_REPO, [`v.verdict = '${VERDICT_FAIL}'`], "ORDER BY v.id")) turnsOf(String(review.id)).failedAt ??= String(review.created_at);
    return turns;
  }

  /**
   * The pull requests of recorded work merged in the period, each with the tasks that belong to it, by
   * the remote's merge time, else when the record learned of the merge. With sync off, a merge written
   * on the feature branch alone counts for its newest pull request.
   */
  private mergedPullRequests(window: InsightWindow, repo: string | undefined, works: WorkBindings): MergedPullRequest[] {
    return this.allIn(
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
    const recordedRuns = this.runsInWindow(always, scope.repo, "r.id").map((run) => this.dimensionsOf(run, window.models));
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
    const models = this.modelList();
    const windows = (compared === undefined ? [scope.period] : [compared.baseline, scope.period, ...compared.later]).map((period) => this.insightWindow({ ...scope, period, granularity: "day" }, models));
    const issues = this.issuesById();
    const intents = workIntents(this.db);
    const works = this.workBindings();
    const runs = windows.map((window) => this.exploredRuns(window, scope.repo, issues, intents, works));
    return { periods: windows.map(({ buckets }) => ({ from: buckets[0]!.from, to: buckets.at(-1)!.to })), ...pivotOf(this.db, runs, pivot) };
  }

  /** How the median of `measure` over the runs the filters keep moved at each tmb version's first run in the period. */
  insightChangeImpact(scope: InsightScope, measure: PivotMeasure): ChangeImpact {
    const window = this.insightWindow({ ...scope, filters: NO_FILTERS, granularity: "day" });
    return changeImpactOf(this.db, this.exploredRuns(window, scope.repo, this.issuesById(), workIntents(this.db), this.workBindings()), measure, (run) => passesFilters(run.dimensions, scope.filters) && keepsIntents(run.intent === null ? [] : [run.intent], scope.filters.intent));
  }

  /** Every issue, whichever repo it is in, as a run may be for an issue of another repo. */
  private issuesById(): ReadonlyMap<string, WorkIssue> {
    return new Map(this.workIssues(undefined).map((issue) => [issue.id, issue]));
  }

  private exploredRuns(window: InsightWindow, repo: string | undefined, issues: ReadonlyMap<string, WorkIssue>, intents: WorkIntents, works: WorkBindings): ExploredRun[] {
    const columns = `r.task_id, r.host, r.tmb_version, r.started_at, r.ended_at, r.tool_calls, r.cost, r.usage_source, r.amount, r.billing, ${RUN_WORK} AS bound_work, vt.id AS reviewed_task_id,
      (SELECT path FROM repos WHERE id = COALESCE(t.repo_id, vt.repo_id, f.repo_id)) AS repo_path`;
    return this.runsInWindow(window, repo, columns).map((run): ExploredRun => {
      const tokens = tokensOf(measuredCost(run));
      const dimensions = this.dimensionsOf(run, window.models);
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
    const recorded = this.allIn(scope.repo, `SELECT DISTINCT r.host AS host${RUN_FROM}`, RUN_IN_REPO, [], "").flatMap((row) => (row.host as string | null) || []);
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
    const kept = checks.filter((check) => check.run_id !== null && passesFilters(this.dimensionsOf(check, window.models), window.filters, "role"));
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
      const { role, vendor, family, model, model_id } = this.dimensionsOf(run, window.models);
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
    const works = this.workBindings();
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
        const changeTo = (after: ComparedFigure): MeasureChange => (held ? figureChange(measure, before, after) : { kind: "no_baseline" });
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
    const works = this.workBindings();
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
  private comparedPeriod(scope: InsightScope, works: WorkBindings): { granularity: Granularity; period: ComparedPeriod; values: Record<CompareMeasureKey, ComparedFigure> } {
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
    const values: Record<CompareMeasureKey, ComparedFigure> = {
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

  checkRuns(limit: number, repo?: string): Row[] {
    return this.allIn(repo, CHECK_RUN_SQL, TASK_IN_REPO, [], "ORDER BY c.id DESC LIMIT ?", limit).map(checkRow(new NamedSessions(this.store)));
  }

  /** The failed remote checks, newest failure first; narrowed to a repo, those of its pull requests, base branches and merge queues. */
  failedChecks(limit: number, repo?: string): FailedRemoteCheck[] {
    return failedRemoteChecks(this.store, { repoId: this.repoIdOf(repo), limit });
  }

  /** The id of the repo at `repo`, empty for one the record does not hold, so a read of it finds nothing. */
  private repoIdOf(repo?: string): string | undefined {
    return repo === undefined ? undefined : ((this.db.query("SELECT id FROM repos WHERE path = ?").get(repo) as { id: string } | null)?.id ?? "");
  }

  /** The page of the gate's decisions from row `offset` on, searched and sorted over the whole record before it is cut; narrowed to a repo, those made in one of its runs. */
  gateDecisions({ search, sort, desc, offset }: GateDecisionsAsk, repo?: string): GateDecisionPage {
    const names = new NamedSessions(this.store);
    const found = search === "" ? { conditions: [], params: [] } : { conditions: [`instr(lower(${GATE_SEARCHED}), lower(?)) > 0`], params: [search] };
    const [counted] = this.allIn(repo, "SELECT count(*) AS matching FROM gate_decisions g", GATE_IN_REPO, found.conditions, "", ...found.params) as [{ matching: number }];
    const order = Object.hasOwn(GATE_SORTS, sort) ? `${GATE_SORTS[sort as keyof typeof GATE_SORTS]} COLLATE NOCASE ${desc ? "DESC" : "ASC"}, g.id DESC` : "g.id DESC";
    const rows = this.allIn(repo, `SELECT g.*, ${GATE_ACTOR_RUN} AS own_run_id FROM gate_decisions g`, GATE_IN_REPO, found.conditions, `ORDER BY ${order} LIMIT ? OFFSET ?`, ...found.params, GATE_PAGE_SIZE, offset);
    return { rows: rows.map((row) => shape(names, row)), matching: counted.matching };
  }

  /** The Overview's Needs attention: the engine's exceptions, then the open issues whose decision waits for the user. */
  needsAttention(projectDir: string, repo?: string): AttentionEntry[] {
    return [...this.pendingExceptions(projectDir, repo), ...this.waitingDecisions(repo)];
  }

  /** The open issues labelled NEEDS_HUMAN_LABEL, newest first, whichever account is selected. */
  private waitingDecisions(repo?: string): AttentionEntry[] {
    const labelled = "i.state = 'open' AND EXISTS (SELECT 1 FROM json_each(i.labels) l WHERE l.value = ?)";
    const rows = this.allIn(
      repo,
      "SELECT i.id, i.title, i.updated_at FROM issues i",
      ISSUE_IN_REPO,
      [labelled],
      "ORDER BY COALESCE(i.remote_created_at, i.created_at) DESC, i.id DESC",
      NEEDS_HUMAN_LABEL,
    );
    return rows.map((issue) => ({
      work_id: String(issue.id),
      work_name: String(issue.title),
      work_kind: "issue",
      delivery: null,
      cause: DECISION_WAITS,
      revision: NEEDS_HUMAN_LABEL,
      resolved_by: "the user's decision",
      at: (issue.updated_at as string | null) ?? null,
    }));
  }

  /**
   * The exceptions the planner must see, exactly as the engine's needs-attention derivation returns
   * them, in its order; each feature branch's tip read from git in the project at `projectDir`.
   * Narrowed to a repo, those whose work is in it.
   */
  private pendingExceptions(projectDir: string, repo?: string): AttentionEntry[] {
    const tips = memoisedTipOf(this.store, this.cachedTipOf(projectDir));
    const inRepo = (kind: AttentionWorkKind, id: string) => repo === undefined || this.db.query(WORK_IN_REPO[kind]).get(repo, id) !== null;
    const entries = pendingExceptions(this.store, tips).filter((entry) => inRepo(WORK_OF_CAUSE[entry.cause], entry.workId));
    const onBranch = entries.filter((entry) => WORK_OF_CAUSE[entry.cause] === "feature");
    const deliveries = this.deliveriesOf(onBranch.map(({ workId }) => ({ id: workId, feature: workId, covers: (task) => task.state !== ABANDONED })));
    return entries.map((entry) => {
      const work_kind = WORK_OF_CAUSE[entry.cause];
      return {
        work_id: entry.workId,
        work_name: entry.workName,
        work_kind,
        delivery: deliveries.get(entry.workId) ?? null,
        cause: entry.cause,
        revision: entry.revision,
        resolved_by: entry.resolvedBy,
        at: this.eventTime(entry.revision) ?? this.updatedAt(work_kind, entry.workId),
      } satisfies AttentionEntry;
    });
  }

  private cachedTipOf(projectDir: string): FeatureTipOf {
    const read = this.tipReader(this.store, projectDir);
    return (feature) => {
      const key = JSON.stringify([projectDir, feature.repo, feature.name]);
      const at = this.now();
      let kept = this.tips.get(key);
      if (kept === undefined || at - kept.at >= TIP_CACHE_MS) {
        kept = { at, commit: read(feature) };
        this.tips.set(key, kept);
      }
      return kept.commit;
    };
  }

  private eventTime(id: string): string | null {
    return (this.db.query("SELECT at FROM events WHERE id = ?").get(id) as { at: string } | null)?.at ?? null;
  }

  private updatedAt(kind: AttentionWorkKind, id: string): string | null {
    return (this.db.query(`SELECT updated_at FROM ${WORK_TABLES[kind]} WHERE id = ?`).get(id) as { updated_at: string | null } | null)?.updated_at ?? null;
  }

  /**
   * The Overview's Live activity: every run still running (no end in the record), newest start first,
   * then the runs that ended most recently, `limit` rows in all; each marked `running`.
   */
  liveActivity(repo?: string, limit: number = LIVE_ACTIVITY_ROWS): Row[] {
    const running = this.allIn(repo, RUN_SQL, RUN_IN_REPO, ["r.ended_at IS NULL"], "ORDER BY r.started_at DESC, r.id DESC LIMIT ?", limit);
    const ended = running.length < limit ? this.allIn(repo, RUN_SQL, RUN_IN_REPO, ["r.ended_at IS NOT NULL"], "ORDER BY r.ended_at DESC, r.id DESC LIMIT ?", limit - running.length) : [];
    const shaped = runRow(new NamedSessions(this.store));
    return this.withDeliveries(this.withAmounts([...running.map((r) => ({ ...shaped(r), running: true })), ...ended.map((r) => ({ ...shaped(r), running: false }))]));
  }

  /**
   * The Live page: every open session, each judged live or without a recent event, every run with no end judged by the engine's
   * stale rule, and the tasks in progress or in review. Narrowed to a repo, a session is kept for the work it did there.
   */
  liveWork(project: string, repo?: string, source?: ActivitySource, connections?: Connections | null): LiveWorkRead {
    const now = new Date(this.now());
    const signsOf = runSigns(this.store, now, source);
    const names = new NamedSessions(this.store);
    const runs = this.withDeliveries(this.allIn(repo, LIVE_RUN_SQL, RUN_IN_REPO, ["r.ended_at IS NULL"], "ORDER BY r.started_at DESC, r.id DESC")).map(
      ({ feature_id, billing, provider, ...r }) => ({ ...r, ...runRanOn({ ...r, billing, provider } as RanOnRow), author_session: plannerSessionOfRun(names, r.role, r.session_id), ...signsOf(String(r.id), String(r.last_event_at)) }) as LiveWorkRead["runs"][number],
    );
    const freeze = this.store.activeFreeze();
    return {
      project,
      frozen: freeze && { reason: freeze.reason, at: freeze.createdAt },
      tasks_in_no_pull_request: this.tasksInNoPullRequest(repo),
      sessions: this.liveSessions(new Set(runs.flatMap((run) => run.session_id ?? [])), sessionLiveness(this.store, runs, now, source, connections), names, repo),
      runs,
      tasks: this.liveTasks(names, repo),
      last_run_at: (this.allIn(repo, `SELECT max(COALESCE(r.ended_at, r.started_at)) AS at${RUN_FROM}`, RUN_IN_REPO, [], "")[0]?.at ?? null) as string | null,
    };
  }

  /** The Messages page's threads, from row `offset` on. */
  messageThreads(signs: SessionSigns, filters: MessageFilters, offset: number): MessageThreads {
    return messageThreads(this.db, this.store, signs, filters, offset);
  }

  messageThread(signs: SessionSigns, hearing: HearingReader, id: string): MessageThreadDetail | null {
    return messageThread(this.db, this.store, signs, hearing, id);
  }

  /** The tasks in progress or in review, last changed first. */
  private liveTasks(names: NamedSessions, repo?: string): LiveTask[] {
    const open = this.allIn(repo, LIVE_TASK_SQL, TASK_IN_REPO, [`t.state IN ('${IN_PROGRESS}', '${IN_REVIEW}')`], "ORDER BY t.updated_at DESC, t.id DESC");
    return withPullRequests(open, this.bindings(open, [])).map(({ feature_id, commit_sha, run_session_id, model, requested_model, billing, provider, ...task }) => ({ ...task, run_session: plannerSessionOfRun(names, task.run_role, run_session_id), run_ran_on: task.run_id === null ? null : ranOn({ model, requested_model, billing, provider } as RanOnRow) }) as LiveTask);
  }

  /** The open sessions and those `named` by a run without an end, newest activity first. */
  private liveSessions(named: ReadonlySet<string>, liveBy: ReturnType<typeof sessionLiveness>, names: NamedSessions, repo?: string): LiveSession[] {
    const rows = this.all("SELECT id, host, role, launch_folder, started_at, ended_at FROM sessions WHERE ended_at IS NULL OR id IN (SELECT value FROM json_each(?))", JSON.stringify([...named]));
    const ids = JSON.stringify(rows.map((s) => s.id));
    const lastEvents = this.store.sessions.lastEventsAt(rows.map((s) => String(s.id)));
    const repos = Map.groupBy(this.all(SESSION_REPOS_SQL, ids), (r) => r.session_id);
    return rows
      .map((s) => {
        const worked = (repos.get(s.id) ?? []).map((r) => String(r.path)).filter((path) => path !== PROJECT_FOLDER);
        const last_event_at = lastEvents.get(String(s.id)) ?? String(s.started_at);
        const live_by = liveBy({ id: String(s.id), host: String(s.host), last_event_at });
        return { ...names.now(String(s.id)), ...s, ran_on: s.role === PLANNER_ROLE ? null : names.ranOnOfClaimed(String(s.id)), repos: worked, last_event_at, live: live_by !== null, live_by } as LiveSession;
      })
      .filter((s) => repo === undefined || named.has(s.id) || s.repos.includes(repo))
      .sort((a, b) => b.last_event_at.localeCompare(a.last_event_at));
  }

  summary(repo?: string): Row {
    return {
      issues: {
        open: this.countIn(repo, "FROM issues i", ISSUE_IN_REPO, ["i.state = 'open'"]),
        closed: this.countIn(repo, "FROM issues i", ISSUE_IN_REPO, ["i.state = 'closed'"]),
      },
      tasks_by_state: this.allIn(repo, "SELECT t.state, count(*) AS count FROM tasks t", TASK_IN_REPO, [], "GROUP BY t.state ORDER BY t.state"),
      tasks_in_no_pull_request: this.tasksInNoPullRequest(repo),
      open_runs: this.countIn(repo, RUN_FROM, RUN_IN_REPO, ["r.ended_at IS NULL"]),
      recent_runs: this.withDeliveries(this.runs(RECENT_RUNS, repo)),
    };
  }

  /** The repo a row belongs to as tools name it, null for none or the project folder; undefined when the record holds no such row. */
  pinRepo(kind: PinKind, id: string): string | null | undefined {
    if (!isPagePinKind(kind)) return undefined;
    const found = this.db.query(PIN_REPO_SQL[kind]).get(id) as { repo_id: string | null } | null;
    if (found === null) return undefined;
    if (found.repo_id === null) return null;
    const repo = this.db.query("SELECT nullif(path, ?) AS path FROM repos WHERE id = ?").get(PROJECT_FOLDER, found.repo_id) as { path: string | null } | null;
    return repo?.path ?? null;
  }

  /** A list's pinned rows, newest pin first: `repo`'s, or every repo's when it names none; a pin whose row is gone is left out. */
  pins(list: PagePinList, repo?: string): ListPins {
    const held = repo === undefined ? pinsByRepo(this.store, list) : [{ repo, pins: pinsIn(this.store, list, repo) }];
    const pins = held.flatMap((entry) => entry.pins.map((pin) => ({ ...pin, repo: entry.repo }))).sort((a, b) => b.at.localeCompare(a.at));
    const rowsOf = new Map(
      [...Map.groupBy(pins, (pin) => pin.kind)].flatMap(([kind, held]) => (isPagePinKind(kind) ? [[kind, this.pinnedRows(kind, held.map((pin) => pin.id))] as const] : [])),
    );
    return {
      cap: PINS_PER_LIST,
      pins: pins.flatMap(({ kind, ...pin }) => {
        if (!isPagePinKind(kind)) return [];
        const row = rowsOf.get(kind)?.get(pin.id);
        return row === undefined ? [] : [{ kind, ...pin, row }];
      }),
    };
  }

  /** The pinned rows of one kind as their list shows them, by id, in as many reads for many as for one. */
  private pinnedRows(kind: PagePinKind, ids: string[]): Map<string, Row> {
    const { sql, row } = PINNED_ROW[kind];
    const names = new NamedSessions(this.store);
    const found = this.all(sql, JSON.stringify(ids)).map(row(names));
    const completed: Record<PagePinKind, () => Row[]> = {
      task: () => this.listedTasks(found, failedRemoteChecks(this.store), this.closingsOf(found)).map(this.withIntents((task) => ({ issue: task.issue_id }))).map(this.withBillings("task")),
      issue: () => this.withPlanners(found, names).map(this.withPendingChange()).map(this.withIntents((issue) => ({ issue: issue.id }))).map(this.withBillings("issue")),
      run: () => this.withDeliveries(this.withAmounts(found)),
      check: () => found,
    };
    return new Map(completed[kind]().map((complete) => [String(complete.id), complete]));
  }
}

// The dashboard's reads: plain SELECTs over the record's projections, on a read-only
// connection. Each returns rows in the shape the web pages show, snake_case as stored, with
// `created_by` parsed back into its actor and an `author` name for display.
import type { Database } from "bun:sqlite";
import {
  type Actor,
  DONE,
  type ExceptionCause,
  type FeatureTipOf,
  featureTipReader,
  FINISHED,
  memoisedTipOf,
  type ModelUsage,
  pendingExceptions,
  type PinKind,
  type PinList,
  pinsByRepo,
  pinsIn,
  PINS_PER_LIST,
  RENAMED_STATES,
  runCostOf,
  STOP_CAUSES,
  type StopCause,
  STOPPED,
  Store,
  type ToolUse,
} from "../../engine/index.ts";
import {
  addDays,
  CHANGE_THRESHOLDS,
  COMPARE_MEASURES,
  type CompareMeasure,
  type CompareMeasureKey,
  daysBetween,
  type DimensionValues,
  INSIGHT_DIMENSIONS,
  type InsightDimension,
  type InsightFilters,
  type InsightScope,
  type MeasureChange,
  measureChange,
  NO_FILTERS,
  passesFilters,
  percentile,
  periodOverlap,
  type Spread,
  spreadOf,
  TOP_TOOLS,
  topWithOther,
} from "./insights.ts";

export type Row = Record<string, unknown>;

const RECENT_RUNS = 10;
/** How long a feature branch's tip, as read from git, serves every Needs attention read, so the Overview tabs that poll share one run of git per branch. */
export const TIP_CACHE_MS = 1500;
/** The most runs the Overview's Live activity card lists: the running ones first, then the newest ended. */
export const LIVE_ACTIVITY_ROWS = 8;
export const LIST_LIMIT_MAX = 1000;
const LIST_LIMIT_DEFAULT = 300;

/**
 * The Human, the agent's role, or tmb; the host and source stay in `created_by`. A row the syncer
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

/** Parses `created_by` and any JSON columns named, and adds `author`. */
function shape(row: Row, jsonColumns: Record<string, unknown> = {}): Row {
  const out: Row = { ...row };
  if (typeof row.created_by === "string") {
    const actor = parseJson(row.created_by, null) as Actor | null;
    out.created_by = actor;
    out.author = actor ? authorOf(actor) : null;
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
const FEATURE_IN_REPO = `f.repo_id = ${CHOSEN_ID}`;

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

const ISSUE_LIST_SQL = `
SELECT i.id, i.title, i.state, i.status, m.title AS milestone, i.type, i.priority, i.labels, i.assignees, i.created_by, i.created_at, i.updated_at, r.url AS remote, i.remote_url, i.remote_created_at,
  COALESCE(i.remote_created_at, i.created_at) AS opened_at,
  (SELECT count(*) FROM tasks t WHERE t.issue_id = i.id) AS task_count,
  (SELECT count(*) FROM tasks t WHERE t.issue_id = i.id AND t.state = 'done') AS tasks_done,
  (SELECT count(*) FROM comments d WHERE d.issue_id = i.id) AS comment_count
FROM issues i LEFT JOIN remotes r ON r.id = i.remote LEFT JOIN milestones m ON m.id = i.milestone_id`;

// A mirrored row's `remote` holds its remotes id (trustmybot/tmb#467); readers show the remote's
// host/owner/name instead. The joined `remote` comes after `*`, so it replaces the stored id.
const ISSUE_SQL = "SELECT i.*, r.url AS remote, m.title AS milestone FROM issues i LEFT JOIN remotes r ON r.id = i.remote LEFT JOIN milestones m ON m.id = i.milestone_id";
const COMMENT_SQL = "SELECT d.*, r.url AS remote FROM comments d LEFT JOIN remotes r ON r.id = d.remote";

const TASK_SQL = `
SELECT t.id, t.issue_id, i.title AS issue_title, t.title, t.spec, t.state, t.kind, t.branch, t.worktree,
  t.base_commit, t.commit_sha, t.feature_id, f.name AS feature_name, f.state AS feature_state, (SELECT p.url FROM pull_requests p WHERE p.feature_id = f.id ORDER BY p.id DESC LIMIT 1) AS feature_pr_url, t.review_mode, t.push_result,
  t.push_detail, t.created_by, t.created_at, t.updated_at,
  (SELECT c.result FROM check_runs c WHERE c.task_id = t.id ORDER BY c.id DESC LIMIT 1) AS last_check
FROM tasks t
JOIN issues i ON i.id = t.issue_id
LEFT JOIN features f ON f.id = t.feature_id`;

// A run's feature branch: its own, else its task's, else, for a reviewer run that names neither, the
// branch its first review judged, or that review's task's branch.
const RUN_FROM = `
FROM runs r LEFT JOIN tasks t ON t.id = r.task_id
LEFT JOIN reviews v ON v.id = (SELECT id FROM reviews WHERE run_id = r.id ORDER BY id LIMIT 1)
LEFT JOIN tasks vt ON vt.id = v.task_id
LEFT JOIN features f ON f.id = COALESCE(r.feature_id, t.feature_id, v.feature_id, vt.feature_id)`;
const RUN_SQL = `
SELECT r.id, r.task_id, t.title AS task_title, COALESCE(r.feature_id, t.feature_id, v.feature_id, vt.feature_id) AS feature_id, f.name AS feature_name,
  r.role, r.started_at, r.ended_at, r.outcome, r.cost, r.host, r.model, r.requested_model, r.runner, r.stop_cause, r.usage_source, r.tool_calls,
  r.created_by, r.created_at${RUN_FROM}`;
/** A run is in its task's repo, else in the repo of the task its review judged, else in its feature branch's. */
const RUN_IN_REPO = `COALESCE(t.repo_id, vt.repo_id, f.repo_id) = ${CHOSEN_ID}`;
/** The runs of the chosen repo, for a row that names its run. */
const RUNS_IN_REPO = `(SELECT r.id${RUN_FROM} WHERE ${RUN_IN_REPO})`;

const CHECK_RUN_SQL = `
SELECT c.id, c.task_id, t.title AS task_title, c.commit_sha, c.started_at, c.ended_at, c.result, c.commands, c.created_by, c.created_at
FROM check_runs c JOIN tasks t ON t.id = c.task_id`;

/** A run's or a day's token counts, summed over its models; never money (trustmybot/tmb#133). */
type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number };
/** One model's tokens in a session or a day. */
type ModelTokens = Tokens & { model: string };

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

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** The furthest a time zone sits from UTC, in minutes: UTC+14:00. */
export const TZ_OFFSET_MAX = 14 * 60;

/** The calendar day a UTC instant falls on at `tzOffset` minutes east of UTC, as YYYY-MM-DD. */
function dayAt(instant: string, tzOffset: number): string | null {
  const ms = Date.parse(instant);
  return Number.isNaN(ms) ? null : new Date(ms + tzOffset * MINUTE_MS).toISOString().slice(0, 10);
}

function durationMs(startedAt: unknown, endedAt: unknown): number | null {
  if (typeof startedAt !== "string" || typeof endedAt !== "string") return null;
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  return Number.isNaN(ms) ? null : ms;
}

function runRow(r: Row): Row {
  const out = shape(r);
  const cost = runCostOf(r.cost);
  out.cost = cost;
  out.tokens = tokensOf(cost);
  return out;
}
const checkRow = (r: Row) => shape(r, { commands: [] });

/** A task as every read answers it: its spec through `specOf`. */
function taskRow(r: Row): Row {
  const out = shape(r);
  if ("spec" in out) out.spec = specOf(out.spec);
  return out;
}

/** GET /api/insights/tokens: each day of the period, oldest first, with its tokens per model. */
export type InsightTokens = { days: Array<{ day: string; models: ModelTokens[]; mainModels: Array<ModelTokens & { role: string }> }>; notMeasured: number; mainNotMeasured: number; mainMeasured: number; sessionsInScope: boolean };
/** One role's runs in the period, each measure's spread over the runs that have it. */
export type RoleSpreads = { role: string; runs: number; durationMs: Spread; toolCalls: Spread; outputTokens: Spread; cacheHitShare: Spread };
/** GET /api/insights/time: per role, by name; notMeasured counts the runs that lack any of the four measures. */
export type InsightTime = { roles: RoleSpreads[]; notMeasured: number };
/** A feature branch or task the period's reviews judged: reviews until its first pass, all of them when none passed. */
export type ReviewedThing = { kind: "feature" | "task"; id: string; name: string; attempts: number; passed: boolean };
/** GET /api/insights/quality. A rate is null when nothing was there to rate. */
export type InsightQuality = {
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
/** GET /api/insights/throughput: tasks closed on each day of the period, oldest first. */
export type InsightThroughput = { days: Array<{ day: string; closed: number }>; notMeasured: number };
/** GET /api/insights/tools: the most called tools, then the rest as one row. */
export type InsightTools = { tools: Array<{ tool: string; calls: number }>; other: { tools: number; calls: number }; notMeasured: number };
/** One day's runs by outcome, and the stopped ones by cause. */
export type OutcomeDay = { day: string; finished: number; stopped: number; stopCauses: Record<StopCause, number> };
/**
 * GET /api/insights/outcomes. notMeasured counts the runs with neither outcome (still running, or an
 * older outcome); stopCauseNotMeasured the stopped runs that name no cause.
 */
export type InsightOutcomes = { causes: readonly StopCause[]; days: OutcomeDay[]; notMeasured: number; stopCauseNotMeasured: number };
/** GET /api/insights/checks: per command, slowest p95 first, over its runs with both times. */
export type InsightChecks = { commands: Array<{ command: string; runs: number; p50Ms: number; p95Ms: number }>; notMeasured: number };

/** One period of a comparison: its days, whether any run, review, check run or closed task fell on them, and its tokens on each day, oldest first. */
export type ComparedPeriod = { from: string; to: string; hasData: boolean; tokensPerDay: Array<{ day: string; tokens: number }> };
/** A measure's value in one period, null when nothing was there to measure, and how many rows it rests on. */
export type ComparedValue = { value: number | null; basis: number };
/** One row of GET /api/insights/compare: the measure, its value in each period and its change from Period 1 to Period 2. */
export type ComparedMeasure = CompareMeasure & { period1: ComparedValue; period2: ComparedValue; change: MeasureChange };
/** GET /api/insights/compare: two periods under one repo and one set of filters, measure by measure, and the days they share. */
export type InsightCompare = {
  period1: ComparedPeriod;
  period2: ComparedPeriod;
  overlap: { from: string; to: string } | null;
  thresholds: typeof CHANGE_THRESHOLDS;
  measures: ComparedMeasure[];
};

/** The task states an event sets when it closes a task: done, and the name an older event used for it. */
const DONE_NAMES = [DONE, ...Object.entries(RENAMED_STATES.task).flatMap(([old, now]) => (now === DONE ? [old] : []))];

/**
 * The days of an Insights read, and the instants worth asking SQL for, a day wider on each side so
 * no offset loses a row; the rows are then kept by their local day.
 */
type InsightWindow = { days: string[]; inRange: Set<string>; since: string; until: string; tzOffset: number; filters: InsightFilters };

/** The columns that give a row its run's role, model and effort, from the run aliased `alias`. */
const dimensionColumns = (alias: string) => INSIGHT_DIMENSIONS.map((d) => `${alias}.${d} AS run_${d}`).join(", ");
const dimensionValues = (row: Row): DimensionValues =>
  Object.fromEntries(INSIGHT_DIMENSIONS.map((d) => [d, row[`run_${d}`] === null || row[`run_${d}`] === undefined || row[`run_${d}`] === "" ? null : String(row[`run_${d}`])])) as DimensionValues;

/** One value a filter offers, null for "names none", and how many of the period's runs hold it under the other filters. */
export type FilterOption = { value: string | null; runs: number; mainSession?: boolean };
/** GET /api/insights/filters: per dimension, the values the period's runs hold, most runs first. */
export type InsightFilterOptions = Record<InsightDimension, FilterOption[]>;

/** The share of the prompt read from cache; null when the prompt had no tokens to share. */
function cacheHitShare(tokens: Tokens): number | null {
  const prompt = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  return prompt === 0 ? null : tokens.cacheRead / prompt;
}

const VERDICT_PASS = "pass";
const VERDICT_FAIL = "fail";
const CHECK_PASSED = "passed";

const REVIEW_FROM = "FROM reviews v LEFT JOIN features f ON f.id = v.feature_id LEFT JOIN tasks vt ON vt.id = v.task_id";
const REVIEW_IN_REPO = `COALESCE(vt.repo_id, f.repo_id) = ${CHOSEN_ID}`;

/** What a Needs attention entry is about: the page that work has. */
export type AttentionWorkKind = "task" | "feature" | "issue";

/** One exception the engine's needs-attention derivation holds, as the Overview shows it. */
export type AttentionEntry = {
  work_id: string;
  work_name: string;
  work_kind: AttentionWorkKind;
  cause: ExceptionCause;
  revision: string;
  resolved_by: string;
  /** When its condition arose: the time of the event it rests on, else when its work last changed. */
  at: string | null;
};

const WORK_TABLES: Record<AttentionWorkKind, string> = { task: "tasks", feature: "features", issue: "issues" };

/** The work each cause is on, as the engine derives it: a failed task, a feature branch's review, an issue's outcomes. */
const WORK_OF_CAUSE: Record<ExceptionCause, AttentionWorkKind> = { task_failed: "task", review_failed: "feature", review_stale: "feature", outcomes_unmet: "issue" };

/** Whether a piece of work, by its id, is in the chosen repo. */
const WORK_IN_REPO: Record<AttentionWorkKind, string> = {
  task: `${CHOSEN_REPO}SELECT 1 FROM tasks t WHERE t.id = ? AND ${TASK_IN_REPO}`,
  feature: `${CHOSEN_REPO}SELECT 1 FROM features f WHERE f.id = ? AND ${FEATURE_IN_REPO}`,
  issue: `${CHOSEN_REPO}SELECT 1 FROM issues i WHERE i.id = ? AND ${ISSUE_IN_REPO}`,
};

/**
 * The audit feed's sources, each with when its row is in the chosen repo; null for a source whose
 * rows name no repo, which only the feed of every repo shows.
 */
const AUDIT_SOURCES: Array<[select: string, inRepo: RepoCondition | null]> = [
  [
    `SELECT s.id AS id, s.created_by AS created_by, s.created_at AS created_at, 'setting:' || s.key || coalesce(' (' || r.path || ')', '') AS what,
       coalesce('via ' || s.how, '') AS detail, s.new_value AS value FROM setting_changes s LEFT JOIN repos r ON r.id = s.repo_id`,
    `s.repo_id = ${CHOSEN_ID}`,
  ],
  [
    "SELECT w.id, w.created_by, w.created_at, 'waiver', w.commit_sha || ': ' || w.reason, NULL FROM waivers w",
    `(w.task_id IN (SELECT t.id FROM tasks t WHERE ${TASK_IN_REPO}) OR w.feature_id IN (SELECT f.id FROM features f WHERE ${FEATURE_IN_REPO}))`,
  ],
  [
    "SELECT m.id, m.created_by, m.created_at, 'review_mark', m.kind || ' ' || m.state || ' on ' || m.commit_sha || CASE WHEN m.sent_at IS NULL THEN ', not sent' ELSE '' END, NULL FROM review_marks m",
    `(m.task_id IN (SELECT t.id FROM tasks t WHERE ${TASK_IN_REPO}) OR m.feature_id IN (SELECT f.id FROM features f WHERE ${FEATURE_IN_REPO}))`,
  ],
  ["SELECT id, created_by, created_at, 'freeze', reason || CASE WHEN lifted_at IS NULL THEN '' ELSE ', lifted' END, NULL FROM freezes", null],
  ["SELECT b.id, b.created_by, b.created_at, 'feedback', b.route || coalesce(' ' || b.url, ''), NULL FROM feedback_reports b", `b.issue_id IN (SELECT i.id FROM issues i WHERE ${ISSUE_IN_REPO})`],
  ["SELECT im.id, im.created_by, im.created_at, 'import', im.source || coalesce(' ' || r.path, ''), NULL FROM imports im LEFT JOIN repos r ON r.id = im.repo_id", `im.repo_id = ${CHOSEN_ID}`],
];

/** The `repos.path` of the project folder itself, which tools name as no repo. */
const PROJECT_FOLDER = ".";

/** Each kind of pinned row's repo_id, by the row's id; no row when the record holds none. */
const PIN_REPO_SQL: Record<PinKind, string> = {
  issue: "SELECT repo_id FROM issues WHERE id = ?",
  task: "SELECT repo_id FROM tasks WHERE id = ?",
  check: "SELECT t.repo_id FROM check_runs c JOIN tasks t ON t.id = c.task_id WHERE c.id = ?",
  run: `SELECT COALESCE(t.repo_id, vt.repo_id, f.repo_id) AS repo_id${RUN_FROM} WHERE r.id = ?`,
  audit: `SELECT repo_id FROM (
    SELECT id, repo_id FROM setting_changes
    UNION ALL SELECT w.id, COALESCE((SELECT repo_id FROM tasks WHERE id = w.task_id), (SELECT repo_id FROM features WHERE id = w.feature_id)) FROM waivers w
    UNION ALL SELECT m.id, COALESCE((SELECT repo_id FROM tasks WHERE id = m.task_id), (SELECT repo_id FROM features WHERE id = m.feature_id)) FROM review_marks m
    UNION ALL SELECT id, NULL FROM freezes
    UNION ALL SELECT b.id, (SELECT repo_id FROM issues WHERE id = b.issue_id) FROM feedback_reports b
    UNION ALL SELECT id, repo_id FROM imports) WHERE id = ?`,
};

/** Each kind of pinned row as its list's own read gives it, by the row's id. */
const PINNED_ROW: Record<PinKind, { sql: string; row: (r: Row) => Row }> = {
  issue: { sql: `${ISSUE_LIST_SQL} WHERE i.id = ?`, row: (r) => shape(r, { labels: [], assignees: [] }) },
  task: { sql: `${TASK_SQL} WHERE t.id = ?`, row: taskRow },
  run: { sql: `${RUN_SQL} WHERE r.id = ?`, row: runRow },
  check: { sql: `${CHECK_RUN_SQL} WHERE c.id = ?`, row: checkRow },
  audit: { sql: `SELECT * FROM (${AUDIT_SOURCES.map(([select]) => select).join(" UNION ALL ")}) WHERE id = ?`, row: (r) => ({ ...shape(r), value: parseJson(r.value, r.value) }) },
};

/** One pinned row of a list: what it names, the repo it belongs to, when it was pinned and the row itself. */
export type PinnedRow = { kind: PinKind; id: string; repo: string | null; at: string; row: Row };

/** GET /api/pins/:list: the list's pinned rows, newest pin first, and how many one repo keeps. */
export type ListPins = { cap: number; pins: PinnedRow[] };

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
  ) {
    this.store = new Store(db);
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
    return this.allIn(repo, ISSUE_LIST_SQL, ISSUE_IN_REPO, [], "ORDER BY i.id").map((r) => shape(r, { labels: [], assignees: [] }));
  }

  issueDetail(id: string): Row | null {
    const issue = this.db.query(`${ISSUE_SQL} WHERE i.id = ?`).get(id) as Row | null;
    if (!issue) return null;
    const comments = this.all(`${COMMENT_SQL} WHERE d.issue_id = ? ORDER BY d.id`, id).map((r) => shape(r));
    const decision = [...comments].reverse().find((d) => d.kind === "decision") ?? null;
    return {
      issue: shape(issue),
      comments,
      decision_in_force: decision?.id ?? null,
      tasks: this.all(`${TASK_SQL} WHERE t.issue_id = ? ORDER BY t.id`, id).map(taskRow),
      milestones: this.all("SELECT DISTINCT m.title AS milestone FROM issues i JOIN milestones m ON m.id = i.milestone_id ORDER BY m.title").map((r) => r.milestone),
    };
  }

  tasks(repo?: string): Row[] {
    return this.allIn(repo, TASK_SQL, TASK_IN_REPO, [], "ORDER BY t.id").map(taskRow);
  }

  taskDetail(id: string): Row | null {
    const task = this.db.query(`${TASK_SQL} WHERE t.id = ?`).get(id) as Row | null;
    if (!task) return null;
    return {
      task: taskRow(task),
      check_runs: this.all(`${CHECK_RUN_SQL} WHERE c.task_id = ? ORDER BY c.id DESC`, id).map(checkRow),
      runs: this.all(`${RUN_SQL} WHERE r.task_id = ? ORDER BY r.id DESC`, id).map(runRow),
    };
  }

  features(repo?: string): Row[] {
    return this.allIn(
      repo,
      `SELECT f.*,
         (SELECT p.url FROM pull_requests p WHERE p.feature_id = f.id ORDER BY p.id DESC LIMIT 1) AS pr_url,
         (SELECT count(*) FROM tasks t WHERE t.feature_id = f.id) AS task_count,
         (SELECT count(*) FROM tasks t WHERE t.feature_id = f.id AND t.state <> 'done') AS open_task_count
       FROM features f`,
      FEATURE_IN_REPO,
      [],
      "ORDER BY f.id",
    ).map((r) => shape(r));
  }

  runs(limit: number, repo?: string): Row[] {
    return this.allIn(repo, RUN_SQL, RUN_IN_REPO, [], "ORDER BY r.id DESC LIMIT ?", limit).map(runRow);
  }

  /**
   * One row per session, newest first: its runs, those with no cost, and its tokens per model, the
   * session's own cost and its runs' summed. Narrowed to a repo: the sessions with a run in it, each
   * with only those runs; a session's own cost is in no repo, so only the read of every repo counts it.
   */
  sessionMeasures(limit: number, repo?: string): Row[] {
    const sessions = this.allIn(
      repo,
      "SELECT s.id, s.role, s.host, s.started_at, s.ended_at, s.cost FROM sessions s",
      `s.id IN (SELECT r.session_id${RUN_FROM} WHERE ${RUN_IN_REPO})`,
      [],
      "ORDER BY s.started_at DESC, s.id DESC LIMIT ?",
      limit,
    );
    if (sessions.length === 0) return [];
    const marks = sessions.map(() => "?").join(", ");
    const runs = this.allIn(repo, `SELECT r.session_id, r.cost${RUN_FROM}`, RUN_IN_REPO, [`r.session_id IN (${marks})`], "", ...sessions.map((s) => String(s.id)));
    return sessions.map((s) => {
      const tokens = new TokensPerModel();
      if (repo === undefined) tokens.add(runCostOf(s.cost));
      let count = 0;
      let unmeasured = 0;
      for (const run of runs) {
        if (run.session_id !== s.id) continue;
        count += 1;
        const cost = runCostOf(run.cost);
        if (cost === null) unmeasured += 1;
        tokens.add(cost);
      }
      return { id: s.id, role: s.role, host: s.host, started_at: s.started_at, ended_at: s.ended_at, runs: count, unmeasured, tokens: tokens.rows() };
    });
  }

  /**
   * One row per day a run started on, newest first, the day read at `tzOffset` minutes east of UTC:
   * its runs, those with no cost, its tokens per model, and the summed duration of those that ended.
   */
  dayMeasures(tzOffset: number, limit: number, repo?: string): Row[] {
    type Day = { day: string; runs: number; unmeasured: number; tokens: TokensPerModel; duration_ms: number };
    const days = new Map<string, Day>();
    for (const run of this.allIn(repo, `SELECT r.started_at, r.ended_at, r.cost${RUN_FROM}`, RUN_IN_REPO, [], "")) {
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

  /** The period's days at the scope's offset; All Time starts on the record's first day, or on `to` when that is later. */
  private insightWindow(scope: InsightScope): InsightWindow {
    const { period, tzOffset } = scope;
    const first = period.from ?? this.firstDay(tzOffset) ?? period.to;
    const days = daysBetween(first < period.to ? first : period.to, period.to);
    const startOf = (day: string) => Date.parse(`${day}T00:00:00.000Z`) - tzOffset * MINUTE_MS;
    const since = new Date(startOf(days[0]!) - DAY_MS).toISOString();
    const until = new Date(startOf(addDays(period.to, 1)) + DAY_MS).toISOString();
    return { days, inRange: new Set(days), since, until, tzOffset, filters: scope.filters };
  }

  /** The rows of `select` whose `at` column falls on one of the window's days, each with its local day. */
  private inWindow(window: InsightWindow, repo: string | undefined, select: string, inRepo: RepoCondition, at: string, conditions: string[] = []): Array<Row & { day: string }> {
    return this.allIn(repo, select, inRepo, [`${at} >= ?`, `${at} < ?`, ...conditions], "", window.since, window.until).flatMap((row) => {
      const day = dayAt(String(row.at), window.tzOffset);
      return day !== null && window.inRange.has(day) ? [{ ...row, day }] : [];
    });
  }

  /** The window's runs with `columns`, those the filters keep but `except`'s. */
  private runsInWindow(window: InsightWindow, repo: string | undefined, columns: string, except?: InsightDimension): Array<Row & { day: string }> {
    return this.inWindow(window, repo, `SELECT r.started_at AS at, ${columns}, ${dimensionColumns("r")}${RUN_FROM}`, RUN_IN_REPO, "r.started_at").filter((run) =>
      passesFilters(dimensionValues(run), window.filters, except),
    );
  }

  /**
   * The values each filter offers: those the period's runs in the repo hold, with how many runs hold
   * each under the other filters, and every chosen value even when no run holds it.
   */
  insightFilterOptions(scope: InsightScope): InsightFilterOptions {
    const window = this.insightWindow(scope);
    const runs = this.runsInWindow({ ...window, filters: NO_FILTERS }, scope.repo, "r.id").map(dimensionValues);
    const main = scope.repo === undefined && scope.filters.effort.length === 0
      ? this.insightTokens({ ...scope, filters: NO_FILTERS }).days.flatMap((day) => day.mainModels)
      : [];
    const optionsOf = (dimension: InsightDimension): FilterOption[] => {
      const counts = new Map<string | null, number>();
      for (const run of runs) {
        const held = counts.get(run[dimension]) ?? 0;
        counts.set(run[dimension], held + (passesFilters(run, scope.filters, dimension) ? 1 : 0));
      }
      const mainValues = new Set<string>();
      for (const m of main) {
        const values: DimensionValues = { role: m.role, model: m.model, effort: null };
        if (dimension !== "effort" && passesFilters(values, scope.filters, dimension)) {
          mainValues.add(m[dimension]);
          if (!counts.has(m[dimension])) counts.set(m[dimension], 0);
        }
      }
      for (const value of scope.filters[dimension]) if (!counts.has(value)) counts.set(value, 0);
      return [...counts]
        .map(([value, n]) => ({ value, runs: n, ...(value !== null && mainValues.has(value) ? { mainSession: true } : {}) }))
        .sort((a, b) => b.runs - a.runs || (a.value === null ? 1 : b.value === null ? -1 : a.value.localeCompare(b.value)));
    };
    return { role: optionsOf("role"), model: optionsOf("model"), effort: optionsOf("effort") };
  }

  /** Run costs by start day and main session usage by observation day, with legacy balances on the session's start day. */
  insightTokens(scope: InsightScope): InsightTokens {
    const window = this.insightWindow(scope);
    const perDay = new Map(window.days.map((day) => [day, { runs: new TokensPerModel(), main: new Map<string, TokensPerModel>() }]));
    let notMeasured = 0;
    let mainNotMeasured = 0;
    let mainMeasured = 0;
    for (const run of this.runsInWindow(window, scope.repo, "r.cost")) {
      const cost = runCostOf(run.cost);
      if (cost === null) notMeasured += 1;
      else perDay.get(run.day)!.runs.add(cost);
    }
    const sessionsInScope = scope.repo === undefined && scope.filters.effort.length === 0;
    if (sessionsInScope) {
      const rows = this.db.query(`
        SELECT s.id, s.role, s.started_at, s.cost, e.at, json_extract(e.data, '$.usage_delta') AS delta
        FROM sessions s LEFT JOIN events e ON e.record_kind = 'session' AND e.record_id = s.id
          AND json_type(e.data, '$.usage_delta') = 'array'
        ORDER BY s.id, e.id
      `).all() as Row[];
      const sessions = new Map<string, { role: string; started: string; cost: ModelUsage[] | null; deltas: Array<{ at: string; cost: ModelUsage[] }> }>();
      for (const row of rows) {
        const id = String(row.id);
        let session = sessions.get(id);
        if (session === undefined) sessions.set(id, (session = { role: String(row.role), started: String(row.started_at), cost: runCostOf(row.cost), deltas: [] }));
        const delta = runCostOf(row.delta);
        if (delta !== null && typeof row.at === "string") session.deltas.push({ at: row.at, cost: delta });
      }
      for (const session of sessions.values()) {
        const { role, started, cost, deltas } = session;
        if (scope.filters.role.length && !scope.filters.role.includes(role)) continue;
        const matches = (model: string) => !scope.filters.model.length || scope.filters.model.includes(model);
        let measured = false;
        const addMain = (day: string, usage: ModelUsage[]) => {
          const target = perDay.get(day);
          if (!target || usage.length === 0) return;
          let models = target.main.get(role);
          if (!models) target.main.set(role, (models = new TokensPerModel()));
          models.add(usage);
          measured = true;
        };
        const used = new TokensPerModel();
        for (const delta of deltas) {
          used.add(delta.cost);
          const day = dayAt(delta.at, scope.tzOffset);
          if (day !== null) addMain(day, delta.cost.filter((u) => matches(u.model)));
        }
        const observed = new Map(used.rows().map((m) => [m.model, m]));
        const balance = (cost ?? []).filter((u) => matches(u.model)).map((u) => {
          const delta = observed.get(u.model);
          return { model: u.model, inputTokens: Math.max(0, u.inputTokens - (delta?.input ?? 0)), outputTokens: Math.max(0, u.outputTokens - (delta?.output ?? 0)), cacheReadTokens: Math.max(0, u.cacheReadTokens - (delta?.cacheRead ?? 0)), cacheWriteTokens: Math.max(0, u.cacheWriteTokens - (delta?.cacheWrite ?? 0)) };
        }).filter((u) => u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens > 0);
        const day = dayAt(started, scope.tzOffset);
        if (day !== null) {
          if (balance.length > 0) addMain(day, balance);
          else if (cost !== null && deltas.length === 0 && scope.filters.model.length === 0 && perDay.has(day)) measured = true;
          if (cost === null && deltas.length === 0 && scope.filters.model.length === 0 && perDay.has(day)) mainNotMeasured += 1;
        }
        if (measured) mainMeasured += 1;
      }
    }
    return { days: window.days.map((day) => ({ day, models: perDay.get(day)!.runs.rows(), mainModels: [...perDay.get(day)!.main].flatMap(([role, models]) => models.rows().map((m) => ({ ...m, role }))) })), notMeasured, mainNotMeasured, mainMeasured, sessionsInScope };
  }

  /** Per role, the spread of run duration, tool calls, output tokens and cache-hit share over the runs that have each. */
  insightTime(scope: InsightScope): InsightTime {
    type Measures = { runs: number; durationMs: number[]; toolCalls: number[]; outputTokens: number[]; cacheHitShare: number[] };
    const byRole = new Map<string, Measures>();
    let notMeasured = 0;
    for (const run of this.runsInWindow(this.insightWindow(scope), scope.repo, "r.role, r.started_at, r.ended_at, r.tool_calls, r.cost")) {
      const role = String(run.role);
      let held = byRole.get(role);
      if (held === undefined) byRole.set(role, (held = { runs: 0, durationMs: [], toolCalls: [], outputTokens: [], cacheHitShare: [] }));
      held.runs += 1;
      const duration = durationMs(run.started_at, run.ended_at);
      const tokens = tokensOf(runCostOf(run.cost));
      const share = tokens === null ? null : cacheHitShare(tokens);
      if (duration !== null) held.durationMs.push(duration);
      if (typeof run.tool_calls === "number") held.toolCalls.push(run.tool_calls);
      if (tokens !== null) held.outputTokens.push(tokens.output);
      if (share !== null) held.cacheHitShare.push(share);
      if (duration === null || typeof run.tool_calls !== "number" || share === null) notMeasured += 1;
    }
    const roles = [...byRole].sort(([a], [b]) => a.localeCompare(b)).map(([role, m]) => ({
      role,
      runs: m.runs,
      durationMs: spreadOf(m.durationMs, m.runs - m.durationMs.length),
      toolCalls: spreadOf(m.toolCalls, m.runs - m.toolCalls.length),
      outputTokens: spreadOf(m.outputTokens, m.runs - m.outputTokens.length),
      cacheHitShare: spreadOf(m.cacheHitShare, m.runs - m.cacheHitShare.length),
    }));
    return { roles, notMeasured };
  }

  /**
   * First-pass rate, check pass rate, verdict mix and review attempts until the first pass. A review a
   * rebase carried to a new commit is no new attempt; a review that names no task or feature branch,
   * and a check run with no result, are not measured. The filters keep the reviews whose reviewer
   * run they keep; a check run names no run, so the check pass rate ignores them.
   */
  insightQuality(scope: InsightScope): InsightQuality {
    const window = this.insightWindow(scope);
    const reviews = this.inWindow(
      window,
      scope.repo,
      `SELECT v.created_at AS at, v.id, v.verdict, v.feature_id, v.task_id, f.name AS feature_name, vt.title AS task_title, ${dimensionColumns("vr")} ${REVIEW_FROM} LEFT JOIN runs vr ON vr.id = v.run_id`,
      REVIEW_IN_REPO,
      "v.created_at",
      ["v.carried_from IS NULL"],
    )
      .filter((review) => passesFilters(dimensionValues(review), scope.filters))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const verdicts = { pass: 0, fail: 0 };
    const things = new Map<string, ReviewedThing & { firstPassed: boolean }>();
    let notMeasured = 0;
    for (const review of reviews) {
      const verdict = review.verdict;
      if (verdict === VERDICT_PASS) verdicts.pass += 1;
      else if (verdict === VERDICT_FAIL) verdicts.fail += 1;
      const kind = review.feature_id !== null ? "feature" : review.task_id !== null ? "task" : null;
      if (kind === null || (verdict !== VERDICT_PASS && verdict !== VERDICT_FAIL)) {
        notMeasured += 1;
        continue;
      }
      const id = String(kind === "feature" ? review.feature_id : review.task_id);
      const key = `${kind}:${id}`;
      let thing = things.get(key);
      if (thing === undefined) {
        const name = String((kind === "feature" ? review.feature_name : review.task_title) ?? id);
        things.set(key, (thing = { kind, id, name, attempts: 0, passed: false, firstPassed: verdict === VERDICT_PASS }));
      }
      if (thing.passed) continue;
      thing.attempts += 1;
      thing.passed = verdict === VERDICT_PASS;
    }
    const checks = this.inWindow(window, scope.repo, "SELECT c.started_at AS at, c.result FROM check_runs c JOIN tasks t ON t.id = c.task_id", TASK_IN_REPO, "c.started_at");
    const withResult = checks.filter((c) => c.result !== null);
    const checksPassed = withResult.filter((c) => c.result === CHECK_PASSED).length;
    const attempts = [...things.values()];
    const passedFirst = attempts.filter((t) => t.firstPassed).length;
    return {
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

  /**
   * Tasks closed on each day of the period. A done task's close time is its newest event that set it
   * done, by today's name or an older one; a done task with no such event is not measured. A task
   * holds no one role, model or effort, so this read ignores the filters.
   */
  insightThroughput(scope: InsightScope): InsightThroughput {
    const window = this.insightWindow(scope);
    const closedAt = `(SELECT e.at FROM events e WHERE e.record_kind = 'task' AND e.record_id = t.id AND json_extract(e.data, '$.state') IN (SELECT value FROM json_each(?)) ORDER BY e.id DESC LIMIT 1)`;
    const read = narrowed(scope.repo, `SELECT ${closedAt} AS at FROM tasks t`, TASK_IN_REPO, ["t.state = ?"], "");
    const params = scope.repo === undefined ? [JSON.stringify(DONE_NAMES), DONE] : [scope.repo, JSON.stringify(DONE_NAMES), DONE];
    const perDay = new Map(window.days.map((day) => [day, 0]));
    let notMeasured = 0;
    for (const task of this.all(read.sql, ...params)) {
      const day = typeof task.at === "string" ? dayAt(task.at, scope.tzOffset) : null;
      if (day === null) notMeasured += 1;
      else if (perDay.has(day)) perDay.set(day, perDay.get(day)! + 1);
    }
    return { days: window.days.map((day) => ({ day, closed: perDay.get(day)! })), notMeasured };
  }

  /** Calls per tool summed over the period's runs the filters keep, the top TOP_TOOLS then the rest; a run with no tools is not measured. */
  insightTools(scope: InsightScope): InsightTools {
    const calls = new Map<string, number>();
    let notMeasured = 0;
    for (const run of this.runsInWindow(this.insightWindow(scope), scope.repo, "r.tools")) {
      const tools = parseJson(run.tools, null) as Record<string, ToolUse> | null;
      if (tools === null || typeof tools !== "object") {
        notMeasured += 1;
        continue;
      }
      for (const [tool, use] of Object.entries(tools)) calls.set(tool, (calls.get(tool) ?? 0) + (use.calls ?? 0));
    }
    return { ...topWithOther(calls, TOP_TOOLS), notMeasured };
  }

  /** Each day's runs by outcome, finished or stopped, and the stopped ones by cause. */
  insightOutcomes(scope: InsightScope): InsightOutcomes {
    const window = this.insightWindow(scope);
    const noCauses = () => Object.fromEntries(STOP_CAUSES.map((cause) => [cause, 0])) as Record<StopCause, number>;
    const perDay = new Map(window.days.map((day) => [day, { day, finished: 0, stopped: 0, stopCauses: noCauses() }]));
    let notMeasured = 0;
    let stopCauseNotMeasured = 0;
    for (const run of this.runsInWindow(window, scope.repo, "r.outcome, r.stop_cause")) {
      const held = perDay.get(run.day)!;
      if (run.outcome === FINISHED) held.finished += 1;
      else if (run.outcome === STOPPED) {
        held.stopped += 1;
        const cause = run.stop_cause as StopCause | null;
        if (cause !== null && cause in held.stopCauses) held.stopCauses[cause] += 1;
        else stopCauseNotMeasured += 1;
      } else notMeasured += 1;
    }
    return { causes: STOP_CAUSES, days: [...perDay.values()], notMeasured, stopCauseNotMeasured };
  }

  /** Per check command, the p50 and p95 of its duration over the period's check runs, slowest p95 first; a command with no times is not measured. A check run names no run, so this read ignores the filters. */
  insightChecks(scope: InsightScope): InsightChecks {
    const durations = new Map<string, number[]>();
    let notMeasured = 0;
    const checks = this.inWindow(this.insightWindow(scope), scope.repo, "SELECT c.started_at AS at, c.commands FROM check_runs c JOIN tasks t ON t.id = c.task_id", TASK_IN_REPO, "c.started_at");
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
    const commands = [...durations].map(([command, values]) => ({ command, runs: values.length, p50Ms: percentile(values, 50)!, p95Ms: percentile(values, 95)! }));
    commands.sort((a, b) => b.p95Ms - a.p95Ms || a.command.localeCompare(b.command));
    return { commands, notMeasured };
  }

  /**
   * Compare Periods: every measure of COMPARE_MEASURES over `period1`, the baseline, and over
   * `period2`, each scope with the same repo and filters, from the reads above; and each measure's
   * change from Period 1 to Period 2.
   */
  insightCompare(period1: InsightScope, period2: InsightScope): InsightCompare {
    const first = this.comparedPeriod(period1);
    const second = this.comparedPeriod(period2);
    return {
      period1: first.period,
      period2: second.period,
      overlap: periodOverlap(first.period, second.period),
      thresholds: CHANGE_THRESHOLDS,
      measures: COMPARE_MEASURES.map((measure) => {
        const before = first.values[measure.key];
        const after = second.values[measure.key];
        return { ...measure, period1: before, period2: after, change: measureChange(measure, before.value, after.value) };
      }),
    };
  }

  /** One period of a comparison: its days and tokens per day, and each measure's value. */
  private comparedPeriod(scope: InsightScope): { period: ComparedPeriod; values: Record<CompareMeasureKey, ComparedValue> } {
    const tokens = this.insightTokens(scope);
    const outcomes = this.insightOutcomes(scope);
    const quality = this.insightQuality(scope);
    const tools = this.insightTools(scope);
    const closed = this.insightThroughput(scope).days.reduce((sum, d) => sum + d.closed, 0);
    const durations = this.runsInWindow(this.insightWindow(scope), scope.repo, "r.ended_at").flatMap((run) => {
      const ms = durationMs(run.at, run.ended_at);
      return ms === null ? [] : [ms];
    });
    const runs = outcomes.days.reduce((sum, d) => sum + d.finished + d.stopped, 0) + outcomes.notMeasured;
    const measuredRuns = runs - tokens.notMeasured;
    const toolRuns = runs - tools.notMeasured;
    const total = noTokens();
    const runTotal = noTokens();
    const tokensPerDay = tokens.days.map(({ day, models, mainModels }) => {
      let sum = 0;
      for (const m of models) {
        runTotal.input += m.input;
        runTotal.output += m.output;
        runTotal.cacheRead += m.cacheRead;
        runTotal.cacheWrite += m.cacheWrite;
      }
      for (const m of [...models, ...mainModels]) {
        total.input += m.input;
        total.output += m.output;
        total.cacheRead += m.cacheRead;
        total.cacheWrite += m.cacheWrite;
        sum += m.input + m.output + m.cacheRead + m.cacheWrite;
      }
      return { day, tokens: sum };
    });
    const allTokens = total.input + total.output + total.cacheRead + total.cacheWrite;
    const runTokens = runTotal.input + runTotal.output + runTotal.cacheRead + runTotal.cacheWrite;
    const measuredSources = measuredRuns + tokens.mainMeasured;
    const calls = tools.tools.reduce((sum, t) => sum + t.calls, 0) + tools.other.calls;
    const per = (amount: number, count: number) => (count === 0 ? null : amount / count);
    const values: Record<CompareMeasureKey, ComparedValue> = {
      totalTokens: { value: allTokens, basis: measuredSources },
      inputTokens: { value: total.input, basis: measuredSources },
      outputTokens: { value: total.output, basis: measuredSources },
      cacheReadTokens: { value: total.cacheRead, basis: measuredSources },
      cacheHitShare: { value: cacheHitShare(runTotal), basis: measuredRuns },
      agentRuns: { value: runs, basis: runs },
      tokensPerRun: { value: per(runTokens, measuredRuns), basis: measuredRuns },
      medianRunDurationMs: { value: percentile(durations, 50), basis: durations.length },
      closedTasks: { value: closed, basis: closed },
      firstPassRate: { value: quality.firstPassRate, basis: quality.reviewed },
      checkPassRate: { value: quality.checkPassRate, basis: quality.checkRuns },
      toolCallsPerRun: { value: per(calls, toolRuns), basis: toolRuns },
    };
    const hasData = tokens.mainMeasured > 0 || tokens.mainNotMeasured > 0 || runs > 0 || closed > 0 || quality.verdicts.pass + quality.verdicts.fail > 0 || quality.checkRuns > 0;
    const days = tokens.days;
    return { period: { from: days[0]!.day, to: days[days.length - 1]!.day, hasData, tokensPerDay }, values };
  }

  checkRuns(limit: number, repo?: string): Row[] {
    return this.allIn(repo, CHECK_RUN_SQL, TASK_IN_REPO, [], "ORDER BY c.id DESC LIMIT ?", limit).map(checkRow);
  }

  /** The gate's decisions, newest first; narrowed to a repo, those made in one of its runs. */
  gateDecisions(limit: number, repo?: string): Row[] {
    return this.allIn(repo, "SELECT g.* FROM gate_decisions g", `g.run_id IN ${RUNS_IN_REPO}`, [], "ORDER BY g.id DESC LIMIT ?", limit).map((r) => shape(r));
  }

  /**
   * The feed of what the audit trail held before it went (trustmybot/tmb#408): setting changes,
   * waivers, review marks, freezes, feedback reports and imports, newest first, each as what and detail;
   * a setting change also as `value`, its new value parsed from JSON (null when it set none).
   */
  audit(limit: number, repo?: string): Row[] {
    const sources = AUDIT_SOURCES.flatMap(([select, inRepo]) => (repo === undefined ? [select] : inRepo === null ? [] : [`${select} WHERE ${inRepo}`]));
    const sql = `${repo === undefined ? "" : CHOSEN_REPO}${sources.join("\n       UNION ALL ")}\n       ORDER BY id DESC LIMIT ?`;
    // A setting's new value is JSON, which the page shows as fields; a value that is no JSON stays as text.
    return this.all(sql, ...(repo === undefined ? [] : [repo]), limit).map((r) => ({ ...shape(r), value: parseJson(r.value, r.value) }));
  }

  /**
   * The exceptions the planner must see, exactly as the engine's needs-attention derivation returns
   * them, in its order; each feature branch's tip read from git in the project at `projectDir`.
   * Narrowed to a repo, those whose work is in it.
   */
  needsAttention(projectDir: string, repo?: string): AttentionEntry[] {
    const tips = memoisedTipOf(this.store, this.cachedTipOf(projectDir));
    const inRepo = (kind: AttentionWorkKind, id: string) => repo === undefined || this.db.query(WORK_IN_REPO[kind]).get(repo, id) !== null;
    return pendingExceptions(this.store, tips).flatMap((entry) => {
      const work_kind = WORK_OF_CAUSE[entry.cause];
      if (!inRepo(work_kind, entry.workId)) return [];
      return {
        work_id: entry.workId,
        work_name: entry.workName,
        work_kind,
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
    return [...running.map((r) => ({ ...runRow(r), running: true })), ...ended.map((r) => ({ ...runRow(r), running: false }))];
  }

  summary(repo?: string): Row {
    return {
      issues: {
        open: this.countIn(repo, "FROM issues i", ISSUE_IN_REPO, ["i.state = 'open'"]),
        closed: this.countIn(repo, "FROM issues i", ISSUE_IN_REPO, ["i.state = 'closed'"]),
      },
      tasks_by_state: this.allIn(repo, "SELECT t.state, count(*) AS count FROM tasks t", TASK_IN_REPO, [], "GROUP BY t.state ORDER BY t.state"),
      open_features: this.countIn(repo, "FROM features f", FEATURE_IN_REPO, ["f.state = 'open'"]),
      open_runs: this.countIn(repo, RUN_FROM, RUN_IN_REPO, ["r.ended_at IS NULL"]),
      recent_runs: this.runs(RECENT_RUNS, repo),
    };
  }

  /** The repo a row belongs to as tools name it, null for none or the project folder; undefined when the record holds no such row. */
  pinRepo(kind: PinKind, id: string): string | null | undefined {
    const found = this.db.query(PIN_REPO_SQL[kind]).get(id) as { repo_id: string | null } | null;
    if (found === null) return undefined;
    if (found.repo_id === null) return null;
    const repo = this.db.query("SELECT nullif(path, ?) AS path FROM repos WHERE id = ?").get(PROJECT_FOLDER, found.repo_id) as { path: string | null } | null;
    return repo?.path ?? null;
  }

  /** A list's pinned rows, newest pin first: `repo`'s, or every repo's when it names none; a pin whose row is gone is left out. */
  pins(list: PinList, repo?: string): ListPins {
    const held = repo === undefined ? pinsByRepo(this.store, list) : [{ repo, pins: pinsIn(this.store, list, repo) }];
    const pins = held.flatMap((entry) => entry.pins.map((pin) => ({ ...pin, repo: entry.repo }))).sort((a, b) => b.at.localeCompare(a.at));
    return {
      cap: PINS_PER_LIST,
      pins: pins.flatMap((pin) => {
        const read = PINNED_ROW[pin.kind];
        const found = this.db.query(read.sql).get(pin.id) as Row | null;
        return found === null ? [] : [{ ...pin, row: read.row(found) }];
      }),
    };
  }
}

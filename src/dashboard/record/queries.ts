// The dashboard's reads: plain SELECTs over the record's projections, on a read-only
// connection. Each returns rows in the shape the web pages show, snake_case as stored, with
// `created_by` parsed back into its actor and an `author` name for display.
import type { Database } from "bun:sqlite";
import { type Actor, type ExceptionCause, type FeatureTipOf, featureTipReader, memoisedTipOf, type ModelUsage, pendingExceptions, runCostOf, Store } from "../../engine/index.ts";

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
SELECT i.id, i.title, i.state, i.status, m.title AS milestone, i.created_by, i.created_at, i.updated_at, r.url AS remote, i.remote_url, i.remote_created_at,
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
    return this.allIn(repo, ISSUE_LIST_SQL, ISSUE_IN_REPO, [], "ORDER BY i.id").map((r) => shape(r));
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
}

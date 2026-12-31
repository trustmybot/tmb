// What the record holds on a piece of work wherever a page shows it: its runs with their tokens and amounts, who planned it, and the pull request it is bound to.
import {
  type Actor,
  DONE,
  HUMAN,
  PANEL_REPORT,
  type Settings,
  type ModelUsage,
  type PriceRow,
  PLANNER_ROLE,
  RENAMED_STATES,
  runCostOf,
  tasksOfBranchReviews,
  type UsageSource,
  ABANDONED,
  REVIEWER,
  SYNTHETIC_MODEL,
} from "../../engine/index.ts";
import type { BoundPullRequest, FailedRemoteCheck, Intent, LinkedTask, ModelTokens, NamedSession, Row, ShownAmount, TasksUsage, TaskTokenTotal, Tokens, TokenUsage, WorkDelivery, WorkPlanner } from "../answers/index.ts";
import { type AmountRow, type BilledAmount, billedAmountOf, type HeldAmount, heldAmountOf, type PriceReader, shownAmountOf, taskAmountOf } from "./amounts.ts";
import { workIntents, type WorkRef } from "./intents.ts";
import { failedRemoteChecks } from "./failed-checks.ts";
import { NamedSessions } from "./named-sessions.ts";
import { type RanOnRow, runRanOn } from "./ran-on.ts";
import { workBillings } from "./work-billings.ts";
import { taskBindings } from "./pull-request-reads.ts";
import { CHOSEN_ID, LISTED, narrowed, parseJson, type RecordReader, TASK_IN_REPO } from "./record-reader.ts";

/**
 * The user, the agent's role, or tmb; the host and source stay in `created_by`. A row the syncer
 * mirrored names the remote account that wrote it, not tmb.
 */
export function authorOf(actor: Actor): string {
  if (actor.kind === "tmb" && actor.remote) return actor.remote;
  return actor.kind === "agent" ? actor.role : actor.kind;
}

/** The id of the planner's session an actor acted in; null for any other actor and for a planner the record names no session for. */
const plannerIdOf = (actor: Actor | null): string | null => (actor?.kind === "agent" && actor.role === PLANNER_ROLE && actor.session ? actor.session : null);

/** The planner's session a row's actor acted in, as plannerIdOf tells it. */
export function plannerSessionOf(names: NamedSessions, actor: Actor | null): NamedSession | null {
  const id = plannerIdOf(actor);
  return id === null ? null : names.find(id);
}

/** Who made a row, whether its `created_by` was parsed or not. */
export const makerOf = ({ created_by }: Row): Actor | null => (typeof created_by === "string" ? parseJson(created_by, null) : (created_by ?? null)) as Actor | null;

/** The planners' sessions that made the rows given, the newest row's first. */
export const plannersThatMade = (names: NamedSessions, rows: readonly Row[]): WorkPlanner[] =>
  names.behind([...rows].sort((a, b) => (String(a.id) < String(b.id) ? 1 : -1)).map((row) => plannerIdOf(makerOf(row))));

/** The planner's session a run or a check ran under, `session` being the one it ran in; else the one that made its task. */
export const plannersOfRun = (names: NamedSessions, session: unknown, taskCreatedBy: unknown): WorkPlanner[] =>
  names.behind([(typeof session === "string" ? names.plannerOver(session) : null) ?? plannerIdOf(makerOf({ created_by: taskCreatedBy }))]);

/** The session of a planner's own run; null for any other role's run, whose session is the one that started it. */
export const plannerSessionOfRun = (names: NamedSessions, role: unknown, session: unknown): NamedSession | null =>
  role === PLANNER_ROLE && typeof session === "string" ? names.find(session) : null;

/**
 * Parses `created_by` and any JSON columns named, and adds `author`, the user for an entry an agent recorded that carries
 * the user's decision, `author_session`, the planner's session that made the row, and `author_ran_on`, what any other
 * agent that made it ran on, by the run the row names in `own_run_id` where its read finds one.
 */
export function shape(names: NamedSessions, { own_run_id = null, ...row }: Row, jsonColumns: Record<string, unknown> = {}): Row {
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

export const withPullRequests = (tasks: readonly Row[], boundTo: ReadonlyMap<string, BoundPullRequest | null>): Row[] =>
  tasks.map((task) => ({ ...task, pull_request: boundTo.get(String(task.id)) ?? null }));

// A run's feature branch: its own, else its task's, else, for a reviewer run that names neither, the
// branch its first review judged, or that review's task's branch.
export const RUN_FROM = `
FROM runs r LEFT JOIN tasks t ON t.id = r.task_id
LEFT JOIN (SELECT run_id, min(id) AS id FROM reviews WHERE run_id IS NOT NULL GROUP BY run_id) first_review ON first_review.run_id = r.id
LEFT JOIN reviews v ON v.id = first_review.id
LEFT JOIN tasks vt ON vt.id = v.task_id
LEFT JOIN features f ON f.id = COALESCE(r.feature_id, t.feature_id, v.feature_id, vt.feature_id)`;
/** The issue of a run's task, or of the task its review judged; null for a run on no task, a review of a whole feature branch included. */
export const RUN_ISSUE = "COALESCE(t.issue_id, vt.issue_id)";
export const INTENT_ISSUE = `${RUN_ISSUE} AS intent_issue_id`;
export const RUN_ISSUE_COLUMNS = `${RUN_ISSUE} AS issue_id, (SELECT title FROM issues WHERE id = ${RUN_ISSUE}) AS issue_title`;
/** The session of a conversation that a run was started in, by the rule of the engine's `ConversationRepository.ofRun`: its own, else the one that started its own; null for neither. */
export const RUN_CONVERSATION_SESSION = `(SELECT CASE WHEN own.conversation_id IS NOT NULL THEN own.id WHEN parent.conversation_id IS NOT NULL THEN parent.id END
  FROM sessions own LEFT JOIN sessions parent ON parent.id = own.parent_id WHERE own.id = r.session_id)`;
/** Who made a run's task, or the task its review judged. */
export const RUN_TASK_MAKER = "COALESCE(t.created_by, vt.created_by) AS task_created_by";
export const RUN_SQL = `
SELECT r.id, r.task_id, t.title AS task_title, COALESCE(r.feature_id, t.feature_id, v.feature_id, vt.feature_id) AS feature_id, f.name AS feature_name, ${RUN_ISSUE_COLUMNS},
  r.role, r.started_at, r.ended_at, r.outcome, r.cost, r.amount, r.billing, r.provider, r.host_report, r.host, r.model, r.requested_model, r.runner, r.stop_cause, r.usage_source, r.tool_calls,
  r.session_id, r.created_by, r.created_at, ${RUN_TASK_MAKER}${RUN_FROM}`;
/** A run is in its task's repo, else in the repo of the task its review judged, else in its feature branch's. */
export const RUN_IN_REPO = `COALESCE(t.repo_id, vt.repo_id, f.repo_id) = ${CHOSEN_ID}`;
/** The runs of the chosen repo, for a row that names its run. */
export const RUNS_IN_REPO = `(SELECT r.id${RUN_FROM} WHERE ${RUN_IN_REPO})`;
/** The run of the agent that gate decision `g` answered: the one it names, unless that run is another role's, such as one a planner starts. */
export const GATE_ACTOR_RUN = "(SELECT own.id FROM runs own WHERE own.id = g.run_id AND own.role = json_extract(g.created_by, '$.role'))";

/** The runs each task's totals add up, once each: the agent runs on it, the runs that reviewed it, those of every panel report of its feature branch, and those of ?2, pairs of a task and the run of a branch review that covered it. */
const TASK_RUNS_SQL = `
SELECT u.task_id, r.id, r.cost, r.usage_source, r.amount, r.billing FROM (
  SELECT task_id, id AS run_id FROM runs
  UNION SELECT task_id, run_id FROM reviews
  UNION SELECT t.id, v.run_id FROM tasks t JOIN reviews v ON v.feature_id = t.feature_id AND v.verdict = '${PANEL_REPORT}'
  UNION SELECT value ->> 0, value ->> 1 FROM json_each(?2)
) u JOIN runs r ON r.id = u.run_id
WHERE u.task_id IN (SELECT value FROM json_each(?1))`;

/** The branch reviews that covered each task, each with how many tasks it covered. */
type BranchReviewsOfTasks = Map<string, { id: string; runId: string | null; sharedWith: number }[]>;

export const noTokens = (): Tokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function addUsage(into: Tokens, usage: ModelUsage): void {
  into.input += usage.inputTokens;
  into.output += usage.outputTokens;
  into.cacheRead += usage.cacheReadTokens;
  into.cacheWrite += usage.cacheWriteTokens;
}

/** A run's tokens summed over its models; null when it was not measured. */
export function tokensOf(cost: ModelUsage[] | null): Tokens | null {
  if (cost === null) return null;
  const total = noTokens();
  for (const usage of cost) addUsage(total, usage);
  return total;
}

const NOT_MEASURED: UsageSource = "not_measured";

/** A run's or session's cost when its usage was measured, without the synthetic entry; null when no model's cost was recorded or its usage source says it was not measured. */
export function measuredCost(run: Row): ModelUsage[] | null {
  if (run.usage_source === NOT_MEASURED) return null;
  const cost = runCostOf(run.cost)?.filter((usage) => usage.model !== SYNTHETIC_MODEL) ?? [];
  return cost.length === 0 ? null : cost;
}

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
export function usageOf(run: Row): TokenUsage | null {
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

export const usageOfRuns = (runs: Row[]): TasksUsage => ({ tokens: tokenTotalOf(runs), amount: taskAmountOf(runs.map(runAmount)) });

/**
 * Sums stored costs per model, in TypeScript over runCostOf so the v25 shape and the plugin's flat
 * one both count. Each model once, by name.
 */
export class TokensPerModel {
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

export const storedAmount = (row: Row): BilledAmount | null => billedAmountOf(row as AmountRow);
/** What a run was priced at, whichever models it used. */
export const runAmount = (run: Row): HeldAmount => heldAmountOf(storedAmount(run));

export const runRow = (names: NamedSessions) => ({ task_created_by, ...r }: Row): Row => {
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

/** The task states an event sets when it closes a task: done, and the name an older event used for it. */
export const DONE_NAMES = [DONE, ...Object.entries(RENAMED_STATES.task).flatMap(([old, now]) => (now === DONE ? [old] : []))];
/** When task `t` was last marked done; its one parameter is the JSON list of the names done has had. */
const CLOSED_AT_SQL = "(SELECT e.at FROM events e WHERE e.record_kind = 'task' AND e.record_id = t.id AND json_extract(e.data, '$.state') IN (SELECT value FROM json_each(?)) ORDER BY e.id DESC LIMIT 1)";
/** Orders pull requests oldest first by when each was opened, then by id. */
export const byOpening = (a: BoundPullRequest, b: BoundPullRequest) => Date.parse(a.opened_at) - Date.parse(b.opened_at) || (a.id < b.id ? -1 : 1);

/** A task as the reads by pull request take it. */
type WorkTask = { id: string; issue_id: string; feature_id: string | null };
/**
 * The pull request each task, each review of a whole branch and each run on no task belongs to, all by the
 * rule of pullRequestOfTask: a review by the commit it judged and its time, and a run that recorded no review
 * by its end.
 */
export type WorkBindings = {
  /** The pull request of the work a row names as its `bound_work`; null while it is in none. */
  pullRequestOf: (work: unknown) => BoundPullRequest | null;
  /** The tasks of each pull request, by its id; a pull request with none has no entry. */
  tasksOf: ReadonlyMap<string | null, readonly WorkTask[]>;
};

/** Work on a feature branch, `covers` telling which of the branch's tasks it is on. */
type BranchWork = { id: string; feature: string; covers: (task: Row) => boolean };

/** The facts of work that more than one page shows, each by one rule. */
export class WorkReader {
  constructor(private readonly reader: RecordReader) {}

  /** The issues given, each with the planners' sessions that made its tasks; with no task, the one that wrote it. */
  withPlanners(issues: Row[], names: NamedSessions): Row[] {
    const tasks = Map.groupBy(this.reader.all(`SELECT t.id, t.issue_id, t.created_by FROM tasks t WHERE t.issue_id IN ${LISTED}`, JSON.stringify(issues.map((issue) => issue.id))), (task) => task.issue_id);
    return issues.map((issue) => ({ ...issue, planners: plannersThatMade(names, tasks.get(issue.id) ?? [issue]) }));
  }

  /** Gives a list's row its `intents`, those of the work `refOf` reads from it. */
  withIntents<T extends object>(refOf: (row: T) => WorkRef): (row: T) => T & { intents: Intent[] } {
    const intents = workIntents(this.reader.db);
    return (row) => ({ ...row, intents: intents.of(refOf(row)) });
  }

  /** Gives a list's row its `billings`, those of its agent runs. */
  withBillings(of: "task" | "issue"): <T extends object>(row: T) => T & { billings: string[] } {
    const billingsOf = workBillings(this.reader.db, of);
    return (row) => ({ ...row, billings: billingsOf([(row as Row).id]) });
  }

  /** Tasks as the Tasks page lists them: their totals, the pull request each is bound to, their failed remote checks and when each was closed. */
  listedTasks(tasks: Row[], checks: ReturnType<typeof failedRemoteChecks>, closings: Row[], boundTo = this.bindings(tasks, closings), branchReviews = this.branchReviewsOfTasks()): Row[] {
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

  branchReviewsOfTasks(): BranchReviewsOfTasks {
    const reviewsOf: BranchReviewsOfTasks = new Map();
    for (const { review, tasks } of tasksOfBranchReviews(this.reader.store)) {
      for (const task of tasks) reviewsOf.set(task.id, [...(reviewsOf.get(task.id) ?? []), { id: review.id, runId: review.runId, sharedWith: tasks.length }]);
    }
    return reviewsOf;
  }

  /** The runs behind each task given, those of the branch reviews that covered it included: a run that served several has a row for each. */
  runsBehind(tasks: Row[], branchReviews: BranchReviewsOfTasks): Row[] {
    const reviewerRuns = tasks.flatMap((task) => (branchReviews.get(String(task.id)) ?? []).map((review) => [task.id, review.runId]));
    return this.reader.all(TASK_RUNS_SQL, JSON.stringify(tasks.map((task) => task.id)), JSON.stringify(reviewerRuns));
  }

  /** The tasks given, each with the tokens and the amount of its runs. */
  withTotals(tasks: Row[], branchReviews: BranchReviewsOfTasks): Row[] {
    const runsOf = Map.groupBy(this.runsBehind(tasks, branchReviews), (run) => run.task_id);
    return tasks.map((task) => ({ ...task, ...usageOfRuns(runsOf.get(task.id) ?? []) }));
  }

  /** The runs given, each with its amount as the pages show it in place of the columns it is read from. */
  withAmounts<T extends Row>(runs: T[]): T[] {
    const shown = this.amountReader();
    return runs.map((run) => {
      const { billing: _billing, provider: _provider, host_report: _report, ...rest } = run;
      return { ...rest, amount: shown(run) } as Row as T;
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
      withIds: (ids) => once(ids, () => this.reader.store.prices.pricesWithIds(ids)),
      ofModel: (model, provider) => once({ model, provider }, () => this.reader.store.prices.pricesOf([model], provider)),
    };
    return (run) => shownAmountOf(run as AmountRow & { host_report: string | null; provider: string | null }, prices);
  }

  /** What each piece of work on a feature branch delivers, by its id, in a fixed number of reads; one on no task is in its branch's open pull request. */
  deliveriesOf(works: readonly BranchWork[]): Map<string, WorkDelivery> {
    if (works.length === 0) return new Map();
    const features = [...new Set(works.map((work) => work.feature))];
    const tasks = this.reader.all(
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
  withDeliveries<T extends Row>(runs: T[]): T[] {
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
  bindings(tasks: Row[], closings: Row[]): Map<string, BoundPullRequest | null> {
    const closedAt = new Map(closings.map((task) => [task.id, task.at as string | null]));
    return taskBindings(
      this.reader.db,
      tasks.map((task) => ({ id: String(task.id), feature_id: task.feature_id as string | null, commit_sha: task.commit_sha as string | null, closed_at: closedAt.get(task.id) ?? null })),
      this.baseBranchReader(),
    );
  }

  /** Each repo's base branch by the settings in force, read once and only when asked for; null when none is set or the settings cannot be read. */
  private baseBranchReader(): (repo: string) => string | null {
    let settings: Settings | null | undefined;
    return (repo) => {
      if (settings === undefined) settings = this.reader.readableSettings();
      if (settings === null) return null;
      return (settings.repos === null ? settings.base_branch : settings.repos[repo]?.base_branch) ?? null;
    };
  }

  /** The pull request of all the record's work, in a fixed number of reads. */
  workBindings(): WorkBindings {
    const tasks = this.reader.all("SELECT t.id, t.issue_id, t.feature_id, t.commit_sha FROM tasks t ORDER BY t.id");
    const reviews = this.reader.all("SELECT v.id, v.feature_id, v.commit_sha, v.created_at AS at FROM reviews v WHERE v.feature_id IS NOT NULL");
    const runs = this.reader.all("SELECT r.id, r.feature_id, NULL AS commit_sha, r.ended_at AS at FROM runs r WHERE r.task_id IS NULL AND r.feature_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM reviews v WHERE v.run_id = r.id)");
    const boundTo = this.bindings([...tasks, ...reviews, ...runs], [...this.closings(undefined), ...reviews, ...runs]);
    const pullRequestOf = (work: unknown) => boundTo.get(String(work)) ?? null;
    const held = tasks.map((task): WorkTask => ({ id: String(task.id), issue_id: String(task.issue_id), feature_id: task.feature_id as string | null }));
    return { pullRequestOf, tasksOf: Map.groupBy(held, (task) => pullRequestOf(task.id)?.id ?? null) };
  }

  /** The newest `limit` of the runs that meet the conditions, every run without any. */
  newestRuns(limit: number, repo?: string, kept: { conditions: string[]; params: string[] } = { conditions: [], params: [] }): Row[] {
    return this.withAmounts(this.reader.allIn(repo, RUN_SQL, RUN_IN_REPO, kept.conditions, "ORDER BY r.id DESC LIMIT ?", ...kept.params, limit).map(runRow(new NamedSessions(this.reader.store))));
  }

  /** The done tasks, each with when it was last marked done, null when no event tells. */
  closings(repo: string | undefined): Row[] {
    const read = narrowed(repo, `SELECT t.id, t.issue_id, t.title, ${CLOSED_AT_SQL} AS at FROM tasks t`, TASK_IN_REPO, ["t.state = ?"], "");
    return this.reader.all(read.sql, ...(repo === undefined ? [JSON.stringify(DONE_NAMES), DONE] : [repo, JSON.stringify(DONE_NAMES), DONE]));
  }

  /** The done ones of the tasks given, as closings reads them. */
  closingsOf(tasks: Row[]): Row[] {
    return this.reader.all(`SELECT t.id, t.issue_id, t.title, ${CLOSED_AT_SQL} AS at FROM tasks t WHERE t.state = ? AND t.id IN (SELECT value FROM json_each(?))`, JSON.stringify(DONE_NAMES), DONE, JSON.stringify(tasks.map((task) => task.id)));
  }
}

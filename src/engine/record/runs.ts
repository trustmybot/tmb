// Agent runs and check runs: what ran, when, and how it ended.
import { type Amount, storedAmountOf } from "./amounts.ts";
import type { PriceRepository } from "./prices.ts";
import { type Actor, ROLES, type RoleName, sessionOfActor } from "./actor.ts";
import { version } from "../platform/index.ts";
import { type EventLog, actorOf, nowIso } from "./event-log.ts";
import { installedAgentOf } from "./extensions.ts";
import { type StopCause, type UsageSource, ValueError } from "./values.ts";

/**
 * The tokens of one model used on one UTC day under one set of conditions a price depends on. `tier`
 * and `region` use the price file's words (docs/contributing/PRICE_LIST.md): a null tier is one the host
 * did not say, a null region the vendor's default. The whole prompt of each request was over
 * `promptOver` and up to `promptUpTo` tokens: null is no bound, and both null is not known.
 * `cacheWrites` holds the written tokens by lifetime, `5m` or `1h`; any it leaves out are of an unknown one.
 */
export type UsagePart = {
  /** The earliest use in the part; its UTC day is the part's. */
  firstUsedAt: string;
  tier: string | null;
  region: string | null;
  promptOver: number | null;
  promptUpTo: number | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheWrites?: Record<string, number>;
};
/** Tokens one model used in a run, as the host reported them (trustmybot/tmb#133); what they cost is a run's or session's Amount. Its parts add up to its four totals; none means the usage is not split. */
export type ModelUsage = { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; firstUsedAt?: string; lastUsedAt?: string; parts?: UsagePart[] };
const USAGE_COUNTS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;
/** The flat cost the plugin migration wrote, by the ModelUsage count each key holds. */
const FLAT_COUNTS = { tokens_in: "inputTokens", tokens_out: "outputTokens", cache_read_tokens: "cacheReadTokens", cache_creation_tokens: "cacheWriteTokens" } as const;

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function usageTimes(value: Record<string, unknown>): { firstUsedAt?: string; lastUsedAt?: string } {
  return {
    ...(typeof value.firstUsedAt === "string" ? { firstUsedAt: value.firstUsedAt } : {}),
    ...(typeof value.lastUsedAt === "string" ? { lastUsedAt: value.lastUsedAt } : {}),
  };
}

const isTokens = (value: unknown): value is number => isCount(value) && value >= 0;
const isTextOrNull = (value: unknown): value is string | null => value === null || typeof value === "string";
const isLimit = (value: unknown): value is number | null => value === null || isTokens(value);

function cacheWritesOf(value: unknown, written: number): Record<string, number> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const lifetimes = Object.entries(value);
  if (!lifetimes.every(([, tokens]) => isTokens(tokens)) || lifetimes.reduce((sum, [, tokens]) => sum + tokens, 0) > written) return null;
  return Object.fromEntries(lifetimes);
}

function usagePartOf(value: unknown): UsagePart | null {
  if (typeof value !== "object" || value === null) return null;
  const { firstUsedAt, tier, region, promptOver, promptUpTo, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, cacheWrites } = value as Record<string, unknown>;
  if (typeof firstUsedAt !== "string" || !Number.isFinite(Date.parse(firstUsedAt)) || !isTextOrNull(tier) || !isTextOrNull(region) || !isLimit(promptOver) || !isLimit(promptUpTo)) return null;
  if (!isTokens(inputTokens) || !isTokens(outputTokens) || !isTokens(cacheReadTokens) || !isTokens(cacheWriteTokens)) return null;
  const part: UsagePart = { firstUsedAt, tier, region, promptOver, promptUpTo, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens };
  if (cacheWrites === undefined) return part;
  const lifetimes = cacheWritesOf(cacheWrites, cacheWriteTokens);
  return lifetimes === null ? null : { ...part, cacheWrites: lifetimes };
}

/** A stored model's parts, or none when one is malformed or they do not add up to its totals: the usage is then not split. */
function usagePartsOf(entry: Record<string, unknown>): { parts?: UsagePart[] } {
  if (!Array.isArray(entry.parts) || entry.parts.length === 0) return {};
  const parts = entry.parts.map(usagePartOf).filter((part) => part !== null);
  const addUp = USAGE_COUNTS.every((key) => parts.reduce((sum, part) => sum + part[key], 0) === entry[key]);
  return parts.length === entry.parts.length && addUp ? { parts } : {};
}

/**
 * A stored run or session cost, as its JSON text or parsed, read as tokens per model: the v25 shape,
 * one ModelUsage per model, or the flat shape the plugin migration wrote, `{tokens_in, tokens_out,
 * cache_read_tokens, cache_creation_tokens, model?}`, as one model's usage with a missing count as 0.
 * Null for null, for a flat cost with no token count, and for any other shape.
 */
export function runCostOf(value: unknown): ModelUsage[] | null {
  let cost = value;
  if (typeof cost === "string") {
    try {
      cost = JSON.parse(cost);
    } catch {
      return null;
    }
  }
  if (Array.isArray(cost)) {
    const valid = cost.every((entry) => typeof entry === "object" && entry !== null && typeof entry.model === "string" && USAGE_COUNTS.every((key) => isCount(entry[key])));
    return valid ? cost.map((entry) => ({ model: entry.model, inputTokens: entry.inputTokens, outputTokens: entry.outputTokens, cacheReadTokens: entry.cacheReadTokens, cacheWriteTokens: entry.cacheWriteTokens, ...usageTimes(entry), ...usagePartsOf(entry) })) : null;
  }
  if (typeof cost !== "object" || cost === null) return null;
  const flat = cost as Record<string, unknown>;
  if (!Object.keys(FLAT_COUNTS).some((key) => isCount(flat[key]))) return null;
  const usage: ModelUsage = { model: typeof flat.model === "string" && flat.model.trim() !== "" ? flat.model : "unknown", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  for (const [key, count] of Object.entries(FLAT_COUNTS)) {
    const held = flat[key];
    if (isCount(held)) usage[count] = held;
  }
  return [usage];
}
/** One tool's use in a run: how many calls, and the characters its results held in all (trustmybot/tmb#256). */
export type ToolUse = { calls: number; resultChars: number };
/** What a run's stop says of its usage: where its tokens came from, and its tool calls when the host's transcript gave them. */
export type RunUsage = { usageSource: UsageSource; toolCalls?: number | null; tools?: Record<string, ToolUse> | null };
/** The event data key that names the host's subagent whose stop ended a run (trustmybot/tmb#736). */
const HOST_AGENT_ID = "host_agent_id";
/** The event data key that marks a subagent named on a run by its start's bind (bindRunAgent), not by a stop. */
const BOUND_AT_START = "bound_at_start";

/** The one outcome a stop cause goes with: a run that did not finish (team's STOPPED). */
const STOPPED_OUTCOME = "stopped";
export type Run = {
  id: string;
  taskId: string | null;
  /** The feature branch a branch review's run reviewed; a worker's run reads its feature through its task. */
  featureId: string | null;
  /** A role tmb ships, or one the project created (trustmybot/tmb#437). */
  role: RoleName;
  sessionId: string | null;
  startedAt: string;
  endedAt: string | null;
  outcome: string | null;
  /** One entry per model, or null when the host gave none. */
  cost: ModelUsage[] | null;
  /** What `cost` comes to at the vendors' list prices, an estimate; null when not measured, or not priced yet. */
  amount: Amount | null;
  /** The host the run ran on; null on a run older than schema v25 (trustmybot/tmb#256). */
  host: string | null;
  /** The effort the host ran it at, when the host said. */
  effort: string | null;
  /** The stopped run of the same role and task, or feature branch, that this one resumes. */
  resumedFrom: string | null;
  /** Why a stopped run stopped, when tmb knows; never set on a finished run. */
  stopCause: StopCause | null;
  stopDetail: string | null;
  usageSource: UsageSource | null;
  toolCalls: number | null;
  tools: Record<string, ToolUse> | null;
  /** The model it ran on: the one its stop's transcript shows did most of its work, else the one its host named at its start; null when the host gave neither (trustmybot/tmb#411). */
  model: string | null;
  /** The model its host was asked to run it on, as its start named it, often an alias such as `sonnet`; null when the start named none, and on a run from before version 41. */
  requestedModel: string | null;
  /** The name of the configured agent that ran it, as its host named it at its start; null when the host gave none (trustmybot/tmb#411). */
  runner: string | null;
  /** The installed agent extension its runner names, when it opened; null for a shipped role (trustmybot/tmb#468). */
  extensionId: string | null;
  /** The tmb that served it, when the record has it (trustmybot/tmb#406). */
  tmbVersion: string | null;
  createdBy: Actor;
};
/** A run's end. A stop cause goes only with the stopped outcome; usage comes from the stop that carried it. */
/**
 * A run's end; its `model`, when given, is the one its transcript resolved, and replaces the start's (trustmybot/tmb#411). `hostAgentId`
 * is the host's own id for the subagent whose stop ended it, kept in the end's event data so a resumed
 * subagent finds its run again (trustmybot/tmb#736).
 */
export type RunEnd = { endedAt?: string; outcome?: string | null; cost?: ModelUsage[] | null; stopCause?: StopCause; stopDetail?: string; usage?: RunUsage; model?: string | null; effort?: string | null; hostAgentId?: string };
export type CheckRun = {
  id: string;
  taskId: string;
  commitSha: string;
  startedAt: string;
  endedAt: string | null;
  result: string | null;
  commands: unknown[];
  createdBy: Actor;
};
export type CheckRunEnd = { endedAt?: string; result: string; commands: unknown[] };

/**
 * Which runs a list holds: ended ones; running ones, with no end and a task that is still open or
 * no task; or stale ones, every run with no end, the ones a session start and tmb doctor name.
 */
export const RUN_STATES = ["running", "ended", "stale"] as const;
export type RunState = (typeof RUN_STATES)[number];
export const RUN_PAGE_DEFAULT = 50;
export const RUN_PAGE_MAX = 200;
export type RunFilter = { state?: RunState; taskId?: string; role?: string; limit: number; offset: number };
/** One page of runs, newest first, and how many the filter matches in all. */
export type RunPage = { runs: Run[]; total: number };

/**
 * A run that never ended: a start and no end. Still running or stuck; the record cannot tell which.
 * The one rule a session start, tmb doctor and the run list's stale filter read.
 */
const UNENDED = "runs.ended_at IS NULL";
export type NewRun = {
  id?: string;
  taskId?: string | null;
  /** A shipped agent role, or a role the project created that is active; appendRun refuses any other (trustmybot/tmb#437). */
  role: RoleName;
  startedAt?: string;
  endedAt?: string | null;
  outcome?: string | null;
  cost?: ModelUsage[] | Record<string, unknown> | null;
  featureId?: string | null;
  /** The host it runs on; the agent actor's host when not given. */
  host?: string | null;
  effort?: string | null;
  /** The run it resumes; when not given, the latest earlier run of its role on its task, or feature branch, if that one stopped. */
  resumedFrom?: string | null;
  /** The model its host runs it on, when the host names it at the start (trustmybot/tmb#411). */
  model?: string | null;
  /** The name of the configured agent its host starts for it (trustmybot/tmb#411). */
  runner?: string | null;
  reviewTaskIds?: readonly string[];
};
export type NewCheckRun = {
  id?: string;
  taskId: string;
  commitSha: string;
  startedAt?: string;
  endedAt?: string | null;
  result?: string | null;
  commands?: unknown[];
};

type RunRow = {
  id: string;
  session_id: string | null;
  task_id: string | null;
  feature_id: string | null;
  role: RoleName;
  started_at: string;
  ended_at: string | null;
  outcome: string | null;
  cost: string | null;
  amount: string | null;
  host: string | null;
  effort: string | null;
  resumed_from: string | null;
  stop_cause: StopCause | null;
  stop_detail: string | null;
  usage_source: UsageSource | null;
  tool_calls: number | null;
  tools: string | null;
  model: string | null;
  requested_model: string | null;
  runner: string | null;
  extension_id: string | null;
  tmb_version: string | null;
  created_by: string;
};
type CheckRunRow = {
  id: string;
  task_id: string;
  commit_sha: string;
  started_at: string;
  ended_at: string | null;
  result: string | null;
  commands: string;
  created_by: string;
};

function toRun(row: RunRow): Run {
  return {
    id: row.id,
    sessionId: row.session_id,
    taskId: row.task_id,
    featureId: row.feature_id,
    role: row.role,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    outcome: row.outcome,
    cost: row.cost === null ? null : (runCostOf(row.cost) as ModelUsage[]),
    amount: storedAmountOf(row.amount),
    host: row.host,
    effort: row.effort,
    resumedFrom: row.resumed_from,
    stopCause: row.stop_cause,
    stopDetail: row.stop_detail,
    usageSource: row.usage_source,
    toolCalls: row.tool_calls,
    tools: row.tools === null ? null : (JSON.parse(row.tools) as Record<string, ToolUse>),
    model: row.model,
    requestedModel: row.requested_model ?? null,
    runner: row.runner,
    extensionId: row.extension_id,
    tmbVersion: row.tmb_version ?? null,
    createdBy: actorOf(row.created_by),
  };
}

/** The event data a run's usage sets; a tool count the stop did not carry is left out, not cleared. */
function usageData(usage: RunUsage): Record<string, unknown> {
  return {
    usage_source: usage.usageSource,
    ...(usage.toolCalls === undefined || usage.toolCalls === null ? {} : { tool_calls: usage.toolCalls }),
    ...(usage.tools === undefined || usage.tools === null ? {} : { tools: usage.tools }),
  };
}

/** Refuses a run's model or runner that is given and not a non-blank text (trustmybot/tmb#411). */
function assertName(what: "model" | "runner", value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== "string" || value.trim() === "") throw new ValueError(`a run's ${what} must be a non-blank text or null, got ${JSON.stringify(value)}`);
}

function toCheckRun(row: CheckRunRow): CheckRun {
  return {
    id: row.id,
    taskId: row.task_id,
    commitSha: row.commit_sha,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    result: row.result,
    commands: JSON.parse(row.commands) as unknown[],
    createdBy: actorOf(row.created_by),
  };
}

/** The event data that sets a run's model: none when no model is given, so a run with no transcript evidence keeps the one its start named. */
function modelData(model: string | null | undefined): { model?: string } {
  return model === undefined || model === null ? {} : { model };
}

export class RunRepository {
  constructor(private readonly log: EventLog, private readonly prices: PriceRepository) {}

  /** The event data a measured cost sets, its amount with it. Read under the lock the event is written in, so a price copied meanwhile is not missed. */
  private costData(cost: NonNullable<NewRun["cost"]>): Record<string, unknown> {
    return { cost, amount: this.prices.amountFor(cost) };
  }

  /**
   * Opens a run; it names the session its starter acted in, when there is one (trustmybot/tmb#63), the
   * tmb that serves it (trustmybot/tmb#406), its host and effort, the stopped run it resumes (trustmybot/tmb#256),
   * and the configured agent and model its host named (trustmybot/tmb#411), with the installed agent
   * extension that agent is (trustmybot/tmb#468).
   */
  appendRun(actor: Actor, run: NewRun): string {
    this.assertRunRole(run.role);
    assertName("model", run.model);
    assertName("runner", run.runner);
    const session = sessionOfActor(actor);
    // A created agent's host agent name is its extension's name; a shipped role's runner names none (trustmybot/tmb#468).
    const extensionId = installedAgentOf(this.log, run.runner);
    const host = run.host ?? (actor.kind === "agent" ? actor.host : null);
    const resumedFrom = run.resumedFrom === undefined ? this.stoppedRunBefore(run.role, run.taskId ?? null, run.featureId ?? null) : run.resumedFrom;
    return this.log.transaction(() => this.log.create(actor, "run", {
      ...(host === null ? {} : { host }),
      ...(run.effort === undefined || run.effort === null ? {} : { effort: run.effort }),
      ...(run.model === undefined || run.model === null ? {} : { model: run.model, requested_model: run.model }),
      ...(run.runner === undefined || run.runner === null ? {} : { runner: run.runner }),
      ...(extensionId === null ? {} : { extension_id: extensionId }),
      ...(resumedFrom === null ? {} : { resumed_from: resumedFrom }),
      ...(session === null ? {} : { session_id: session }),
      task_id: run.taskId ?? null,
      ...(run.reviewTaskIds === undefined ? {} : { review_task_ids: run.reviewTaskIds }),
      role: run.role,
      started_at: run.startedAt ?? nowIso(),
      ended_at: run.endedAt ?? null,
      outcome: run.outcome ?? null,
      ...(run.cost === undefined || run.cost === null ? { cost: null } : this.costData(run.cost)),
      feature_id: run.featureId ?? null,
      tmb_version: version,
    }, run.id));
  }

  /** Refuses a run's role that is neither a shipped agent role nor an active role the project created (trustmybot/tmb#437). */
  private assertRunRole(role: unknown): void {
    if (typeof role === "string" && (ROLES as readonly string[]).includes(role)) return;
    const created = typeof role === "string" && this.log.db.query("SELECT 1 FROM roles WHERE name = ? AND state = 'active' LIMIT 1").get(role) !== null;
    if (!created) {
      throw new ValueError(`a run's role must be one tmb ships (${ROLES.join(", ")}) or an active role the project created, got ${JSON.stringify(role)}; create the role with team_role_create first`);
    }
  }

  /**
   * The run a new run of `role` resumes: the latest earlier run of that role on the task, or on the
   * feature branch for a run with no task, when it ended stopped. Null when there is none, or it
   * finished or is still open.
   */
  private stoppedRunBefore(role: string, taskId: string | null, featureId: string | null): string | null {
    const latest = (
      taskId !== null
        ? this.log.db.query("SELECT id, ended_at, outcome FROM runs WHERE role = ? AND task_id = ? ORDER BY id DESC LIMIT 1").get(role, taskId)
        : featureId !== null
          ? this.log.db.query("SELECT id, ended_at, outcome FROM runs WHERE role = ? AND task_id IS NULL AND feature_id = ? ORDER BY id DESC LIMIT 1").get(role, featureId)
          : null
    ) as { id: string; ended_at: string | null; outcome: string | null } | null;
    return latest !== null && latest.ended_at !== null && latest.outcome === STOPPED_OUTCOME ? latest.id : null;
  }

  /**
   * Ends a run. A stop cause on any outcome but stopped is refused: a finished run did not stop
   * (trustmybot/tmb#256). A model, when given, replaces the one the start named; the start's stays in `requested_model` (trustmybot/tmb#411).
   */
  endRun(actor: Actor, id: string, end: RunEnd = {}): void {
    assertName("model", end.model);
    const outcome = end.outcome ?? null;
    if (end.stopCause !== undefined && outcome !== STOPPED_OUTCOME) {
      throw new ValueError(`a run's stop cause goes only with the ${STOPPED_OUTCOME} outcome; run ${id} ends ${outcome === null ? "with no outcome" : outcome}, so it takes no stop cause ${JSON.stringify(end.stopCause)}`);
    }
    this.log.transaction(() => this.log.update(actor, "run", id, {
      ended_at: end.endedAt ?? nowIso(),
      outcome,
      ...(end.cost === undefined || end.cost === null ? {} : this.costData(end.cost)),
      ...(end.stopCause === undefined ? {} : { stop_cause: end.stopCause }),
      ...(end.stopDetail === undefined || end.stopCause === undefined ? {} : { stop_detail: end.stopDetail }),
      ...(end.usage === undefined ? {} : usageData(end.usage)),
      ...modelData(end.model),
      ...(end.effort === undefined || end.effort === null ? {} : { effort: end.effort }),
      ...(end.hostAgentId === undefined ? {} : { [HOST_AGENT_ID]: end.hostAgentId }),
    }));
  }

  /**
   * The run of `role` that the subagent `hostAgentId` of `host` last ended by its stop, while that stop
   * is still the run's end (trustmybot/tmb#736): null when no stop of that subagent ended a run of the
   * role, or the run has been reopened since. A run ended any other way, such as a failed start, a
   * newer start or its task's end, names no subagent, so it is never found here.
   */
  agentStoppedRun(role: RoleName, host: string, hostAgentId: string): Run | null {
    const row = this.log.db
      .query(
        `SELECT runs.* FROM runs WHERE role = ? AND ended_at IS NOT NULL AND id IN (
           SELECT record_id FROM events WHERE record_kind = 'run' AND type = 'updated' AND actor_host = ? AND json_extract(data, '$.${HOST_AGENT_ID}') = ?
         ) ORDER BY id DESC LIMIT 1`,
      )
      .get(role, host, hostAgentId) as RunRow | null;
    if (row === null) return null;
    // The run's latest end must be that subagent's stop: an end after a reopen may be another's.
    const lastEnd = this.log.history(row.id).findLast((event) => "ended_at" in event.data && event.data.ended_at !== null);
    return lastEnd?.data[HOST_AGENT_ID] === hostAgentId ? toRun(row) : null;
  }

  /**
   * The newest run of `role` that names the subagent `hostAgentId` of `host`, open or ended: one its start
   * was bound to (bindRunAgent) or its stop ended. Null when no run names it.
   */
  agentRun(role: RoleName, host: string, hostAgentId: string): Run | null {
    const row = this.log.db
      .query(
        `SELECT runs.* FROM runs WHERE role = ? AND id IN (
           SELECT record_id FROM events WHERE record_kind = 'run' AND type = 'updated' AND actor_host = ? AND json_extract(data, '$.${HOST_AGENT_ID}') = ?
         ) ORDER BY id DESC LIMIT 1`,
      )
      .get(role, host, hostAgentId) as RunRow | null;
    return row === null ? null : toRun(row);
  }

  /**
   * The newest run of `role` that a start of the subagent `hostAgentId` of `host` was bound to
   * (bindRunAgent), open or ended. A run only a stop named, as on a host that raises no binding start, is never it:
   * such a stop's later resume keeps the stop rules it had. Null when no start was bound to a run.
   */
  boundAgentRun(role: RoleName, host: string, hostAgentId: string): Run | null {
    const row = this.log.db
      .query(
        `SELECT runs.* FROM runs WHERE role = ? AND id IN (
           SELECT record_id FROM events WHERE record_kind = 'run' AND type = 'updated' AND actor_host = ?
             AND json_extract(data, '$.${HOST_AGENT_ID}') = ? AND json_extract(data, '$.${BOUND_AT_START}') = 1
         ) ORDER BY id DESC LIMIT 1`,
      )
      .get(role, host, hostAgentId) as RunRow | null;
    return row === null ? null : toRun(row);
  }

  /** The subagent named by a start binding on this run, if any. */
  boundAgentId(id: string): string | null {
    const row = this.log.db.query(
      `SELECT json_extract(data, '$.${HOST_AGENT_ID}') AS agent FROM events
       WHERE record_kind = 'run' AND record_id = ? AND type = 'updated'
         AND json_extract(data, '$.${BOUND_AT_START}') = 1 ORDER BY rowid DESC LIMIT 1`,
    ).get(id) as { agent: string | null } | null;
    return row?.agent ?? null;
  }

  /**
   * The newest open run of `role` that session `sessionId` started on `host` and that names no subagent
   * yet: the run a subagent of that role starting in that session is bound to. Null when there is none.
   */
  unboundOpenRun(role: RoleName, host: string, sessionId: string): Run | null {
    const row = this.log.db
      .query(
        `SELECT runs.* FROM runs WHERE role = ? AND ended_at IS NULL AND session_id = ?
           AND json_extract(created_by, '$.kind') = 'agent' AND json_extract(created_by, '$.host') = ?
           AND id NOT IN (SELECT record_id FROM events WHERE record_kind = 'run' AND json_extract(data, '$.${HOST_AGENT_ID}') IS NOT NULL)
         ORDER BY id DESC LIMIT 1`,
      )
      .get(role, sessionId, host) as RunRow | null;
    return row === null ? null : toRun(row);
  }

  /**
   * Names on an open run the host's subagent that runs it, when its start comes after the spawn that
   * opened the run, so its stop ends that run among several open ones.
   */
  bindRunAgent(actor: Actor, id: string, hostAgentId: string): void {
    // An update must set a column; the run is open, so its end stays none.
    this.log.update(actor, "run", id, { ended_at: null, [HOST_AGENT_ID]: hostAgentId, [BOUND_AT_START]: true });
  }

  /** True when a run of the same role started after `run` and names the same task and feature branch: a newer start superseded it. */
  hasLaterRun(run: Run): boolean {
    return this.log.db.query("SELECT 1 FROM runs WHERE role = ? AND id > ? AND task_id IS ? AND feature_id IS ? LIMIT 1").get(run.role, run.id, run.taskId, run.featureId) !== null;
  }

  /**
   * Opens again a run a subagent's stop ended, when the host resumes that subagent (trustmybot/tmb#736):
   * it is running again, with no end or outcome. A stop sets no stop cause, so there is none to clear.
   * Its cost and usage so far stay until the next stop, whose whole-transcript reading replaces them. The reopen is an event of the run
   * that names the subagent.
   */
  reopenRun(actor: Actor, id: string, hostAgentId: string): void {
    this.log.update(actor, "run", id, { ended_at: null, outcome: null, reopened_for: hostAgentId });
  }



  /** Links a branch review's run to the feature branch it reviewed. */
  setRunFeature(actor: Actor, id: string, featureId: string): void {
    this.log.update(actor, "run", id, { feature_id: featureId });
  }

  getRun(id: string): Run | null {
    const row = this.log.db.query("SELECT * FROM runs WHERE id = ?").get(id) as RunRow | null;
    return row ? toRun(row) : null;
  }

  /** Runs of a role that have a start and no end, oldest first; only those of `taskId` when given. */
  openRuns(role: RoleName, taskId?: string): Run[] {
    const rows = (
      taskId === undefined
        ? this.log.db.query("SELECT * FROM runs WHERE role = ? AND ended_at IS NULL ORDER BY id").all(role)
        : this.log.db.query("SELECT * FROM runs WHERE role = ? AND ended_at IS NULL AND task_id = ? ORDER BY id").all(role, taskId)
    ) as RunRow[];
    return rows.map(toRun);
  }

  /**
   * The one run of `role` that session `sessionId` started and that has not ended; null when it
   * started none or several, as nothing tells several apart (trustmybot/tmb#406).
   */
  openSessionRun(role: string, sessionId: string): string | null {
    const rows = this.log.db.query("SELECT id FROM runs WHERE role = ? AND session_id = ? AND ended_at IS NULL LIMIT 2").all(role, sessionId) as { id: string }[];
    return rows.length === 1 ? rows[0]!.id : null;
  }

  /** Runs of a role that ended at or after `since`, an ISO time, oldest first. */
  runsEndedSince(role: RoleName, since: string): Run[] {
    return (this.log.db.query("SELECT * FROM runs WHERE role = ? AND ended_at IS NOT NULL AND ended_at >= ? ORDER BY id").all(role, since) as RunRow[]).map(toRun);
  }

  /**
   * The newest run of a role an agent on `host` started, by start time, within the given task,
   * session and feature when specified. Null when that host started none matching.
   */
  latestHostRun(role: RoleName, host: string, taskId?: string, sessionId?: string, featureId?: string): Run | null {
    const where = ["role = ?", "json_extract(created_by, '$.kind') = 'agent'", "json_extract(created_by, '$.host') = ?"];
    const parameters = [role, host];
    for (const [column, value] of [["task_id", taskId], ["session_id", sessionId], ["feature_id", featureId]] as const) {
      if (value !== undefined) {
        where.push(`${column} = ?`);
        parameters.push(value);
      }
    }
    const row = this.log.db.query(`SELECT * FROM runs WHERE ${where.join(" AND ")} ORDER BY started_at DESC, id DESC LIMIT 1`).get(...parameters) as RunRow | null;
    return row ? toRun(row) : null;
  }

  /**
   * Writes a cost and its amount onto a run, ended or not, with the usage its stop carried; its end and outcome stay
   * as they are (trustmybot/tmb#133). A model, when given, replaces the one the start named (trustmybot/tmb#411).
   */
  setRunCost(actor: Actor, id: string, cost: ModelUsage[], usage?: RunUsage, model?: string | null, hostAgentId?: string): void {
    assertName("model", model);
    this.log.transaction(() => this.log.update(actor, "run", id, { ...this.costData(cost), ...(usage === undefined ? {} : usageData(usage)), ...modelData(model), ...(hostAgentId === undefined ? {} : { [HOST_AGENT_ID]: hostAgentId }) }));
  }

  /** Runs of any role that have a start and no end, oldest first: what is stuck, or still running. */
  unendedRuns(): Run[] {
    return (this.log.db.query(`SELECT * FROM runs WHERE ${UNENDED} ORDER BY id`).all() as RunRow[]).map(toRun);
  }

  /** One page of runs, newest first, filtered by state, task and role. */
  pageRuns(filter: RunFilter): RunPage {
    const where: string[] = [];
    const parameters: (string | number)[] = [];
    if (filter.state === "ended") where.push(`NOT (${UNENDED})`);
    else if (filter.state === "stale") where.push(UNENDED);
    else if (filter.state === "running") where.push(`${UNENDED} AND (runs.task_id IS NULL OR runs.task_id IN (SELECT id FROM tasks WHERE state = 'in_progress'))`);
    if (filter.taskId !== undefined) {
      where.push("runs.task_id = ?");
      parameters.push(filter.taskId);
    }
    if (filter.role !== undefined) {
      where.push("runs.role = ?");
      parameters.push(filter.role);
    }
    const clause = where.length === 0 ? "" : `WHERE ${where.map((part) => `(${part})`).join(" AND ")}`;
    const { n } = this.log.db.query(`SELECT count(*) AS n FROM runs ${clause}`).get(...parameters) as { n: number };
    const rows = this.log.db.query(`SELECT * FROM runs ${clause} ORDER BY runs.id DESC LIMIT ? OFFSET ?`).all(...parameters, filter.limit, filter.offset) as RunRow[];
    return { runs: rows.map(toRun), total: n };
  }

  /** Every run on a task, of any role, oldest first. */
  listTaskRuns(taskId: string): Run[] {
    return (this.log.db.query("SELECT * FROM runs WHERE task_id = ? ORDER BY id").all(taskId) as RunRow[]).map(toRun);
  }

  /** How many runs ended, and how many of those carry no cost (trustmybot/tmb#257). */
  runCostCounts(): { ended: number; withoutCost: number } {
    const row = this.log.db.query("SELECT count(*) AS ended, coalesce(sum(cost IS NULL), 0) AS without FROM runs WHERE ended_at IS NOT NULL").get() as { ended: number; without: number };
    return { ended: row.ended, withoutCost: row.without };
  }

  /** The tasks any agent run names. */
  tasksWithRuns(): Set<string> {
    const rows = this.log.db.query("SELECT DISTINCT task_id FROM runs WHERE task_id IS NOT NULL").all() as { task_id: string }[];
    return new Set(rows.map((row) => row.task_id));
  }

  appendCheckRun(actor: Actor, check: NewCheckRun): string {
    return this.log.create(actor, "check_run", {
      task_id: check.taskId,
      commit_sha: check.commitSha,
      started_at: check.startedAt ?? nowIso(),
      ended_at: check.endedAt ?? null,
      result: check.result ?? null,
      commands: check.commands ?? [],
    }, check.id);
  }

  endCheckRun(actor: Actor, id: string, end: CheckRunEnd): void {
    this.log.update(actor, "check_run", id, {
      ended_at: end.endedAt ?? nowIso(),
      result: end.result,
      commands: end.commands,
    });
  }

  /** A task's check runs, oldest first. */
  listCheckRuns(taskId: string): CheckRun[] {
    const rows = this.log.db.query("SELECT * FROM check_runs WHERE task_id = ? ORDER BY id").all(taskId) as CheckRunRow[];
    return rows.map(toCheckRun);
  }

  /** Check runs that have a start and no end, oldest first. */
  unendedCheckRuns(): CheckRun[] {
    return (this.log.db.query("SELECT * FROM check_runs WHERE ended_at IS NULL ORDER BY id").all() as CheckRunRow[]).map(toCheckRun);
  }
}

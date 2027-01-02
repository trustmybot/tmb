// Agent runs and check runs: what ran, when, and how it ended.
import { type Amount, amountSourceOf, type ListPriceSource } from "./amounts.ts";
import type { Measure, ModelRequestRepository } from "./model-requests.ts";
import { gateEventField } from "./audit.ts";
import { type Actor, PLANNER_ROLE, ROLES, type RoleName, sessionOfActor } from "./actor.ts";
import { sessionsOfPlanner } from "./conversations.ts";
import { type ProcessMark, version } from "../platform/index.ts";
import { type EventLog, actorOf, nowIso } from "./event-log.ts";
import { type UsualDuration, usualDurationOf, windowStart } from "./run-durations.ts";
import { HOST_AGENT_ID } from "./run-agents.ts";
import type { MissingCounts, RequestReading, UsageRecorder } from "./usage-recorder.ts";
import { type HostProcess, type HostReport, type HostRunReading, type HostToolCounts, type SourcedVendorCost, vendorReportedCostOf } from "./host-report.ts";
import { addedUsage, mainModelOf, type ModelUsage, type ToolUse } from "./usage.ts";
import { type Billing, type EffortSource, type StopCause, type UsageSource, ValueError } from "./values.ts";

/** What a run's stop says of its usage: where its tokens came from, and its tool calls when the host's transcript gave them. */
export type RunUsage = { usageSource: UsageSource; toolCalls?: number | null; tools?: Record<string, ToolUse> | null };
/** The event data key that marks a subagent named on a run by a bind at its start or its call (bindRunAgent), not by a stop. */
const BOUND_AT_START = "bound_at_start";
/** The event data key beside BOUND_AT_START that says a call of the subagent made the bind, and how: one of CALL_BINDS. */
const BOUND_BY_CALL = "bound_by_call";
/**
 * `first_call`: the subagent's first call that named a task with a run, which is its own unless its start prompt says otherwise.
 * `opened`: the run was opened for the subagent when it named the task.
 */
export type CallBind = "first_call" | "opened";
/** The event data key that names the subagent a run turned out not to be of, which ends the run's naming of it. */
const RELEASED_AGENT = "released_agent";
/** SQL for the events that name a subagent on a run, but those before that subagent was released from it. */
const NAMING_EVENTS = `(SELECT named.* FROM events AS named WHERE named.record_kind = 'run' AND named.type = 'updated' AND json_extract(named.data, '$.${HOST_AGENT_ID}') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM events AS freed WHERE freed.record_id = named.record_id AND freed.id > named.id
    AND json_extract(freed.data, '$.${RELEASED_AGENT}') = json_extract(named.data, '$.${HOST_AGENT_ID}')))`;
/** The event data key that names the subagent a host resumed, on the event that reopened its run. */
const REOPENED_FOR = "reopened_for";
/** The event data key that names the start by tmb of the host whose main session a run is bound to (trustmybot/tmb#802). */
const START_ID = "start_id";
const SPAWN_NAME = "spawn_name";
/** The event data key beside START_ID that keeps how tmb started that host, for a start that continues the conversation (trustmybot/tmb#1167). */
const START_OPTIONS = "start_options";
/** The event data key that names the processes of the start that runs a run: `tmb role start` and its host. */
const START_PROCESSES = "start_processes";

/**
 * How `tmb role start` ran a role, beyond what the run's own columns say: the model, effort and local server its host's command was
 * built with, that the user's API key pays with the most it may spend, the provider that key is for when it is not the host's own vendor, with the company and quantization
 * asked of it, and the review picked for a reviewer. Never the key.
 */
export type StartOptions = { readonly model?: string; readonly effort?: string; readonly server?: string; readonly billing?: "api"; readonly maxUsd?: number; readonly provider?: "openrouter"; readonly servedBy?: string; readonly quantization?: string; readonly review?: string };

/**
 * The runs a row of `sessions` claimed: runs of its role, bound at their start to the session's own host id
 * in place of a subagent's (trustmybot/tmb#802). A planner's session claims none.
 */
export const CLAIMED_RUN_IDS = `SELECT runs.id FROM runs JOIN events ON events.record_id = runs.id
  WHERE runs.session_id = sessions.id AND runs.role = sessions.role AND sessions.role <> '${PLANNER_ROLE}' AND events.type = 'updated'
    AND json_extract(events.data, '$.${BOUND_AT_START}') = 1 AND json_extract(events.data, '$.${HOST_AGENT_ID}') = sessions.host_session_id`;

/** The outcome of a run that did what it was started for (team's FINISHED). */
const FINISHED_OUTCOME = "finished";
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
  /** The tokens of its requests, those of the agents started inside it included: one entry per model, none when its reading gave the record no request of its own, and null when the host gave no reading. */
  cost: ModelUsage[] | null;
  /** What `cost` comes to at the vendors' list prices held now; null when not measured. */
  amount: Amount | null;
  /** `computed` when the run was billed by the token, else `estimate`; null when `amount` holds no figure (trustmybot/tmb#949). */
  amountSource: ListPriceSource | null;
  /** The cost its host reported itself, apart from `amount`; null when it reported none. */
  vendorReportedCost: SourcedVendorCost | null;
  /** The host the run ran on; null on a run older than schema v25 (trustmybot/tmb#256). */
  host: string | null;
  /** The effort its host's transcript says it ran at; until that is known, the one its start asked for. */
  effort: string | null;
  /** Where `effort` came from; null exactly when `effort` is. */
  effortSource: EffortSource | null;
  /** The run this one resumes: a stopped one of the same role and task, or feature branch, or the last run of its subagent, on another task or on this one before it was put back in progress. */
  resumedFrom: string | null;
  /** Why a stopped run stopped, when tmb knows; never set on a finished run. */
  stopCause: StopCause | null;
  stopDetail: string | null;
  usageSource: UsageSource | null;
  toolCalls: number | null;
  tools: Record<string, ToolUse> | null;
  /** The model it ran on, exactly as its host reported it, such as the one its stop's transcript shows did most of its work; null until the host reports one (trustmybot/tmb#834). */
  model: string | null;
  /** The model its host was asked to run it on, as its start named it, often an alias such as `sonnet`; null when the start named none, and on a run from before version 41 whose model was no short name the upgrade to version 48 moved here. */
  requestedModel: string | null;
  /** The name of the configured agent that ran it, as its host named it at its start; null when the host gave none (trustmybot/tmb#411). */
  runner: string | null;
  /** How it was billed: as its host's own session file says, else as `startBilling` in src/engine/team/start-billing.ts gave it when it started; null for unknown (trustmybot/tmb#838). */
  billing: Billing | null;
  /** The provider that served its model, in its host's own word; null when the host names none (trustmybot/tmb#838). */
  provider: string | null;
  /** How many agents may have been started inside it whose requests the record does not hold, per cause; null when none is known to be missing. */
  missingRequests: MissingCounts | null;
  /** The tmb that served it, when the record has it (trustmybot/tmb#406). */
  tmbVersion: string | null;
  createdBy: Actor;
};
/** A run's end. A stop cause goes only with the stopped outcome; usage comes from the stop that carried it. */
/**
 * A run's end; its `model`, when given, is the one its host reported it ran on (trustmybot/tmb#834), and
 * its `effort` the one the host's transcript says it ran at. `hostAgentId`
 * is the host's own id for the subagent whose stop ended it, kept in the end's event data so a resumed
 * subagent finds its run again (trustmybot/tmb#736). `requests` are those `cost` is the sum of, with those of the agents started inside
 * the run; a cost with none is held as totals.
 */
export type RunEnd = RequestReading & { endedAt?: string; outcome?: string | null; cost?: ModelUsage[] | null; stopCause?: StopCause; stopDetail?: string; usage?: RunUsage; model?: string | null; effort?: string | null; hostAgentId?: string };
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
 * no task; or stale ones, every run with no end. A session start and tmb doctor name only those of them
 * past their role's threshold (session/stalled-runs.ts).
 */
export const RUN_STATES = ["running", "ended", "stale"] as const;
export type RunState = (typeof RUN_STATES)[number];
export const RUN_PAGE_DEFAULT = 50;
export const RUN_PAGE_MAX = 200;
/** `without` holds the ids of runs the list leaves out, and its total with them. */
export type RunFilter = { state?: RunState; taskId?: string; role?: string; without?: readonly string[]; limit: number; offset: number };
/** What tells a run apart where what it used is not asked for. */
export type RunRef = Pick<Run, "id" | "taskId" | "role" | "outcome">;
/** One page of runs, newest first, and how many the filter matches in all. */
export type RunPage = { runs: Run[]; total: number };

/**
 * The ended runs that lack a measure: `noStop` have no cost as no stop of their agent reached tmb,
 * `noUsage` as their stop carried none; `noDuration` ended before they started. `runs` counts each run once.
 */
export type MeasureGaps = { ended: number; runs: number; noStop: number; noUsage: number; noDuration: number };

/**
 * A run that never ended: a start and no end. Still running or stalled; session/stalled-runs.ts judges which.
 * The run list's stale filter holds them all; a session start and tmb doctor start from the same rule.
 */
const UNENDED = "runs.ended_at IS NULL";
/** The SQL expression for when the gate last had an answered call on the run `id` names: its allowed calls, its refusals and the decisions of older versions. NULL for none. */
const lastGateCallAt = (id: string): string =>
  `(SELECT max(at) FROM (SELECT max(last_at) AS at FROM allowed_gate_calls WHERE run_id = ${id} UNION ALL SELECT max(created_at) FROM gate_decisions WHERE run_id = ${id}))`;
/** The SQL expression for when the record last gained anything on the run under `alias`: its start, an event of it or a call of the gate on it. */
export const runLastEventAt = (alias: string): string =>
  `max(${alias}.started_at, COALESCE((SELECT max(at) FROM events WHERE record_id = ${alias}.id), ''), COALESCE(${lastGateCallAt(`${alias}.id`)}, ''))`;
/**
 * One stretch of a run's work: from its start or a reopening to its next end, or null when none was recorded. `lastSeenAt` is the
 * run's last event in it, or for the run's last stretch with no end a later call of the gate.
 */
export type RunStretch = { from: string; to: string | null; lastSeenAt: string };
export type NewRun = {
  id?: string;
  taskId?: string | null;
  /** A shipped agent role, or a role the project created that is active; appendRun refuses any other (trustmybot/tmb#437). */
  role: RoleName;
  startedAt?: string;
  endedAt?: string | null;
  outcome?: string | null;
  cost?: ModelUsage[] | null;
  featureId?: string | null;
  /** The host it runs on; the agent actor's host when not given. */
  host?: string | null;
  /** The effort its start asked for. */
  effort?: string | null;
  /** The run it resumes; when not given, the latest earlier run of its role on its task, or feature branch, if that one stopped. */
  resumedFrom?: string | null;
  /** The model its host was asked to run it on, when the start names one; never the model it ran on (trustmybot/tmb#834). */
  requestedModel?: string | null;
  /** The name of the configured agent its host starts for it (trustmybot/tmb#411). */
  runner?: string | null;
  spawnName?: string;
  /** How the host it runs on is billed; null or not given for unknown (trustmybot/tmb#838). */
  billing?: Billing | null;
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
  host: string | null;
  effort: string | null;
  effort_source: EffortSource | null;
  resumed_from: string | null;
  stop_cause: StopCause | null;
  stop_detail: string | null;
  usage_source: UsageSource | null;
  tool_calls: number | null;
  tools: string | null;
  model: string | null;
  requested_model: string | null;
  runner: string | null;
  billing: Billing | null;
  provider: string | null;
  host_report: string | null;
  missing_requests: string | null;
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

export const NOT_MEASURED: UsageSource = "not_measured";
/** Whether run `runs` has a reading of its own. One from before a stop named its source shows it by the totals held for it; requests alone may come from the reading of the run that started its agent. */
const IS_MEASURED = `(coalesce(runs.usage_source, '${NOT_MEASURED}') <> '${NOT_MEASURED}' OR EXISTS (
  SELECT 1 FROM usage_groups JOIN model_requests ON model_requests.group_id = usage_groups.id WHERE usage_groups.run_id = runs.id AND model_requests.total IN ('split', 'unsplit')))`;

/** What a run used, by its requests: none when its reading gave the record no request of its own, null when it has no reading. */
export const costOfRun = (held: ModelUsage[] | undefined, usageSource: UsageSource | null): ModelUsage[] | null => held ?? (usageSource === null || usageSource === NOT_MEASURED ? null : []);

function toRun(row: RunRow, measure: Measure | undefined): Run {
  const amount = measure?.amount ?? null;
  const cost = costOfRun(measure?.cost, row.usage_source);
  return {
    id: row.id,
    sessionId: row.session_id,
    taskId: row.task_id,
    featureId: row.feature_id,
    role: row.role,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    outcome: row.outcome,
    // A host may say a request began just before the start tmb wrote.
    cost: cost && costNotBefore(cost, row.started_at),
    amount,
    amountSource: amountSourceOf(amount, row.billing),
    vendorReportedCost: vendorReportedCostOf(row.host_report),
    host: row.host,
    effort: row.effort,
    effortSource: row.effort_source,
    resumedFrom: row.resumed_from,
    stopCause: row.stop_cause,
    stopDetail: row.stop_detail,
    usageSource: row.usage_source,
    toolCalls: row.tool_calls,
    tools: row.tools === null ? null : (JSON.parse(row.tools) as Record<string, ToolUse>),
    model: row.model,
    requestedModel: row.requested_model ?? null,
    runner: row.runner,
    billing: row.billing,
    provider: row.provider,
    missingRequests: row.missing_requests === null ? null : (JSON.parse(row.missing_requests) as MissingCounts),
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

/** What a run's start asked for: its effort, its model and the configured agent that runs it. */
export type RunAsked = Pick<NewRun, "effort" | "requestedModel" | "runner" | "billing">;

/** Refuses a run's model, requested model or runner that is given and not a non-blank text (trustmybot/tmb#411). */
function assertName(what: "model" | "requested model" | "runner", value: unknown): void {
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

/** The event data that sets a run's model: none when no model is given, so the run keeps what its host reported earlier, if anything. */
function modelData(model: string | null | undefined): { model?: string } {
  return model === undefined || model === null ? {} : { model };
}

/** The latest time `cost` says a model was used, as the record writes a time; null when it names none. */
function lastUsedAt(cost: readonly ModelUsage[] | null | undefined): string | null {
  const times = (cost ?? []).map((usage) => (usage.lastUsedAt === undefined ? Number.NaN : Date.parse(usage.lastUsedAt))).filter((time) => !Number.isNaN(time));
  return times.length === 0 ? null : new Date(Math.max(...times)).toISOString();
}

function notBefore(time: string | undefined, startedAt: string, startMs: number): string | undefined {
  if (time === undefined) return undefined;
  const ms = Date.parse(time);
  return !Number.isNaN(ms) && ms < startMs ? startedAt : time;
}

/** A run's cost with no `firstUsedAt` or `lastUsedAt` earlier than its start. */
function costNotBefore(cost: ModelUsage[], startedAt: string | null): ModelUsage[] {
  if (startedAt === null) return cost;
  const startMs = Date.parse(startedAt);
  if (Number.isNaN(startMs)) return cost;
  return cost.map((usage) => {
    const firstUsedAt = notBefore(usage.firstUsedAt, startedAt, startMs);
    const lastUsedAt = notBefore(usage.lastUsedAt, startedAt, startMs);
    if (firstUsedAt === usage.firstUsedAt && lastUsedAt === usage.lastUsedAt) return usage;
    return {
      ...usage,
      ...(firstUsedAt === undefined ? {} : { firstUsedAt }),
      ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
    };
  });
}

/** The event data that sets a run's effort and where it came from, always the two together: none when no effort is given, so the run keeps what it had. */
function effortData(effort: string | null | undefined, source: EffortSource): { effort?: string; effort_source?: EffortSource } {
  return effort === undefined || effort === null ? {} : { effort, effort_source: source };
}

/** The provider stored on a run and its session when a local model server served it (trustmybot/tmb#1089). */
export const LOCAL_PROVIDER = "local";

/** The tokens a host reported as the record keeps them; a host that names no model gives them to `ranOn`, and to none when that is not known either. */
function reportedCost({ usage }: HostRunReading, ranOn: string | null): ModelUsage[] | null {
  if (usage === null) return null;
  const cost = usage.flatMap(({ model, ...tokens }): ModelUsage[] => ((model ?? ranOn) === null ? [] : [{ model: (model ?? ranOn)!, ...tokens }]));
  return cost.length === 0 ? null : cost;
}

/** `cost` as one entry under `model`, its entries added up, for a local server run or session whose host reported other models' names; empty when `cost` is. */
export function costUnderModel(cost: readonly ModelUsage[], model: string): ModelUsage[] {
  return cost.length === 0 ? [] : [{ ...cost.reduce(addedUsage), model }];
}

function addedTools(counted: HostToolCounts, more: HostToolCounts): HostToolCounts {
  const tools = { ...counted.tools };
  for (const [name, use] of Object.entries(more.tools)) {
    const held = tools[name] ?? { calls: 0, resultChars: 0 };
    tools[name] = { calls: held.calls + use.calls, resultChars: held.resultChars + use.resultChars };
  }
  return { toolCalls: counted.toolCalls + more.toolCalls, tools };
}

/** Why the host's run failed, in words; null when its process and its report name no failure. */
export function hostFailureOf(report: HostReport, { exitCode, signal }: HostProcess): string | null {
  if (exitCode === 0 && report.isError !== true) return null;
  const ended = signal === null ? `the host exited with code ${exitCode}` : `the host was ended by ${signal}`;
  return report.error === null ? ended : `${ended}: ${report.error}`;
}

/** The most of an agent's words a run's stop detail holds. */
const STOP_DETAIL_MAX = 1_000;

/** An agent's words as a run's stop detail holds them, cut to STOP_DETAIL_MAX. */
export function stopDetailOf(words: string): string {
  return words.length <= STOP_DETAIL_MAX ? words : `${words.slice(0, STOP_DETAIL_MAX - 1)}…`;
}

/** What a run whose agent ended with its work open says of it: the agent's last words. */
function unfinishedDetail(answer: string | null): string {
  const words = answer?.trim() ?? "";
  return words === "" ? "the host ended with no final answer, and the work is still open" : stopDetailOf(words);
}

export class RunRepository {
  constructor(
    private readonly log: EventLog,
    private readonly requests: ModelRequestRepository,
    private readonly usage: UsageRecorder,
  ) {}

  /** The runs of these rows, each with what its requests add up to, in one read. */
  private toRuns(rows: readonly RunRow[]): Run[] {
    const measures = this.requests.measuresOf(rows.map(({ id }) => ({ of: "run", id })));
    return rows.map((row) => toRun(row, measures.get(row.id)));
  }

  private toRunOrNull(row: RunRow | null): Run | null {
    return row === null ? null : this.toRuns([row])[0]!;
  }

  /** Whether the run has a reading of its own, whatever requests it holds. */
  isMeasured(id: string): boolean {
    return this.log.db.query(`SELECT 1 FROM runs WHERE id = ? AND ${IS_MEASURED}`).get(id) !== null;
  }

  /**
   * Opens a run; it names the session its starter acted in, when there is one (trustmybot/tmb#63), the
   * tmb that serves it (trustmybot/tmb#406), its host and effort, the stopped run it resumes (trustmybot/tmb#256),
   * the configured agent its host named (trustmybot/tmb#411) and the model it was asked for (trustmybot/tmb#834).
   */
  appendRun(actor: Actor, run: NewRun): string {
    this.assertRunRole(run.role);
    assertName("requested model", run.requestedModel);
    assertName("runner", run.runner);
    const session = sessionOfActor(actor);
    const host = run.host ?? (actor.kind === "agent" ? actor.host : null);
    const resumedFrom = run.resumedFrom === undefined ? this.stoppedRunBefore(run.role, run.taskId ?? null, run.featureId ?? null) : run.resumedFrom;
    const startedAt = run.startedAt ?? nowIso();
    const cost = run.cost === undefined || run.cost === null ? null : costNotBefore(run.cost, startedAt);
    return this.log.transaction(() => {
      const id = this.log.create(actor, "run", {
        ...(host === null ? {} : { host }),
        ...effortData(run.effort, "asked"),
        ...(run.requestedModel === undefined || run.requestedModel === null ? {} : { requested_model: run.requestedModel }),
        ...(run.runner === undefined || run.runner === null ? {} : { runner: run.runner }),
        ...(run.spawnName === undefined ? {} : { [SPAWN_NAME]: run.spawnName }),
        ...(run.billing == null ? {} : { billing: run.billing }),
        ...(resumedFrom === null ? {} : { resumed_from: resumedFrom }),
        ...(session === null ? {} : { session_id: session }),
        task_id: run.taskId ?? null,
        role: run.role,
        started_at: startedAt,
        ended_at: run.endedAt ?? null,
        outcome: run.outcome ?? null,
        feature_id: run.featureId ?? null,
        tmb_version: version,
      }, run.id);
      this.setRunProvider(actor, id, null);
      if (cost !== null) this.usage.record({ of: "run", id }, cost, {});
      return id;
    });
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
   * (trustmybot/tmb#256). A model, when given, is the one its host reported it ran on (trustmybot/tmb#834).
   */
  endRun(actor: Actor, id: string, end: RunEnd = {}): void {
    assertName("model", end.model);
    const outcome = end.outcome ?? null;
    if (end.stopCause !== undefined && outcome !== STOPPED_OUTCOME) {
      throw new ValueError(`a run's stop cause goes only with the ${STOPPED_OUTCOME} outcome; run ${id} ends ${outcome === null ? "with no outcome" : outcome}, so it takes no stop cause ${JSON.stringify(end.stopCause)}`);
    }
    // A host's usage can be stamped before the run's start (whole-second clocks) or after its stop is read; usage never precedes the start and a run never ends before the last usage it holds.
    const endedAt = end.endedAt ?? nowIso();
    this.log.transaction(() => {
      const run = this.getRun(id);
      const cost = end.cost === undefined || end.cost === null ? null : costNotBefore(end.cost, run?.startedAt ?? null);
      const usedAt = lastUsedAt(cost);
      this.log.update(actor, "run", id, {
        ended_at: usedAt !== null && Date.parse(usedAt) > Date.parse(endedAt) ? usedAt : endedAt,
        outcome,
        ...(end.stopCause === undefined ? {} : { stop_cause: end.stopCause }),
        ...(end.stopDetail === undefined || end.stopCause === undefined ? {} : { stop_detail: end.stopDetail }),
        ...(end.usage === undefined ? {} : usageData(end.usage)),
        ...modelData(end.model),
        ...effortData(end.effort, "transcript"),
        ...(end.hostAgentId === undefined ? {} : { [HOST_AGENT_ID]: end.hostAgentId }),
        ...this.usage.missingData(id, end),
      });
      this.usage.record({ of: "run", id }, cost, end);
    });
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
           SELECT record_id FROM ${NAMING_EVENTS} WHERE actor_host = ? AND json_extract(data, '$.${HOST_AGENT_ID}') = ?
         ) ORDER BY started_at DESC, id DESC LIMIT 1`,
      )
      .get(role, host, hostAgentId) as RunRow | null;
    if (row === null) return null;
    // The run's latest end must be that subagent's stop: an end after a reopen may be another's.
    const lastEnd = this.log.history(row.id).findLast((event) => "ended_at" in event.data && event.data.ended_at !== null);
    return lastEnd?.data[HOST_AGENT_ID] === hostAgentId ? this.toRunOrNull(row) : null;
  }

  /**
   * The newest run of `role` that names the subagent `hostAgentId` of `host`, open or ended: one its start
   * was bound to (bindRunAgent) or its stop ended. Newest by its start, as a follow-up turn's own run is written only at the
   * turn's stop. Null when no run names it.
   */
  agentRun(role: RoleName, host: string, hostAgentId: string): Run | null {
    return this.agentRuns(role, host, hostAgentId).at(-1) ?? null;
  }

  /** Every run agentRun may give, by its start, oldest first: a subagent has more than one when it was given follow-up turns or another task. */
  agentRuns(role: RoleName, host: string, hostAgentId: string): Run[] {
    return this.toRuns(this.log.db
      .query(
        `SELECT runs.* FROM runs WHERE role = ? AND id IN (
           SELECT record_id FROM ${NAMING_EVENTS} WHERE actor_host = ? AND json_extract(data, '$.${HOST_AGENT_ID}') = ?
         ) ORDER BY started_at, id`,
      )
      .all(role, host, hostAgentId) as RunRow[]);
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
           SELECT record_id FROM ${NAMING_EVENTS} WHERE actor_host = ?
             AND json_extract(data, '$.${HOST_AGENT_ID}') = ? AND json_extract(data, '$.${BOUND_AT_START}') = 1
         ) ORDER BY id DESC LIMIT 1`,
      )
      .get(role, host, hostAgentId) as RunRow | null;
    return this.toRunOrNull(row);
  }

  /** The run the main agent of the session `sessionId` claimed as its own, open or ended; null when it claimed none. */
  claimedRun(sessionId: string): Run | null {
    const row = this.log.db
      .query(`SELECT claimed.* FROM sessions JOIN runs AS claimed ON claimed.id IN (${CLAIMED_RUN_IDS}) WHERE sessions.id = ? ORDER BY claimed.id DESC LIMIT 1`)
      .get(sessionId) as RunRow | null;
    return this.toRunOrNull(row);
  }

  /** The subagent named by a start binding on this run, if any. */
  boundAgentId(id: string): string | null {
    const row = this.log.db.query(
      `SELECT json_extract(data, '$.${HOST_AGENT_ID}') AS agent FROM ${NAMING_EVENTS}
       WHERE record_id = ? AND json_extract(data, '$.${BOUND_AT_START}') = 1 ORDER BY id DESC LIMIT 1`,
    ).get(id) as { agent: string | null } | null;
    return row?.agent ?? null;
  }

  /**
   * The newest open run of `role` that the planner of session `sessionId` started on `host` and that names no subagent
   * yet: the run a subagent of that role starting there is bound to. Null when there is none.
   */
  unboundOpenRun(role: RoleName, host: string, sessionId: string): Run | null {
    return this.newestUnbound(role, host, sessionsOfPlanner(this.log, sessionId));
  }

  /** As `unboundOpenRun`, of session `sessionId` alone: what a session that claims a run may take or end, as its conversation's other runs stay the planner's. */
  ownUnboundOpenRun(role: RoleName, host: string, sessionId: string): Run | null {
    return this.newestUnbound(role, host, [sessionId]);
  }

  private newestUnbound(role: RoleName, host: string, sessionIds: readonly string[]): Run | null {
    const row = this.log.db
      .query(
        `SELECT runs.* FROM runs WHERE role = ? AND ended_at IS NULL AND session_id IN (SELECT value FROM json_each(?))
           AND json_extract(created_by, '$.kind') = 'agent' AND json_extract(created_by, '$.host') = ?
           AND id NOT IN (SELECT record_id FROM ${NAMING_EVENTS})
         ORDER BY id DESC LIMIT 1`,
      )
      .get(role, JSON.stringify(sessionIds), host) as RunRow | null;
    return this.toRunOrNull(row);
  }

  /**
   * Names on a run the host's subagent that runs it, when its start or its call comes after the spawn that
   * opened the run, so its stop ends that run among several open ones. `startId` names tmb's own start of the
   * host, when tmb started it, and `options` how; `byCall` says which call of the subagent made the bind, when one did.
   */
  bindRunAgent(actor: Actor, id: string, hostAgentId: string, startId?: string, options?: StartOptions, byCall?: CallBind): void {
    this.log.transaction(() => {
      this.log.update(actor, "run", id, {
        ...this.unchanged(id),
        [HOST_AGENT_ID]: hostAgentId,
        [BOUND_AT_START]: true,
        ...(startId === undefined ? {} : { [START_ID]: startId }),
        ...(options === undefined ? {} : { [START_OPTIONS]: options }),
        ...(byCall === undefined ? {} : { [BOUND_BY_CALL]: byCall }),
      });
      this.setRunProvider(actor, id, null);
    });
  }

  /** A column for an event that changes none, as an update must set one: an open run's end, which stays none, else the outcome, as an end would say anew who ended the run. */
  private unchanged(id: string): { ended_at: null } | { outcome: string | null } {
    const run = this.getRun(id);
    return run === null || run.endedAt === null ? { ended_at: null } : { outcome: run.outcome };
  }

  /** Takes off the run the subagent it names, which its start prompt showed to be another run's. */
  releaseRunAgent(actor: Actor, id: string, hostAgentId: string): void {
    this.log.transaction(() => this.log.update(actor, "run", id, { ...this.unchanged(id), [RELEASED_AGENT]: hostAgentId }));
  }

  /** The subagent the run names, and since when; `byFirstCall` while only that one's first call says so. Null when it names none. */
  namedAgent(id: string): { hostAgentId: string; at: string; byFirstCall: boolean } | null {
    const row = this.log.db
      .query(`SELECT json_extract(data, '$.${HOST_AGENT_ID}') AS agent, at, json_extract(data, '$.${BOUND_BY_CALL}') AS call FROM ${NAMING_EVENTS} WHERE record_id = ? ORDER BY id DESC LIMIT 1`)
      .get(id) as { agent: string; at: string; call: CallBind | null } | null;
    return row === null ? null : { hostAgentId: row.agent, at: row.at, byFirstCall: row.call === "first_call" };
  }

  /** Whether the run was opened for a subagent when it named the run's task, not by a start. */
  isOpenedByCall(id: string): boolean {
    return this.log.db.query(`SELECT 1 FROM events WHERE record_id = ? AND json_extract(data, '$.${BOUND_BY_CALL}') = 'opened' LIMIT 1`).get(id) !== null;
  }

  spawnName(id: string): string | null {
    return this.log.db.query<{ name: string | null }, [string]>(
      `SELECT json_extract(data, '$.${SPAWN_NAME}') AS name FROM events WHERE record_kind = 'run' AND type = 'created' AND record_id = ?`,
    ).get(id)?.name ?? null;
  }

  /** The ended runs that the planner of session `sessionId` started on `host`, whose start named a subagent and whose usage nothing told, each with that subagent, but those that never started; the first started first. */
  unmeasuredAgentRuns(host: string, sessionId: string): { run: Run; hostAgentId: string }[] {
    const rows = this.log.db.query(
      `SELECT * FROM runs WHERE host = ? AND session_id IN (SELECT value FROM json_each(?))
       AND ended_at IS NOT NULL AND usage_source IS NULL AND NOT ${IS_MEASURED} AND (stop_cause IS NULL OR stop_cause <> 'not_started')
       ORDER BY started_at, id`,
    ).all(host, JSON.stringify(sessionsOfPlanner(this.log, sessionId))) as RunRow[];
    return this.toRuns(rows).flatMap((run) => {
      const hostAgentId = this.boundAgentId(run.id);
      return hostAgentId === null ? [] : [{ run, hostAgentId }];
    });
  }

  /** The runs of `role` that the planner of session `sessionId` started on `host` and that name no subagent, but those that never started; oldest first. */
  unresolvedAgentRuns(role: RoleName, host: string, sessionId: string): Run[] {
    return this.toRuns(this.log.db.query(
      `SELECT runs.* FROM runs WHERE role = ? AND host = ? AND session_id IN (SELECT value FROM json_each(?))
       AND (stop_cause IS NULL OR stop_cause <> 'not_started')
       AND id NOT IN (SELECT record_id FROM ${NAMING_EVENTS})
       ORDER BY id`,
    ).all(role, host, JSON.stringify(sessionsOfPlanner(this.log, sessionId))) as RunRow[]);
  }

  /** How tmb started the host whose session claimed the run; null for a run tmb started no host for, or that an older tmb started. */
  startOptions(id: string): StartOptions | null {
    const row = this.log.db
      .query(`SELECT json_extract(data, '$.${START_OPTIONS}') AS options FROM events WHERE record_kind = 'run' AND record_id = ? AND type = 'updated' AND json_extract(data, '$.${START_OPTIONS}') IS NOT NULL LIMIT 1`)
      .get(id) as { options: string } | null;
    return row === null ? null : (JSON.parse(row.options) as StartOptions);
  }

  /** The provider tmb's own start of the session's host chose, for the run the session claimed and the subagents in it; undefined when it chose none. */
  chosenProviderOf(sessionId: string): StartOptions["provider"] {
    const claimed = this.claimedRun(sessionId);
    return claimed === null ? undefined : this.startOptions(claimed.id)?.provider;
  }

  private chosenProvider({ id, sessionId }: Run): StartOptions["provider"] {
    return this.startOptions(id)?.provider ?? (sessionId === null ? undefined : this.chosenProviderOf(sessionId));
  }

  /** Names the processes that run a run tmb started, so a later command can tell that they are gone; writes nothing on a run that ended. */
  setStartProcesses(actor: Actor, id: string, processes: readonly ProcessMark[]): void {
    this.log.transaction(() => {
      // An update must set a column; the run is open, so its end stays none.
      if (this.getRun(id)?.endedAt === null) this.log.update(actor, "run", id, { ended_at: null, [START_PROCESSES]: processes });
    });
  }

  /** The processes that run a run tmb started; null when the record names none. */
  startProcesses(id: string): ProcessMark[] | null {
    const row = this.log.db
      .query(`SELECT json_extract(data, '$.${START_PROCESSES}') AS processes FROM events WHERE record_kind = 'run' AND record_id = ? AND type = 'updated' AND json_extract(data, '$.${START_PROCESSES}') IS NOT NULL ORDER BY id DESC LIMIT 1`)
      .get(id) as { processes: string } | null;
    return row === null ? null : (JSON.parse(row.processes) as ProcessMark[]);
  }

  /**
   * When the run began, for one that continues the conversation of another in the same session: that session's transcript holds
   * the earlier run's turns before it. Null for every other run, whose transcript is its own.
   */
  continuedAt({ resumedFrom, sessionId, startedAt }: Run): string | null {
    const before = resumedFrom === null || sessionId === null ? null : this.getRun(resumedFrom);
    return before?.sessionId === sessionId ? startedAt : null;
  }

  /** The run the start `startId` of a host by tmb was claimed for; null while no session has claimed it. */
  runOfStart(startId: string): Run | null {
    const row = this.log.db
      .query(`SELECT runs.* FROM runs JOIN events ON events.record_id = runs.id WHERE events.record_kind = 'run' AND events.type = 'updated' AND json_extract(events.data, '$.${START_ID}') = ? LIMIT 1`)
      .get(startId) as RunRow | null;
    return this.toRunOrNull(row);
  }

  /**
   * Stores what the host reported of the run it ran, once its process ended (trustmybot/tmb#802): the cost it
   * names, and in each of the run's own columns only what the host's hooks and transcript left NULL. Calls
   * made inside another tool's call are added to the counted ones, as no transcript counts them. A stopped run
   * with no cause yet gets one: the reading's own, else `failed` when the host failed, else `stuck` when its work is
   * still open (`workOpen`). A run on no task and no feature branch counts as finished when its agent stops, so the
   * reading's own cause makes it a stopped one.
   * When `localModel` is given (a run served by a local server), every usage entry and the run's model are
   * stored under `localModel`, its provider is `local` whatever the host called it, and the cost it names is
   * not kept.
   */
  setHostReport(actor: Actor, id: string, reading: HostRunReading, process: HostProcess, workOpen = false, localModel?: string): void {
    this.log.transaction(() => {
      const run = this.getRun(id);
      if (run === null) throw new ValueError(`no run ${id}`);
      const isLocal = localModel !== undefined;
      const rawCost = !this.isMeasured(id) ? reportedCost(reading, isLocal ? localModel : run.model) : null;
      const reported = rawCost === null ? null : costNotBefore(isLocal ? costUnderModel(rawCost, localModel) : rawCost, run.startedAt);
      const model = isLocal ? localModel : (run.model ?? reading.model ?? (reported === null ? null : mainModelOf(reported)));
      const provider = isLocal ? LOCAL_PROVIDER : (this.chosenProvider(run) ?? run.provider ?? reading.provider);
      const tools = run.tools === null ? reading.tools : reading.nestedTools === null ? null : addedTools({ toolCalls: run.toolCalls ?? 0, tools: run.tools }, reading.nestedTools);
      const failure = hostFailureOf(reading.report, process);
      const { vendorReportedCost } = reading.report;
      const cutShort = reading.stop !== undefined && run.taskId === null && run.featureId === null;
      const stop = reading.stop !== undefined ? { stop_cause: reading.stop.cause, stop_detail: reading.stop.detail } : failure !== null ? { stop_cause: "failed", stop_detail: failure } : workOpen ? { stop_cause: "stuck", stop_detail: unfinishedDetail(reading.answer) } : {};
      const changes = {
        ...(isLocal || vendorReportedCost === null ? {} : { host_report: { vendorReportedCost } }),
        ...(isLocal || run.model === null ? modelData(model) : {}),
        ...(provider === run.provider ? {} : { provider }),
        ...(reported === null ? {} : { usage_source: "host_report" }),
        ...(tools === null ? {} : { tool_calls: tools.toolCalls, tools: tools.tools }),
        ...(cutShort ? { outcome: STOPPED_OUTCOME } : {}),
        ...((cutShort || run.outcome === STOPPED_OUTCOME) && run.stopCause === null ? stop : {}),
      };
      if (Object.keys(changes).length > 0) this.log.update(actor, "run", id, changes);
      const owner = { of: "run", id } as const;
      if (isLocal) this.usage.setConditions(owner, { provider: LOCAL_PROVIDER, model: localModel });
      else if (provider !== null && provider !== run.provider) this.usage.setConditions(owner, { provider });
      // The output's own requests, which one host gives, have other ids than the transcript's, so only its totals are held.
      if (reported !== null) this.usage.record(owner, reported, {});
      this.endAfterUsage(actor, id, reported);
    });
  }

  /** Stores the provider a run's host names for its model, in the host's own word (trustmybot/tmb#838), which also decides whose prices its tokens take; writes nothing when it names none, or the one the run has. The provider tmb's own start chose stands in place of the host's word. */
  setRunProvider(actor: Actor, id: string, provider: string | null | undefined): void {
    this.log.transaction(() => {
      const run = this.getRun(id);
      const served = (run === null ? undefined : this.chosenProvider(run)) ?? provider;
      if (served == null || run?.provider === served) return;
      this.log.update(actor, "run", id, { provider: served });
      this.usage.setConditions({ of: "run", id }, { provider: served });
    });
  }

  /** Stores how a run's host says it was billed, in place of the billing it started with; writes nothing when it does not say, or says the one the run has. */
  setRunBilling(actor: Actor, id: string, billing: Billing | null | undefined): void {
    if (billing == null) return;
    this.log.transaction(() => {
      if (this.getRun(id)?.billing === billing) return;
      this.log.update(actor, "run", id, { billing });
      this.usage.setConditions({ of: "run", id }, { billing });
    });
  }

  /** True when a run of the same role started after `run` and names the same task and feature branch: a newer start superseded it. */
  hasLaterRun(run: Run): boolean {
    return this.log.db.query("SELECT 1 FROM runs WHERE role = ? AND (started_at, id) > (?, ?) AND task_id IS ? AND feature_id IS ? LIMIT 1").get(run.role, run.startedAt, run.id, run.taskId, run.featureId) !== null;
  }

  /**
   * Opens again a run a subagent's stop ended, when the host resumes that subagent (trustmybot/tmb#736):
   * it is running again, with no end, outcome or stop cause.
   * Its requests so far stay, and the next stop's whole-transcript reading adds to them. The reopen is an event of the run
   * that names the subagent.
   */
  reopenRun(actor: Actor, id: string, hostAgentId: string): void {
    this.log.transaction(() => {
      const cause = this.getRun(id)?.stopCause == null ? {} : { stop_cause: null, stop_detail: null };
      this.log.update(actor, "run", id, { ended_at: null, outcome: null, ...cause, [REOPENED_FOR]: hostAgentId });
    });
  }



  /** Links a branch review's run to the feature branch it reviewed, with what its start asked for when only the link's writer knows it. */
  setRunFeature(actor: Actor, id: string, featureId: string, asked: RunAsked = {}): void {
    assertName("requested model", asked.requestedModel);
    assertName("runner", asked.runner);
    this.log.update(actor, "run", id, {
      feature_id: featureId,
      ...effortData(asked.effort, "asked"),
      ...(asked.requestedModel == null ? {} : { requested_model: asked.requestedModel }),
      ...(asked.runner == null ? {} : { runner: asked.runner }),
      ...(asked.billing == null ? {} : { billing: asked.billing }),
    });
  }

  getRun(id: string): Run | null {
    const row = this.log.db.query("SELECT * FROM runs WHERE id = ?").get(id) as RunRow | null;
    return this.toRunOrNull(row);
  }

  /** Runs of a role that have a start and no end, oldest first; only those of `taskId` when given. */
  openRuns(role: RoleName, taskId?: string): Run[] {
    const rows = (
      taskId === undefined
        ? this.log.db.query("SELECT * FROM runs WHERE role = ? AND ended_at IS NULL ORDER BY id").all(role)
        : this.log.db.query("SELECT * FROM runs WHERE role = ? AND ended_at IS NULL AND task_id = ? ORDER BY id").all(role, taskId)
    ) as RunRow[];
    return this.toRuns(rows);
  }

  /**
   * The one run of `role` that the planner of session `sessionId` started and that has not ended; null when it
   * started none or several, as nothing tells several apart (trustmybot/tmb#406).
   */
  openSessionRun(role: string, sessionId: string): string | null {
    const rows = this.log.db.query("SELECT id FROM runs WHERE role = ? AND session_id IN (SELECT value FROM json_each(?)) AND ended_at IS NULL LIMIT 2").all(role, JSON.stringify(sessionsOfPlanner(this.log, sessionId))) as { id: string }[];
    return rows.length === 1 ? rows[0]!.id : null;
  }

  /** Runs of a role that ended at or after `since`, an ISO time, oldest first. */
  runsEndedSince(role: RoleName, since: string): Run[] {
    return this.toRuns(this.log.db.query("SELECT * FROM runs WHERE role = ? AND ended_at IS NOT NULL AND ended_at >= ? ORDER BY id").all(role, since) as RunRow[]);
  }

  /**
   * The newest run of a role an agent on `host` started, by start time, within the given task,
   * the planner of the given session, and feature when specified. Null when that host started none matching.
   */
  latestHostRun(role: RoleName, host: string, taskId?: string, sessionId?: string, featureId?: string): Run | null {
    const where = ["role = ?", "json_extract(created_by, '$.kind') = 'agent'", "json_extract(created_by, '$.host') = ?"];
    const parameters = [role, host];
    for (const [column, value] of [["task_id", taskId], ["feature_id", featureId]] as const) {
      if (value !== undefined) {
        where.push(`${column} = ?`);
        parameters.push(value);
      }
    }
    if (sessionId !== undefined) {
      where.push("session_id IN (SELECT value FROM json_each(?))");
      parameters.push(JSON.stringify(sessionsOfPlanner(this.log, sessionId)));
    }
    const row = this.log.db.query(`SELECT * FROM runs WHERE ${where.join(" AND ")} ORDER BY started_at DESC, id DESC LIMIT 1`).get(...parameters) as RunRow | null;
    return this.toRunOrNull(row);
  }

  /**
   * Records what a run used, ended or not, with what its stop said of the reading; its end and outcome stay
   * as they are (trustmybot/tmb#133). A model, when given, is the one its host reported it ran on
   * (trustmybot/tmb#834), and an effort the one the host's transcript says it ran at. `reading` holds the requests of the cost, as RunEnd's do.
   */
  setRunCost(actor: Actor, id: string, cost: ModelUsage[], usage: RunUsage = { usageSource: "transcript" }, model?: string | null, hostAgentId?: string, effort?: string | null, reading: RequestReading = {}): void {
    assertName("model", model);
    this.log.transaction(() => {
      const run = this.getRun(id);
      const kept = costNotBefore(cost, run?.startedAt ?? null);
      this.log.update(actor, "run", id, { ...usageData(usage), ...modelData(model), ...effortData(effort, "transcript"), ...(hostAgentId === undefined ? {} : { [HOST_AGENT_ID]: hostAgentId }), ...this.usage.missingData(id, reading) });
      this.usage.record({ of: "run", id }, kept, reading);
      this.endAfterUsage(actor, id, kept);
    });
  }

  /** Records the requests of a reading whose tokens the run holds already: they may prove its totals, or be of agents started inside it that went on. */
  setRunRequests(actor: Actor, id: string, reading: RequestReading): void {
    this.log.transaction(() => {
      // A run from before a stop named its source is known as measured by its total alone, which its requests may now replace.
      const source = this.getRun(id)?.usageSource === null && (reading.requests ?? []).length > 0 ? usageData({ usageSource: "transcript" }) : {};
      const said = { ...source, ...this.usage.missingData(id, reading) };
      if (Object.keys(said).length > 0) this.log.update(actor, "run", id, said);
      this.usage.record({ of: "run", id }, null, reading);
    });
  }

  /**
   * Moves an ended run's end to the latest time `cost` was used, when that is after it: a host's report is
   * read after the end is stamped, and a run never ends before the last usage it holds. The move is an
   * event of its own that names the subagent whose stop ended the run, when one did, so agentStoppedRun
   * answers as it did before the move.
   */
  private endAfterUsage(actor: Actor, id: string, cost: readonly ModelUsage[] | null): void {
    const usedAt = lastUsedAt(cost);
    const endedAt = this.getRun(id)?.endedAt ?? null;
    if (usedAt === null || endedAt === null || Date.parse(usedAt) <= Date.parse(endedAt)) return;
    const endedBy = this.log.history(id).findLast((event) => "ended_at" in event.data && event.data.ended_at !== null)?.data[HOST_AGENT_ID];
    this.log.update(actor, "run", id, { ended_at: usedAt, ...(endedBy === undefined ? {} : { [HOST_AGENT_ID]: endedBy }) });
  }

  /** Runs of any role that have a start and no end, oldest first: what is stuck, or still running. */
  unendedRuns(): Run[] {
    return this.toRuns(this.log.db.query(`SELECT * FROM runs WHERE ${UNENDED} ORDER BY id`).all() as RunRow[]);
  }

  /** When the record last gained anything on the run. */
  lastEventAt(id: string): string {
    return (this.log.db.query(`SELECT ${runLastEventAt("runs")} AS at FROM runs WHERE id = ?`).get(id) as { at: string }).at;
  }

  /** The stretches the run worked, oldest first: one from its start and one from each reopening. */
  runStretches(run: Run): RunStretch[] {
    let last: RunStretch = { from: run.startedAt, to: null, lastSeenAt: run.startedAt };
    const stretches = [last];
    for (const { at, data } of this.log.history(run.id)) {
      if (data[REOPENED_FOR] != null) {
        last = { from: at, to: null, lastSeenAt: at };
        stretches.push(last);
        continue;
      }
      if (at > last.lastSeenAt) last.lastSeenAt = at;
      // A later end with no reopening between moves the end, as endAfterUsage does.
      if (typeof data.ended_at === "string") last.to = data.ended_at;
    }
    if (last.to === null) {
      const { at } = this.log.db.query(`SELECT ${lastGateCallAt("?1")} AS at`).get(run.id) as { at: string | null };
      if (at !== null && at > last.lastSeenAt) last.lastSeenAt = at;
    }
    return stretches;
  }

  /** When an open run last began: its reopening, when its host resumed the subagent whose stop had ended it, else its start. */
  runOpenSince(run: Run): string {
    const { at } = this.log.db.query(`SELECT max(at) AS at FROM events WHERE record_id = ? AND json_extract(data, '$.${REOPENED_FOR}') IS NOT NULL`).get(run.id) as { at: string | null };
    return at ?? run.startedAt;
  }

  /**
   * How long a role's runs usually take, from its runs that finished in the window before `now`, each
   * counted from its last reopening as an open run is. A run that ended stopped says nothing: it may have been closed days later.
   */
  usualDuration(role: RoleName, now: Date): UsualDuration {
    const rows = this.log.db
      .query(
        `SELECT started_at, ended_at, (SELECT max(at) FROM events WHERE record_id = runs.id AND json_extract(data, '$.${REOPENED_FOR}') IS NOT NULL) AS reopened_at
         FROM runs WHERE role = ? AND outcome = ? AND ended_at >= ?`,
      )
      .all(role, FINISHED_OUTCOME, windowStart(now)) as { started_at: string; ended_at: string; reopened_at: string | null }[];
    // An end before its start is a broken measure, not a short run.
    return usualDurationOf(role, rows.map((row) => Date.parse(row.ended_at) - Date.parse(row.reopened_at ?? row.started_at)).filter((ms) => ms >= 0));
  }

  /**
   * The host's own id for the subagent on an open run, from what the record holds while it runs: the
   * start bound to it, the newest call of the gate in which an agent of its role named its task, or the
   * resume that reopened it. Null when none names one.
   */
  runningAgentId(run: Run): string | null {
    return this.boundAgentId(run.id) ?? this.taskNamingAgentId(run) ?? this.reopenedFor(run.id);
  }

  /** An earlier agent's stop can arrive late, after this run's start, so no stop is read. */
  private taskNamingAgentId(run: Run): string | null {
    if (run.taskId === null || run.sessionId === null) return null;
    // A refusal, a call not answered yet and a decision of an older version hold their event whole.
    const inEvents = (table: "gate_decisions" | "pending_gate_calls") =>
      `SELECT ${gateEventField("hostAgentId")} AS agent, created_at AS at FROM ${table}
       WHERE session_id IN (SELECT value FROM json_each(?1)) AND created_at >= ?2 AND ${gateEventField("role")} = ?3 AND ${gateEventField("task")} = ?4
         AND ${gateEventField("type")} <> 'after-agent-stop' AND ${gateEventField("hostAgentId")} IS NOT NULL`;
    const row = this.log.db
      .query(
        `SELECT agent FROM (
           SELECT host_agent_id AS agent, last_at AS at FROM allowed_gate_calls
           WHERE session_id IN (SELECT value FROM json_each(?1)) AND last_at >= ?2 AND role = ?3 AND task_id = ?4 AND type <> 'after-agent-stop' AND host_agent_id IS NOT NULL
           UNION ALL ${inEvents("pending_gate_calls")}
           UNION ALL ${inEvents("gate_decisions")}
         ) ORDER BY at DESC LIMIT 1`,
      )
      .get(JSON.stringify(sessionsOfPlanner(this.log, run.sessionId)), run.startedAt, run.role, run.taskId) as { agent: string } | null;
    return row?.agent ?? null;
  }

  private reopenedFor(id: string): string | null {
    const row = this.log.db
      .query(`SELECT json_extract(data, '$.${REOPENED_FOR}') AS agent FROM events WHERE record_id = ? AND json_extract(data, '$.${REOPENED_FOR}') IS NOT NULL ORDER BY id DESC LIMIT 1`)
      .get(id) as { agent: string } | null;
    return row?.agent ?? null;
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
    if (filter.without !== undefined && filter.without.length > 0) {
      where.push("runs.id NOT IN (SELECT value FROM json_each(?))");
      parameters.push(JSON.stringify(filter.without));
    }
    const clause = where.length === 0 ? "" : `WHERE ${where.map((part) => `(${part})`).join(" AND ")}`;
    const { n } = this.log.db.query(`SELECT count(*) AS n FROM runs ${clause}`).get(...parameters) as { n: number };
    const rows = this.log.db.query(`SELECT * FROM runs ${clause} ORDER BY runs.id DESC LIMIT ? OFFSET ?`).all(...parameters, filter.limit, filter.offset) as RunRow[];
    return { runs: this.toRuns(rows), total: n };
  }

  /** Every run that names a feature branch, open or ended, oldest first. */
  listFeatureRuns(featureId: string): Run[] {
    return this.toRuns(this.log.db.query("SELECT * FROM runs WHERE feature_id = ? ORDER BY id").all(featureId) as RunRow[]);
  }

  /** The runs of these tasks, of any role, and those with these ids, oldest first, without what they used; an id of none is left out. */
  runRefs({ taskIds, ids }: { taskIds: readonly string[]; ids: readonly string[] }): RunRef[] {
    if (taskIds.length + ids.length === 0) return [];
    return this.log.db
      .query("SELECT id, task_id AS taskId, role, outcome FROM runs WHERE task_id IN (SELECT value FROM json_each(?)) OR id IN (SELECT value FROM json_each(?)) ORDER BY id")
      .all(JSON.stringify(taskIds), JSON.stringify(ids)) as RunRef[];
  }

  /** Every run on a task, of any role, oldest first. */
  listTaskRuns(taskId: string): Run[] {
    return this.toRuns(this.log.db.query("SELECT * FROM runs WHERE task_id = ? ORDER BY id").all(taskId) as RunRow[]);
  }

  /**
   * What ended without a whole measure, for the runs that ended from `since` on and for the older ones
   * (trustmybot/tmb#257). A run whose agent never started has nothing to measure, so it is in neither.
   */
  measureGaps(since: string): { recent: MeasureGaps; older: MeasureGaps } {
    const query = this.log.db.query(
      `SELECT count(*) AS ended,
         coalesce(sum(NOT ${IS_MEASURED} AND usage_source IS NULL), 0) AS noStop,
         coalesce(sum(NOT ${IS_MEASURED} AND usage_source IS NOT NULL), 0) AS noUsage,
         coalesce(sum(julianday(ended_at) < julianday(started_at)), 0) AS noDuration,
         coalesce(sum(NOT ${IS_MEASURED} OR julianday(ended_at) < julianday(started_at)), 0) AS runs
       FROM runs WHERE ended_at IS NOT NULL AND stop_cause IS NOT 'not_started' AND (ended_at >= ?) = ?`,
    );
    return { recent: query.get(since, 1) as MeasureGaps, older: query.get(since, 0) as MeasureGaps };
  }

  /** The runs ended since `since` whose host named a cost of its own, oldest first. */
  runsWithHostCost(since: string): Run[] {
    return this.toRuns(this.log.db.query("SELECT * FROM runs WHERE host_report IS NOT NULL AND ended_at >= ? ORDER BY id").all(since) as RunRow[]).filter((run) => run.vendorReportedCost !== null);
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

  /** Check runs with a start and no end that still matter, oldest first: the task is not done or abandoned, and no check run of it that started later has ended. */
  unendedCheckRuns(): CheckRun[] {
    const rows = this.log.db
      .query(
        `SELECT check_runs.* FROM check_runs JOIN tasks ON tasks.id = check_runs.task_id
         WHERE check_runs.ended_at IS NULL AND tasks.state NOT IN ('done', 'abandoned')
           AND NOT EXISTS (SELECT 1 FROM check_runs AS later WHERE later.task_id = check_runs.task_id AND later.ended_at IS NOT NULL AND later.started_at > check_runs.started_at)
         ORDER BY check_runs.id`,
      )
      .all() as CheckRunRow[];
    return rows.map(toCheckRun);
  }
}

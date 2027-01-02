// The gate's answer to a host event. Every host raises the same tmb events, and every rule
// is written against them here. A worker starts only on an open task with its worktree
// ready, and once it names that task from a worktree its host made for it, tmb adopts that
// worktree as the task's; a worker's, a reviewer's and a created role's start and stop are recorded as a run. tmb
// judges no file write and reads no shell command: git's pre-push hook holds every push, whatever
// was typed, and a step only the Human may take runs only on a terminal.
// A record tmb cannot read denies, so nothing runs unguarded in a project whose record is broken.
import { adoptWorktree, agentNameInPrompt, agentStartLine, currentSpawn, featureNameInPrompt, reviewLine, type SpawnCandidate, type SpawnNameKind, type SpawnNamer, takesReview, taskIdInPrompt, taskStartLine, worktreeReady } from "../tools/handlers/index.ts";
import { frozenRefusal } from "../gates/index.ts";
import { deliverInterruptedRun, joinSubagentConversation, unjoinedHostConversation } from "../session/index.ts";
import { API_BILLING, openProjectStore, hostRole, readNativeRoleModels, readSettings, modelNameOf, modelRulesOf } from "../workspace/index.ts";
import { claimedRunOf, commandPairOf, FINISHED, openRunsOf, ownBillingOf, type RunStart, STOPPED, roleEffort, startBilling, startRunAfter, startTaskRun, subagentRolesOf, takesDetectedBilling, resolveRoleModel, startPair, startsByCommand } from "../team/index.ts";
import { type Actor, type Billing, IN_PROGRESS, LOCAL_PROVIDER, MAIN_AGENT, mainModelOf, OPEN, OPEN_FEATURE_STATES, type ModelUsage, PLANNER_ROLE, ROLES, UNNAMED_AGENT, type RoleName, type OpenResult, type Question, type Run, type RunUsage, type StartOptions, type StopCause, stopDetailOf, type Store, type StoreOpenError, type ToolUse, type UsageSource, REVIEWER, WORKER } from "../record/index.ts";
import type { MissingRequests, RequestReading, RunRequest } from "./model-request.ts";
import { spawnParentEnded, spawnWaitsForReply, waitsForReview } from "./spawn-candidates.ts";
import { openTaskHolding } from "./task-folder.ts";

export { MAIN_AGENT, UNNAMED_AGENT };

export const TMB_EVENT_TYPES = [
  "session-start",
  "before-agent-start",
  "agent-start-failed",
  "after-agent-stop",
  "worker-in-folder",
  "agent-tool-call",
  "main-agent-prompt",
] as const;
export type TmbEventType = (typeof TMB_EVENT_TYPES)[number];


/** What a stop says of its subagent's usage, model and billing, each undefined when its host's file does not say. */
type StopReading = { [Field in "cost" | "usageSource" | "effort" | "provider" | "detectedBilling" | "toolCalls" | "tools"]-?: TmbEvent[Field] | undefined } & RequestReading;

/** Reads a part of a subagent's file, as `TmbEvent.readPart` says. */
type PartReader = (since?: string, until?: string) => Partial<StopReading>;

/** What a part of a file says before it is read: nothing, whatever the whole file said. */
const NOTHING_READ: Partial<StopReading> = {
  cost: undefined, usageSource: undefined, effort: undefined, provider: undefined, detectedBilling: undefined, toolCalls: undefined, tools: undefined, requests: undefined, missingRequests: undefined,
};

/**
 * A subagent that ran in a host's process, as the host's files tell of it, each part null when they do not say: its role, the
 * prompt it started with and when, when it last ended by itself, null when it went on after that, and what it used, in all or in a
 * part of its file, which a stop would have given. Its start, its end and its usage are read only when asked for.
 */
export type HostSubagent = { hostAgentId: string; role: string | null; endedAt: string | null; start: () => { prompt: string | null; at: string | null }; read: PartReader };

/** Gives what reads a part of a subagent's file, as a stop's `readPart` does; null when the file is gone or the subagent's last turn goes on. */
export type EndedAgentReader = (hostAgentId: string) => PartReader | null;

/** A host-neutral event: the same fields whatever host raised it. */
export type TmbEvent = {
  type: TmbEventType;
  fromLocalSession?: true;
  projectDir: string;
  /** The folder the host reports as its project when it differs from the tmb project or current folder. */
  hostProjectDir?: string;
  /** The host's id, as its adapter names it. */
  host: string;
  /** The host's own id for the session the event came from, when the host gives one (trustmybot/tmb#63). */
  hostSessionId?: string;
  /** Parent session when the host identifies a subagent thread separately. */
  parentHostSessionId?: string;
  /** The role of the agent starting or stopping; for any other event, MAIN_AGENT or the subagent the event came from. */
  role: string;
  task?: string;
  /** For an agent stopping: the tokens it used, per model, when its host gives them (trustmybot/tmb#133). For a prompt of the main agent: those its session used before it. */
  cost?: ModelUsage[] | null;
  /** The model requests `cost` is the sum of, and those of the agents started inside the run, each naming its agent. */
  requests?: RunRequest[];
  /** The requests that may be the run's and that its host's files do not give. */
  missingRequests?: MissingRequests[];
  /** For an agent stopping: where its cost came from; a cost with none named is the host's own report (trustmybot/tmb#256). */
  usageSource?: UsageSource;
  /** For an agent stopping: its tool calls in all, and per tool with the characters of their results, when its host's transcript gave them. */
  toolCalls?: number;
  tools?: Record<string, ToolUse>;
  /** For an agent starting or stopping: the effort its start's call names (null when the start explicitly asks for none), or the one its host's transcript says it ran at; a stop's replaces what the start asked for. */
  effort?: string | null;
  /** For an agent stopping: the provider that served its model, in its host's own word, when the host names one (trustmybot/tmb#838). */
  provider?: string;
  /** For an agent stopping: how its host's own session file says it was billed, when it says so. */
  detectedBilling?: Billing;
  /** For an agent starting, or a prompt of the main agent: the model its host was asked to run it on, when the event names one (trustmybot/tmb#834). */
  requestedModel?: string;
  /** For an agent starting on no model its call names: the model its agent file names, recorded as the one asked for. */
  agentFileModel?: string;
  /** Model the host reports for the session invoking a subagent. */
  sessionModel?: string;
  /**
   * For an agent starting: the name of the configured agent the host starts, when it names one (trustmybot/tmb#411).
   * For any event of the main agent: the configured agent its host says the session was started as.
   */
  runner?: string;
  /** For an agent stopping: when the turn that stopped began, and when it ended once its host's file says so. A host that names none has every stop judged as its run's own. */
  turn?: { startedAt: string; endedAt?: string };
  /** For an agent stopping whose host keeps all its turns in one file: what the file says from `since` to `until`, both included, each open when left out; a field it leaves out is one the part does not say. */
  readPart?: PartReader;
  /** For an agent stopping: the prompt it started with, when its host gives it; the stop is matched to its run by what it names. */
  prompt?: string;
  /** For an agent whose run was open when its host's process ended: that run, which is known, so nothing is matched, and when the agent had ended by itself, null when it was killed. */
  endedProcess?: { runId: string; agentEndedAt: string | null };
  /** For an agent whose start failed: the host's words for why. */
  error?: string;
  /**
   * The host's own id for the subagent the event came from, when the host gives one: a stop records it
   * on the run it ends, and a later tool call of the same subagent reopens that run (trustmybot/tmb#736).
   */
  hostAgentId?: string;
  /**
   * For a subagent's tool call: true when it is the subagent's start, raised by a host whose stop
   * cannot name its run's task. A start that reopens no run binds the subagent to the newest open run of
   * its role, in its session, that names no subagent yet, so its stop ends that run among several open ones.
   */
  started?: boolean;
  /** A host's resolved spawn target. Null means it uses named spawns, with no verified target here. */
  spawn?: SpawnCandidate | null;
  spawnLabel?: string;
  /** A named start as supplied by the host, resolved in the transaction that registers the run. */
  spawnRequest?: { kind: SpawnNameKind; name: string | null; namer: SpawnNamer };
  /** For a prompt of the main agent: the folder its session works in, which must be the task's worktree for it to be the task's worker. */
  folder?: string;
  /** For a prompt of the main agent: the id of tmb's own start of the host, when its start line came from tmb and not from the prompt. */
  startId?: string;
  /** For such a start: the record's id of the session it was made from, when the record holds it. */
  startedFrom?: string;
  /** For such a start that the user's own API key pays for: its billing, which wins over the host's on the run and the session. */
  billing?: Billing;
  /** For such a start: how its host's command was built, kept on the run for a start that continues it (trustmybot/tmb#1167). */
  startOptions?: StartOptions;
  /** For such a start that goes on with an answer: the question, whose run the session claimed before. */
  resumes?: string;
  /** For a worker naming its task: true when the call closes the task, which only that task's worker may do. */
  closing?: boolean;
  /**
   * What is about to happen: the start prompt of an agent starting or of one whose
   * start failed, or the role of one stopping; for a worker naming its task, the folder it works in;
   * for a subagent's call of a tmb tool, the tool's name; for a prompt of the main agent, the prompt, of which
   * only a start line it opens with is recorded.
   */
  action: string;
};

/**
 * A deny always says why; an allow may. A worker's close denied from inside another open task's
 * worktree names that task as `worktreeOwner`, so a host tells the ownership deny from any other.
 * `claimed` is true when the prompt judged made its session a worker's, a reviewer's or a created role's.
 * `keepReason` is true on an allow whose reason the record keeps, as it does a refusal's: one given without applying the gate's rules, or one
 * that turned down the claim of a start line.
 */
export type Decision = { decision: "allow"; reason?: string; claimed?: true; keepReason?: true } | { decision: "deny"; reason: string; worktreeOwner?: string };

/** The action of a later prompt of a session that claimed a run. */
const PROMPT = "prompt";
const CANCELED = "canceled" satisfies StopCause;
const INPUT_REQUIRED = "input_required" satisfies StopCause;
const PROCESS_ENDED = "its host session ended while it ran";
const NO_RULE_DENIES = "no rule denies it";

/** Opens the project's record; the gate's one way to it, so a test can pass its own. */
export type OpenRecord = (projectDir: string, options: { create: boolean }) => OpenResult;

function message(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
}

function unreadableRecord(error: StoreOpenError): Decision {
  // The message of a record tmb may not write ends in its own fix.
  if (error.failure === "unwritable") return { decision: "deny", reason: `tmb cannot open the project's record, so it allows nothing: ${message(error)}.` };
  const remedy = error.failure === "newer" ? "upgrade tmb to work in this project" : "repair or move the record so tmb can read it";
  return { decision: "deny", reason: `tmb cannot read the project's record, so it allows nothing: ${message(error)}. To go on, ${remedy}.` };
}

/**
 * The actor a decision is recorded under. A session's main agent (`main`) writes in the role its session
 * has, a created one too. A subagent that is not a tmb role works inside the planner's session, so its
 * decisions are the planner's; the recorded event keeps the role the host named. It names the session
 * the event came from, when the host gave one.
 */
function actorOf(event: TmbEvent, session: string | null, main: boolean): Actor {
  const role: RoleName = main || (ROLES as readonly string[]).includes(event.role) ? event.role : PLANNER_ROLE;
  return session === null ? { kind: "agent", role, host: event.host } : { kind: "agent", role, host: event.host, session };
}

/**
 * The `sessions` row of the session the event came from: the row the host's session start opened,
 * or one opened now when no start was seen, with what tmb's own start of the session's host says of it: the
 * role, else the host's, its billing, and the session it was started from. Null when the host gave no id, or
 * when finding or opening the row fails: the gate's answer must not hang on the sessions write, so
 * the event is then decided and recorded as one with no session.
 */
export function eventSession(store: Store, host: string, hostSessionId: string | undefined, start: { role?: RoleName; billing?: Billing; parentId?: string } = {}): string | null {
  if (hostSessionId === undefined || hostSessionId.trim() === "") return null;
  try {
    return store.sessions.factsOf(host, hostSessionId)?.id ?? store.openSession({ host, hostSessionId, role: start.role ?? hostRole(store, host), parentId: start.parentId, billing: startBilling(store, host, { own: start.billing }) });
  } catch {
    return null;
  }
}

/** The host's id of the planner's session the event came from; undefined when the host gave none. */
const sessionIdOf = (event: TmbEvent): string | undefined => event.parentHostSessionId ?? event.hostSessionId;

/** The `sessions` row of the session the event came from, read only: null when the host gave no id or no row is open for it. */
function existingSession(store: Store, event: TmbEvent): string | null {
  const hostSessionId = sessionIdOf(event);
  if (hostSessionId === undefined || hostSessionId.trim() === "") return null;
  return store.sessions.factsOf(event.host, hostSessionId)?.id ?? null;
}

function recordedEvent(event: TmbEvent): string {
  return JSON.stringify({ type: event.type, role: event.role, task: event.task, action: event.action, ...(event.closing === true ? { closing: true } : {}), ...(event.hostAgentId === undefined ? {} : { hostAgentId: event.hostAgentId }) });
}

/** What a stop names of its run, in words: its task, its feature branch, or both. */
function describeTarget(target: { taskId?: string; featureId?: string }): string {
  const parts = [...(target.taskId === undefined ? [] : [`task ${target.taskId}`]), ...(target.featureId === undefined ? [] : [`feature branch ${target.featureId}`])];
  return parts.join(" and ");
}

/**
 * The model a stop's transcript shows did most of its run's work (mainModelOf). Null when the stop's
 * cost is not from its transcript, or holds no model (trustmybot/tmb#411).
 */
function transcriptModel({ cost, usageSource }: Partial<StopReading>): string | null {
  return cost && usageSource === "transcript" ? mainModelOf(cost) : null;
}

/**
 * What a stop says of its run's usage (trustmybot/tmb#256): the source the host named for its cost,
 * the host's own report for a cost with none named, not measured when it carried no cost; and its
 * tool calls when the host counted them.
 */
function usageOfStop({ cost, usageSource, toolCalls, tools }: Partial<StopReading>): RunUsage {
  return { usageSource: cost ? (usageSource ?? "host_report") : "not_measured", ...(toolCalls === undefined ? {} : { toolCalls }), ...(tools === undefined ? {} : { tools }) };
}

/** The requests of a stop's reading, for the write of its cost. */
const requestsIn = ({ requests, missingRequests }: Partial<StopReading>): RequestReading => ({ ...(requests === undefined ? {} : { requests }), ...(missingRequests === undefined ? {} : { missingRequests }) });

/** Whether two costs hold the same tokens of each kind. */
function sameTokens(a: readonly ModelUsage[], b: readonly ModelUsage[]): boolean {
  const sum = (cost: readonly ModelUsage[], key: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens") => cost.reduce((tokens, usage) => tokens + usage[key], 0);
  return (["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const).every((key) => sum(a, key) === sum(b, key));
}

/** Stores who served the model of a stopped agent's run and how the run was billed, each as far as its host says it; `session` is the one asked about for a run that names none. Called before the stop's cost is written, whose requests take both from the run. */
function saveServedBy(store: Store, actor: Actor, runId: string, { provider, detectedBilling }: Partial<StopReading>, session: string | null): void {
  store.setRunProvider(actor, runId, provider);
  const run = store.getRun(runId);
  if (run?.provider !== LOCAL_PROVIDER && takesDetectedBilling(store, run?.sessionId ?? session)) store.setRunBilling(actor, runId, detectedBilling);
}

/** Whether the subagent of the run `earlier` went on to `later` by naming its task (openNamedTaskRun), so `later` takes all that was written after the end of `earlier`. */
const wentOnTo = (store: Store, earlier: Run, later: Run): boolean => earlier.taskId !== later.taskId || store.runs.isOpenedByCall(later.id);

/**
 * From when a file that holds all the turns of the subagent `hostAgentId` is of `run`, so nothing counts on two runs: a later run
 * than its first takes what was written since that run's start, and after the end of the run before it, which a second start may
 * have ended while its agent was still in a turn. One the subagent's own call opened takes all that was written after that
 * one's end, as its agent was at work before the call that opened it. Undefined for its first run, which takes the file from its beginning.
 */
function ownPartStart(store: Store, run: Run, host: string, hostAgentId: string): string | undefined {
  const startedAt = Date.parse(run.startedAt);
  const previous = store.agentRuns(run.role, host, hostAgentId).findLast((each) => each.id !== run.id && Date.parse(each.startedAt) <= startedAt);
  if (previous === undefined) return undefined;
  // The end may be the time of the last usage the previous run holds, so its own part begins a millisecond later.
  const afterPrevious = previous.endedAt === null ? startedAt : Date.parse(previous.endedAt) + 1;
  return new Date(wentOnTo(store, previous, run) ? afterPrevious : Math.max(startedAt, afterPrevious)).toISOString();
}

/** Up to when that file is of the ended `run`: to the start of the subagent's next run, or to its own end when the subagent's own call opened the next one, which takes the rest. Undefined when it has no next run. */
function ownPartEnd(store: Store, run: Run, host: string, hostAgentId: string): string | undefined {
  const next = store.agentRuns(run.role, host, hostAgentId).find((each) => each.startedAt > run.startedAt);
  if (next === undefined) return undefined;
  return wentOnTo(store, run, next) && run.endedAt !== null ? run.endedAt : new Date(Date.parse(next.startedAt) - 1).toISOString();
}

const tokensOf = (usage: readonly ModelUsage[]): number => usage.reduce((sum, model) => sum + model.inputTokens + model.outputTokens + model.cacheReadTokens + model.cacheWriteTokens, 0);

/** What a run's own requests used, which a reading of its agent is held against; null when nothing measured it. */
const heldUsage = (store: Store, runId: string): ModelUsage[] | null => (store.runs.isMeasured(runId) ? (store.modelRequests.ownUsageOf({ of: "run", id: runId }) ?? []) : null);

/** Whether the run was reopened after its usage was last told, so it went on to work that its usage lacks. */
function wentOnUnmeasured(store: Store, runId: string): boolean {
  const events = store.history(runId);
  const lastTold = events.findLastIndex(({ data }) => data.usage_source != null);
  // Only a reopening writes an empty end on a run that a stop measured.
  return lastTold !== -1 && events.slice(lastTold + 1).some(({ data }) => data.ended_at === null);
}

/** Gives an ended run whose usage nothing told, or that went on after it, its own part of its subagent's file when that holds more than the run; one whose part says no usage is left as it is. */
function measureOwnPart(store: Store, actor: Actor, run: Run, hostAgentId: string, host: string, session: string | null, readPart: PartReader): void {
  const reading = readPart(ownPartStart(store, run, host, hostAgentId), ownPartEnd(store, run, host, hostAgentId));
  const { cost, effort } = reading;
  if (cost == null) return;
  store.transaction(() => {
    const held = store.getRun(run.id);
    // Another hook may have measured or reopened it since the run was read.
    if (held === null || held.endedAt === null) return;
    const isUntold = held.usageSource === null && !store.runs.isMeasured(run.id);
    if (!isUntold && !(wentOnUnmeasured(store, run.id) && tokensOf(cost) > tokensOf(heldUsage(store, run.id) ?? []))) return;
    saveServedBy(store, actor, run.id, reading, session);
    store.setRunCost(actor, run.id, cost, usageOfStop(reading), transcriptModel(reading), hostAgentId, effort, requestsIn(reading));
  });
}

/** The effort a start asks for: the one its call names, else its role's on the host. A settings file tmb cannot read gives none, as it must not stop the start. */
function askedEffort(store: Store, event: TmbEvent): string | undefined {
  if (event.effort !== undefined) return event.effort ?? undefined;
  try {
    return roleEffort(store, event.host, event.role);
  } catch {
    return undefined;
  }
}

/**
 * What tmb's own command for a claimed run's role asks for on its host: that role's agent, on the model and
 * effort the command names. A settings file tmb cannot read gives the agent alone, as it must not stop the claim.
 */
function askedByCommand(store: Store, event: TmbEvent): RunStart {
  try {
    const role = subagentRolesOf(store, event.host).find(({ name }) => name === event.role);
    const { model, effort } = role === undefined ? {} : commandPairOf(event.host, role);
    return { runner: event.role, ...(model === undefined ? {} : { requestedModel: model }), ...(effort === undefined ? {} : { effort }) };
  } catch {
    return { runner: event.role };
  }
}

/** The run whose session the start `startId` may continue with the answer to `questionId`; null when the question has no answer, waits for nothing any more, or is kept for another start. */
export function answeredRunOf(store: Store, questionId: string, startId: string | undefined): string | null {
  const question = store.questions.get(questionId);
  const reserved = store.questions.reservation(questionId);
  if (reserved !== null && reserved.startId !== startId) return null;
  return question === null || question.answer === null || store.questions.over(question) !== null ? null : question.runId;
}

/** What the start of an agent says of the run it opens in `session`; for a main session's claim, what its host does not say comes from tmb's own command. */
function runStart(store: Store, event: TmbEvent, session: string | null): RunStart {
  const command: RunStart = event.type === "main-agent-prompt" ? askedByCommand(store, event) : {};
  const effort = event.effort !== undefined ? (event.effort ?? undefined) : (command.effort ?? askedEffort(store, event));
  const requestedModel = event.requestedModel ?? event.agentFileModel ?? command.requestedModel;
  const runner = event.runner ?? command.runner;
  const billing = event.billing ?? ownBillingOf(store, session);
  return {
    ...(effort === undefined ? {} : { effort }),
    ...(requestedModel === undefined ? {} : { requestedModel }),
    ...(runner === undefined ? {} : { runner }),
    ...(billing === undefined ? {} : { billing }),
    ...(event.spawnLabel === undefined ? {} : { spawnName: event.spawnLabel }),
    ...(event.resumes === undefined ? {} : { resumedFrom: store.questions.get(event.resumes)!.runId }),
  };
}

/** The task states in which a reviewer's run on a task still has work: the task is being made or awaits its review. */
const REVIEWABLE_TASK_STATES: readonly string[] = [IN_PROGRESS, "in_review"];

/**
 * The run a subagent's call reopens (trustmybot/tmb#736): the run of its role that this same subagent's
 * stop ended, when the host resumed it after that stop. Null when the event names no subagent, its role
 * keeps no runs, no stop of it ended one, the event is of a session of another planner than the run's, or the run
 * has moved on: a newer run of its role names the same task and feature branch, or its task or feature branch is
 * past the work the run did. A worker's or a created role's task must still be in progress; a reviewer's task in
 * progress or in review, and its feature branch open.
 */
function keepsRuns(store: Store, role: string): boolean {
  return role === WORKER || role === REVIEWER || isCreatedRole(store, role);
}

/** True for a role the project created and has not deleted (trustmybot/tmb#437): its start line names it alone, and only a freeze and its own range gate its start. */
function isCreatedRole(store: Store, role: string): boolean {
  return store.listRoles().some((created) => created.name === role);
}

function reopenableRun(store: Store, event: TmbEvent): Run | null {
  const run = resumableRun(store, event);
  if (run === null) return null;
  const isFromSession = event.spawn !== undefined || sessionIdOf(event) !== undefined;
  return isFromSession && !store.conversations.isSamePlanner(run.sessionId, existingSession(store, event)) ? null : run;
}

/** The run `reopenableRun` gives, whichever planner's session the event is of. */
function resumableRun(store: Store, event: TmbEvent): Run | null {
  if (event.hostAgentId === undefined) return null;
  const role = event.role;
  if (!keepsRuns(store, role)) return null;
  const run = store.agentStoppedRun(role, event.host, event.hostAgentId);
  if (run === null || run.stopCause === "not_started" || store.hasLaterRun(run)) return null;
  if (!agentMatchesSpawn(store, event, run)) return null;
  // The subagent went on to another task, whose run is its newest.
  if (store.agentRun(role, event.host, event.hostAgentId)?.id !== run.id) return null;
  // A prompt goes on with an answer in a run of its own; a tool's call comes from the process that asked, whose work goes on.
  if (run.stopCause === INPUT_REQUIRED && event.action === PROMPT) return null;
  if (run.taskId !== null) {
    const state = store.getTask(run.taskId)?.state;
    const live = run.role === REVIEWER ? REVIEWABLE_TASK_STATES : [IN_PROGRESS];
    if (state === undefined || !live.includes(state)) return null;
  }
  if (run.featureId !== null) {
    const state = store.getFeature(run.featureId)?.state;
    const live: readonly string[] = run.role === REVIEWER ? OPEN_FEATURE_STATES : [OPEN];
    if (state === undefined || !live.includes(state)) return null;
  }
  return run;
}

/**
 * The run a subagent's start binds it to: the newest open run of its role that the planner of the event's session
 * started on its host and that names no subagent yet. Null when the event is no start, names no
 * subagent or session, its role keeps no runs, or a run already names the subagent, as on a resume.
 */
function runOnSpawn(run: Run, spawn: SpawnCandidate): boolean {
  return spawn.kind === "task" ? run.taskId === spawn.id : run.featureId === spawn.id;
}

function runMatchesSpawn(store: Store, event: TmbEvent, run: Run): boolean {
  if (event.spawnLabel === undefined) return event.spawn == null || runOnSpawn(run, event.spawn);
  const name = store.runs.spawnName(run.id);
  return name === null ? event.spawn != null && runOnSpawn(run, event.spawn) : name === event.spawnLabel;
}

/** Whether the event's spawn is that of the subagent `run` names: the run of a follow-up turn holds no name or another start's, so its first run tells. */
function agentMatchesSpawn(store: Store, event: TmbEvent, run: Run): boolean {
  const first = event.hostAgentId === undefined ? undefined : store.agentRuns(event.role, event.host, event.hostAgentId)[0];
  return runMatchesSpawn(store, event, first ?? run);
}

function unresolvedSpawnRun(store: Store, event: TmbEvent, session: string | null): Run | null {
  if (session === null || event.hostAgentId === undefined) return null;
  const runs = store.runs.unresolvedAgentRuns(event.role, event.host, session).filter((run) => runMatchesSpawn(store, event, run));
  return runs.length === 1 ? runs[0]! : null;
}

function bindableRun(store: Store, event: TmbEvent, session: string | null): Run | null {
  if (event.started !== true || event.hostAgentId === undefined || session === null) return null;
  if (!keepsRuns(store, event.role)) return null;
  if (store.agentRun(event.role, event.host, event.hostAgentId) !== null) return null;
  if (event.spawn === undefined) return store.unboundOpenRun(event.role, event.host, session);
  const run = unresolvedSpawnRun(store, event, session);
  return run?.endedAt === null && !spawnParentEnded(store, session) ? run : null;
}

/** Whether a subagent's tool call reopens or binds a run, as the record groups the sessions now. */
function changesRun(store: Store, event: TmbEvent): boolean {
  return reopenableRun(store, event) !== null || bindableRun(store, event, existingSession(store, event)) !== null;
}

/** Whether a subagent's event may be about a run of a conversation its session is not joined to yet: any but a tool call that neither starts the subagent nor finds a run of it to resume. */
function mayMatchRun(store: Store, event: TmbEvent): boolean {
  return event.type !== "agent-tool-call" || (keepsRuns(store, event.role) && (event.started === true || resumableRun(store, event) !== null));
}

/**
 * The start line a main agent's prompt opens with, and the role it starts; null when its first line is none.
 * A created role's carries the prompt's task_id= line too, which its run may name.
 */
function startLineOf(store: Store, prompt: string): { role: RoleName; line: string } | null {
  const first = prompt.trimStart().split(/\r?\n/u, 1)[0]!;
  const taskId = first.startsWith(taskStartLine("")) ? taskIdInPrompt(first) : null;
  if (taskId !== null) return { role: WORKER, line: taskStartLine(taskId) };
  const agent = agentNameInPrompt(first);
  if (agent !== null) {
    const named = taskIdInPrompt(prompt);
    return isCreatedRole(store, agent) ? { role: agent, line: `${agentStartLine(agent)}${named === null ? "" : `\n${taskStartLine(named)}`}` } : null;
  }
  const feature = first.startsWith(reviewLine("")) ? featureNameInPrompt(first) : null;
  return feature === null ? null : { role: REVIEWER, line: reviewLine(feature) };
}

/** The role a start line starts; null for a text that opens with none. */
export function startLineRole(store: Store, line: string): RoleName | null {
  return startLineOf(store, line)?.role ?? null;
}

/** Whether a start line names work this record holds: a task, a feature branch, or a role the project created. */
export function startLineInRecord(store: Store, line: string): boolean {
  const start = startLineOf(store, line);
  if (start === null) return false;
  if (start.role === WORKER) return store.getTask(taskIdInPrompt(start.line)!) !== null;
  return start.role !== REVIEWER || store.findFeature(featureNameInPrompt(start.line)!) !== null;
}

/** Whether a main agent's prompt is its session's first: none was judged before it, and no model has answered in the session. */
function isFirstPrompt(store: Store, event: TmbEvent): boolean {
  if (event.hostSessionId === undefined || event.hostSessionId.trim() === "" || (event.cost ?? []).length > 0) return false;
  const session = store.sessions.factsOf(event.host, event.hostSessionId);
  return session === null || (!store.modelRequests.hasRequests({ of: "session", id: session.id }) && !store.hasSessionDecision(session.id, event.type));
}

/**
 * An event of a main session that claimed a run, as that run's own agent's: its role, and the session's id
 * where a subagent's event names the subagent, so the rules on a subagent's stop, resume and folder hold for
 * it. A later prompt of it is then a call that may reopen its run. Any other event as it is.
 */
function asClaimedRun(store: Store, event: TmbEvent): TmbEvent {
  if (event.role !== MAIN_AGENT || event.hostSessionId === undefined) return event;
  const run = claimedRunOf(store, event.host, event.hostSessionId);
  if (run === null) return event;
  return { ...event, role: run.role, hostAgentId: event.hostSessionId, ...(event.type === "main-agent-prompt" ? { type: "agent-tool-call", action: PROMPT } : {}) };
}

/**
 * The role a main agent's event is judged in when its session claimed no run: the role the host says the
 * session was started as, when that is a worker's, a reviewer's or a created role's, else the host's own.
 */
function mainAgentRole(store: Store, event: TmbEvent): RoleName {
  return startedAsRole(store, event) ? event.runner! : hostRole(store, event.host);
}

/** Whether the host says a main agent's session was started as a role that keeps runs. */
function startedAsRole(store: Store, event: TmbEvent): boolean {
  return event.role === MAIN_AGENT && event.runner !== undefined && keepsRuns(store, event.runner);
}

function howToStart(): string {
  return `Start the task first with the task_start tool, then start the worker with the ${taskStartLine("<id>")} line from its brief in the start prompt.`;
}

/** The rules for one event, read against the record it is recorded in. */
class EventRules {
  private readonly actor: Actor;
  /** The run the event started or is about, once a rule knows it; the gate's answer names it (trustmybot/tmb#406). */
  run: string | null = null;

  constructor(
    private readonly store: Store,
    private event: TmbEvent,
    private readonly session: string | null,
    main: boolean,
  ) {
    this.actor = actorOf(event, session, main);
  }

  /** The decision for the event; with a run to start or end, that run's start or end is recorded too. */
  decide(): Decision {
    const { event } = this;
    if (event.type === "before-agent-start" && event.spawn !== undefined) {
      const refusal = this.namedSpawnRefusal(event.spawn);
      if (refusal !== null) return { decision: "deny", reason: refusal };
    }
    if (event.role === UNNAMED_AGENT && event.type === "before-agent-start") {
      return { decision: "allow", reason: "finding: the host did not say which agent is starting, so tmb could not apply a role's rules to its start", keepReason: true };
    }
    if (event.type === "main-agent-prompt") return this.claim();
    if (event.endedProcess !== undefined) return this.endWithProcess(event.endedProcess.runId);
    const created = isCreatedRole(this.store, event.role);
    if ((event.role === WORKER || event.role === REVIEWER || created) && event.type === "before-agent-start") {
      const checked = this.nativeStart();
      if ("decision" in checked) return checked;
      if (created) return this.createdStart(event.role, checked);
      return event.role === WORKER ? this.workerStart(checked) : this.reviewerStart(checked);
    }
    if ((event.role === WORKER || event.role === REVIEWER) && event.type === "after-agent-stop") return this.runStop(event.role);
    if ((event.role === WORKER || event.role === REVIEWER) && event.type === "agent-start-failed") return this.startFailed(event.role);
    if (event.type === "agent-tool-call") return this.reopen() ?? this.bind() ?? { decision: "allow", reason: "no run of this subagent to reopen" };
    if (event.role === WORKER && event.type === "worker-in-folder") {
      const reopened = this.reopen();
      const answer = this.workerInFolder();
      const opened = reopened ?? (answer.decision === "allow" ? (this.bindNamedTaskRun() ?? this.openNamedTaskRun()) : null);
      return opened === null ? answer : { ...answer, reason: `${opened.reason}; ${answer.reason ?? NO_RULE_DENIES}` };
    }
    if (created) {
      if (event.type === "after-agent-stop") return this.runStop(event.role);
      if (event.type === "agent-start-failed") return this.startFailed(event.role);
    }
    return { decision: "allow" };
  }

  private namedSpawnRefusal(spawn: SpawnCandidate | null): string | null {
    const { event, store } = this;
    const deny = "This name does not identify a current start for the requested role.";
    if (spawn === null || this.session === null) return deny;
    if (spawn.kind === "task") {
      if (event.role !== WORKER || store.getTask(spawn.id)?.title !== spawn.title) return deny;
    } else {
      const feature = store.getFeature(spawn.id);
      if (event.role !== REVIEWER || feature === null || feature.name !== spawn.title) return deny;
      if (!takesReview(feature)) return `The branch “${spawn.title}” is ${feature.state} and no longer takes reviews.`;
    }
    if (spawnWaitsForReply(store, spawn, event.host)) return `“${spawn.title}” is waiting for a user reply.`;
    const elsewhere = store.openRuns(event.role, spawn.kind === "task" ? spawn.id : undefined)
      .some((run) => run.host === event.host && runOnSpawn(run, spawn) && !store.conversations.isSamePlanner(run.sessionId, this.session) &&
        (!spawnParentEnded(store, run.sessionId) || store.boundAgentId(run.id) !== null));
    return elsewhere ? `A ${event.role} already has an open run on “${spawn.title}” in another session.` : null;
  }

  /**
   * Reopens the run this subagent's stop ended, when the host resumed it (trustmybot/tmb#736), so the
   * checks that need an open run see it open and its next stop ends it again; null when there is none.
   */
  private reopen(): { decision: "allow"; reason: string } | null {
    const run = reopenableRun(this.store, this.event);
    if (run === null) return null;
    this.store.reopenRun(this.actor, run.id, this.event.hostAgentId!);
    this.run = run.id;
    return { decision: "allow", reason: `${run.role} run ${run.id} reopened: the host resumed the subagent ${this.event.hostAgentId} whose stop ended it` };
  }

  /**
   * Binds a worker subagent that no run names to the one open run on the task it names: a worker reads its own brief before
   * anything else, so its first such call says which run is its own, and no later one changes that. When the task is not its
   * own after all, its stop says so (settleFirstCall). Null when there is no such run of its host and planner that names no subagent.
   */
  private bindNamedTaskRun(): { decision: "allow"; reason: string } | null {
    const { store, event } = this;
    const { hostAgentId, host, task } = event;
    if (task === undefined || hostAgentId === undefined || hostAgentId === event.hostSessionId || this.session === null) return null;
    if (store.agentRun(WORKER, host, hostAgentId) !== null) return null;
    const open = store.openRuns(WORKER, task);
    const run = open[0];
    if (run === undefined || open.length > 1 || run.host !== host || !this.isOfPlanner(run) || store.runs.namedAgent(run.id) !== null) return null;
    store.bindRunAgent(this.actor, run.id, hostAgentId, undefined, undefined, "first_call");
    this.run = run.id;
    return { decision: "allow", reason: `worker run ${run.id} bound to the subagent ${hostAgentId}, whose first call names its task` };
  }

  /**
   * Sets right a run that a first call bound to the wrong subagent, once the stop of a worker subagent, or the end of its host's process,
   * tells the task it was started for. A subagent that named another's task first leaves that run to its own agent, and one
   * whose run another took that way gets it back. Its own run is the newest on its task, from before its first call, that no
   * subagent is known to be of. `startedAt` is when the subagent started, when its host's files say so: a run of a later start is not its.
   * Changes nothing for a subagent whose start or first call named the right run.
   */
  settleFirstCall({ taskId }: { taskId?: string }, startedAt?: string): void {
    const { store, actor, event, session } = this;
    const { hostAgentId, host } = event;
    if (taskId === undefined || hostAgentId === undefined || session === null) return;
    const runs = store.agentRuns(WORKER, host, hostAgentId);
    const wrong = runs.find((run) => (run.taskId !== taskId || (startedAt !== undefined && run.startedAt > startedAt)) && store.runs.namedAgent(run.id)!.byFirstCall);
    // Runs that its calls opened follow one it was bound to, which another subagent may have got back since.
    if (wrong === undefined && !runs.every((run) => store.runs.isOpenedByCall(run.id))) return;
    const before = startedAt ?? (wrong === undefined ? runs[0]?.startedAt : store.runs.namedAgent(wrong.id)!.at);
    const own = store.listTaskRuns(taskId).findLast((run) =>
      run.role === WORKER && run.host === host && run.stopCause !== "not_started" && this.isOfPlanner(run) &&
      (before === undefined || run.startedAt <= before) && (store.runs.namedAgent(run.id)?.byFirstCall ?? true));
    const holder = own === undefined ? null : store.runs.namedAgent(own.id);
    // With no run taken by a wrong call, the stop's own rules find the run.
    if (runs.length === 0 && holder === null) return;
    if (wrong !== undefined) store.runs.releaseRunAgent(actor, wrong.id, hostAgentId);
    if (own === undefined) return;
    if (holder !== null) store.runs.releaseRunAgent(actor, own.id, holder.hostAgentId);
    store.bindRunAgent(actor, own.id, hostAgentId);
  }

  /**
   * Opens a run on the task a worker subagent names, when the one it was on is over: its planner resumed it, or told it, to do another,
   * or the same one again after its close, when the task is back in progress.
   * The run resumes the subagent's newest one and is bound to the subagent, as its stop still carries the first start's prompt. Null,
   * and no run, when the subagent has no such run or is still on its own task, when the named task is not in progress, has no worktree
   * or has an open worker's run, and during a freeze. A session that claimed a run is no subagent, and its transcript is read otherwise.
   */
  private openNamedTaskRun(): { decision: "allow"; reason: string } | null {
    const { store, actor, event } = this;
    const { hostAgentId } = event;
    if (event.task === undefined || hostAgentId === undefined || hostAgentId === event.hostSessionId) return null;
    const task = store.getTask(event.task);
    if (task === null || task.state !== IN_PROGRESS || !worktreeReady(task) || store.activeFreeze() !== null || store.openRuns(WORKER, task.id).length > 0) return null;
    const earlier = store.agentRun(WORKER, event.host, hostAgentId);
    if (earlier === null || earlier.taskId === null || earlier.stopCause === "not_started" || !this.isOfPlanner(earlier)) return null;
    // On the same task only a close ends the work; a run that a stop ended is reopened, unless another worker took the task over.
    if (earlier.taskId === task.id ? earlier.outcome !== FINISHED : store.getTask(earlier.taskId)?.state === IN_PROGRESS) return null;
    const { runner, effort, billing } = earlier;
    const runId = store.appendRun(actor, { role: WORKER, taskId: task.id, runner, effort, billing, resumedFrom: earlier.id });
    store.bindRunAgent(actor, runId, hostAgentId, undefined, undefined, "opened");
    this.run = runId;
    return { decision: "allow", reason: `worker run ${runId} opened on “${task.title}”: the subagent ${hostAgentId} of the ended run ${earlier.id} went on to it` };
  }

  /** Binds a starting subagent to its run (bindableRun); null when there is none to bind. */
  private bind(): { decision: "allow"; reason: string } | null {
    const run = bindableRun(this.store, this.event, this.session);
    if (run === null) return null;
    this.store.bindRunAgent(this.actor, run.id, this.event.hostAgentId!);
    this.run = run.id;
    return { decision: "allow", reason: `${run.role} run ${run.id} bound to the subagent ${this.event.hostAgentId} that started for it` };
  }

  /**
   * A created role's agent may start on any work (trustmybot/tmb#437): only a freeze denies it here, like any
   * agent start, and the role's `range`, when it has one, before this. Its start is recorded as a run of that role, naming the task of its
   * prompt's task_id= line when that task is open.
   */
  private createdStart(role: RoleName, event = this.event): Decision {
    const frozen = this.frozen(`a ${role}'s start`);
    if (frozen !== null) return frozen;
    const openTask = this.createdRunTask(this.event.action);
    const start = runStart(this.store, event, this.session);
    const billing = startBilling(this.store, event.host, { own: start.billing, session: this.session });
    const runId = this.store.appendRun(this.actor, { role, ...(openTask === undefined ? {} : { taskId: openTask }), ...start, billing });
    this.run = runId;
    return { decision: "allow", reason: `${role} run ${runId} started${openTask === undefined ? "" : ` on open task ${openTask}`}` };
  }

  /** The task a created role's run names for this prompt: its task_id= line's task, only when that task is open. */
  private createdRunTask(prompt: string): string | undefined {
    const task = this.promptTask(prompt);
    return task !== null && task.state === IN_PROGRESS ? task.id : undefined;
  }

  /** The task of the prompt's task_id= line, in any state, or null when it names none in the record. */
  private promptTask(prompt: string) {
    const taskId = taskIdInPrompt(prompt);
    return taskId === null ? null : this.store.getTask(taskId);
  }

  /** Record the pair the host starts with, and enforce the role's `range` when it has one. */
  private nativeStart(): TmbEvent | Decision {
    const event = this.event;
    const { host, role, projectDir, folder, hostProjectDir, requestedModel, effort, sessionModel } = event;
    const requiresSettings = event.fromLocalSession || (event.billing ?? ownBillingOf(this.store, this.session)) === API_BILLING;
    const models = requiresSettings ? readSettings(this.store).role_models : readNativeRoleModels(this.store);
    const preference = models?.[host]?.[role];
    const bounded = preference?.range !== undefined;
    const rules = modelRulesOf(host);
    if (!bounded && (event.fromLocalSession || rules.agentFileWins !== true)) return event;
    const command = `Use the brief's startOn command or \`tmb role start ${role} --host ${host}\` with its start line and a pair within the role's range.`;
    const deny = (reason: string): Decision => ({ decision: "deny", reason: `${reason} ${command}` });
    if (bounded && (startsByCommand(preference) || event.fromLocalSession)) return deny(`The configured ${role} must start in its own host session to keep its model, effort, server and billing.`);
    const source = { projectDir, folder, hostProjectDir, sessionModel };
    const file = rules.nativeModelPair?.(source, role);
    if (!bounded) {
      if (file === undefined) return event;
      return {
        ...event,
        ...(file.model === undefined ? {} : { requestedModel: file.model }),
        ...(file.effort === undefined ? {} : { effort: file.effort }),
      };
    }
    const winning = rules.agentFileWins === true ? file : undefined;
    const model = winning?.model ?? requestedModel ?? file?.model;
    const level = winning?.effort ?? (effort === null ? undefined : effort ?? file?.effort);
    if (model === undefined || (requestedModel !== undefined && file === undefined && effort === undefined)) {
      return deny(`The ${role}'s native start does not establish its model and effort.`);
    }
    if (requestedModel !== undefined && requestedModel !== model) {
      const idOf = (name: string): string => {
        const resolved = resolveRoleModel(host, { model: name }, source);
        return "error" in resolved ? name : resolved.pair.model;
      };
      if (idOf(requestedModel) !== idOf(model)) return deny(`The ${role}'s agent file names "${model}", and the start would run on it and not on "${requestedModel}".`);
    }
    const actual = startPair(host, role, preference, { model, ...(level === undefined ? {} : { effort: level }) }, source);
    if ("error" in actual) return deny(actual.error);
    const named = requestedModel ?? model;
    if (actual.pair.model !== named && rules.modelAlias?.(modelNameOf(named).name, source, level) === undefined) {
      return deny(`The native start must name the resolved model "${actual.pair.model}".`);
    }
    if (requestedModel === undefined) {
      const preferred = startPair(host, role, preference, preference, source);
      if ("error" in preferred) return deny(preferred.error);
      if (preferred.pair.model !== actual.pair.model || (effort === undefined && preferred.pair.effort !== actual.pair.effort)) {
        return deny(`The loaded ${role} agent file does not supply its current preferred pair.`);
      }
    }
    return { ...event, requestedModel: actual.pair.model, effort: actual.pair.effort ?? null };
  }

  /** A worker starts only when its start prompt names a task in progress whose worktree is ready; the start is recorded as a run. */
  private workerStart(event = this.event): Decision {
    const frozen = this.frozen("a worker's start");
    if (frozen !== null) return frozen;
    const deny = (why: string): Decision => ({
      decision: "deny",
      reason: `A worker starts only on a task in progress whose worktree is ready, named in its start prompt as ${taskStartLine("<id>")}. ${why} ${howToStart()}`,
    });
    const taskId = taskIdInPrompt(event.action);
    if (taskId === null) return deny("This start prompt names no task.");
    const task = this.store.getTask(taskId);
    if (!task) return deny("No matching task is in the record.");
    if (task.state !== IN_PROGRESS) return deny(`“${task.title}” is ${task.state}.`);
    if (!worktreeReady(task)) return deny(`The worktree for “${task.title}” is missing.`);
    const runId = startTaskRun(this.store, this.actor, taskId, WORKER, runStart(this.store, event, this.session));
    this.run = runId;
    return { decision: "allow", reason: `Worker started on “${task.title}”.` };
  }

  /**
   * The first prompt of a main session (trustmybot/tmb#802). One that opens with a start line makes the
   * session that task's worker, when the session works in the task's worktree, or that feature branch's
   * reviewer, when the branch waits for a review, or a created role's agent, in any folder, each by the rules a
   * subagent of that role starts by. The run is bound to the session itself, whose stop then ends it. Any other
   * session stays its host's role: never a deny, and the record keeps why a start line opened no run.
   */
  private claim(): Decision {
    const { store, event, session } = this;
    if (event.action === "") return { decision: "allow", reason: "no run opened: the session's first prompt opens with no start line" };
    const none = (why: string): Decision => ({ decision: "allow", reason: `no run opened: ${why}`, keepReason: true });
    // A host may raise one prompt twice at once.
    if (session === null) return none("tmb has no row for the session");
    const held = store.claimedRun(session);
    if (held !== null && (event.resumes === undefined || held.id !== answeredRunOf(store, event.resumes, event.startId))) return none("the session claimed one already");
    const refused = event.role === WORKER ? this.outsideItsWorktree() : event.role === REVIEWER ? this.waitsForNoReview() : null;
    if (refused !== null) return none(refused);
    const started = this.claimedStart(session);
    if (started.decision === "deny" || this.run === null) return none(started.reason ?? NO_RULE_DENIES);
    store.bindRunAgent(this.actor, this.run, event.hostSessionId!, event.startId, event.startOptions);
    store.setSessionRole(this.actor, session, event.role);
    return { ...started, reason: `${started.reason}, claimed by ${event.startId === undefined ? "the session's first prompt" : "the start line tmb started its host with"}`, claimed: true };
  }

  /** The start of the role the session claims, by that role's own rules. */
  private claimedStart(session: string): Decision {
    const { role } = this.event;
    if (role === WORKER) return this.workerStart();
    if (role === REVIEWER) return (this.event.resumes === undefined ? this.hostRunForReview(session) : null) ?? this.reviewerStart();
    const started = this.createdStart(role);
    const idle = started.decision === "allow" ? this.store.runs.ownUnboundOpenRun(REVIEWER, this.event.host, session) : null;
    // A host set up as the reviewer opened a reviewer's run at the session's start, which nothing would end now.
    if (idle !== null) this.store.endRun(this.actor, idle.id, { outcome: STOPPED, cost: null, stopCause: "not_started", stopDetail: `its session became the ${role}` });
    return started;
  }

  /**
   * The run a host set up as the reviewer opened at the session's start, now on the feature branch the prompt
   * names, so the session leaves no second run without an end's usage; null when the session has none.
   */
  private hostRunForReview(session: string): Decision | null {
    const { store, event } = this;
    const { featureId } = this.reviewTarget();
    const open = store.runs.ownUnboundOpenRun(REVIEWER, event.host, session);
    if (featureId === undefined || open === null || open.featureId !== null || open.taskId !== null) return null;
    const frozen = this.frozen("a reviewer's start");
    if (frozen !== null) return frozen;
    for (const earlier of openRunsOf(store, event.host)) if (earlier.featureId === featureId) store.endRun(this.actor, earlier.id, { outcome: STOPPED, cost: null });
    store.setRunFeature(this.actor, open.id, featureId, runStart(store, event, this.session));
    this.run = open.id;
    return { decision: "allow", reason: `reviewer run ${open.id} is on feature branch ${featureId}` };
  }

  /** Why a main session may not claim the task its prompt names: its folder is not in that task's worktree; null when it is. */
  private outsideItsWorktree(): string | null {
    const { action, folder } = this.event;
    const taskId = taskIdInPrompt(action);
    if (folder !== undefined && openTaskHolding(this.store, folder)?.id === taskId) return null;
    return `the session's folder ${folder ?? "(none)"} is not the worktree of a task ${taskId} in progress`;
  }

  /** Why a main session may not claim the review its prompt names: the feature branch waits for none; null when it does. */
  private waitsForNoReview(): string | null {
    const { featureId } = this.reviewTarget();
    const feature = featureId === undefined ? null : this.store.getFeature(featureId);
    if (feature !== null && waitsForReview(this.store, this.event.projectDir, feature)) return null;
    return `no feature branch ${featureNameInPrompt(this.event.action)} waits for a review`;
  }

  /** A deny naming the freeze while the project is frozen (trustmybot/tmb#64), or null when it is not; it opens no run. */
  private frozen(doing: string): Decision | null {
    const freeze = this.store.activeFreeze();
    return freeze === null ? null : { decision: "deny", reason: frozenRefusal(freeze, doing) };
  }

  /**
   * An agent's start failed after the gate allowed it (trustmybot/tmb#285): the host made no
   * subagent, so no stop will come. The run its allowed start opened ends as stopped with no cost:
   * the newest open run of the role this host started, on the task the start prompt names for a
   * worker; for a created role, its one open run of this host, and none when several are open. Never denies.
   */
  private startFailed(role: RoleName): Decision {
    const { event } = this;
    const taskId = role === WORKER ? taskIdInPrompt(event.action) : null;
    if (role === WORKER && taskId === null) return { decision: "allow", reason: "a worker start whose prompt names no task failed; it opened no run" };
    // A reviewer's run named what its start prompt names, so the run its failed start opened names the same.
    const target = role === REVIEWER ? this.reviewTarget() : null;
    const open = this.store
      .openRuns(role, taskId ?? undefined)
      .filter((run) => run.createdBy.kind === "agent" && run.createdBy.host === event.host)
      .filter((run) => target === null || (run.taskId === (target.taskId ?? null) && run.featureId === (target.featureId ?? null)));
    const which = taskId === null ? "" : ` on task ${taskId}`;
    // A created role's start names nothing to match on, so only one open run of its host is surely the failed one.
    if (role !== WORKER && role !== REVIEWER && open.length > 1) {
      return { decision: "allow", reason: `a ${role} start failed, and ${open.length} ${role} runs of this host are open, so none was ended` };
    }
    const run = open.at(-1);
    if (run === undefined) return { decision: "allow", reason: `a ${role} start${which} failed, and no ${role} run${which} was open to end` };
    // Nothing ran, so the stop's cause is that it never started, in the host's words when it gave them (trustmybot/tmb#256).
    const detail = event.error ?? `its start failed, so no ${role} ran`;
    this.store.endRun(this.actor, run.id, { outcome: STOPPED, cost: null, stopCause: "not_started", stopDetail: detail });
    this.run = run.id;
    return { decision: "allow", reason: `${role} run ${run.id} ended, stopped: its start failed, so no ${role} ran` };
  }

  /**
   * The reviewer may start on any change; its start is recorded as a run, which a review needs. The
   * run names what the start prompt names (trustmybot/tmb#459): the feature branch of its
   * feature= line, the task of its task_id= line, or nothing, as for a name not in the record.
   * A start that names something first stops this host's earlier open reviewer runs on it, as a
   * worker's does on its task: their agents are gone, and while two are open no stop there ends either.
   */
  private reviewerStart(event = this.event): Decision {
    const frozen = this.frozen("a reviewer's start");
    if (frozen !== null) return frozen;
    const target = this.reviewTarget();
    const { host } = event;
    const sameTarget = (run: Run) =>
      target.featureId !== undefined ? run.featureId === target.featureId : target.taskId !== undefined && run.featureId === null && run.taskId === target.taskId;
    const earlier = (run: Run) => run.createdBy.kind === "agent" && run.createdBy.host === host && sameTarget(run);
    const runId = startRunAfter(this.store, this.actor, { role: REVIEWER, ...target, ...runStart(this.store, event, this.session) }, earlier);
    this.run = runId;
    const title = target.featureId !== undefined ? this.store.getFeature(target.featureId)?.name
      : target.taskId !== undefined ? this.store.getTask(target.taskId)?.title : undefined;
    return { decision: "allow", reason: title === undefined ? "Reviewer started." : `Reviewer started on “${title}”.` };
  }

  /** What a reviewer's start prompt names for its run: a feature branch or a task in the record, each by id. */
  private reviewTarget(prompt: string = this.event.action): { featureId?: string; taskId?: string } {
    if (this.event.spawn?.kind === "feature") return { featureId: this.event.spawn.id };
    const name = featureNameInPrompt(prompt);
    const feature = name === null ? null : (this.store.findFeature(name) ?? this.store.getFeature(name.toUpperCase()));
    const task = this.promptTask(prompt);
    return { ...(feature ? { featureId: feature.id } : {}), ...(task ? { taskId: task.id } : {}) };
  }

  /**
   * What a stop names of its run (a worker's or created role's task, a reviewer's task or feature
   * branch): the task the event names, else what its agent's start prompt named, read as the start
   * read it; for a created role, the task_id= line's task in any state, matched in runStop against
   * the task its run recorded. Nothing when the stop names nothing.
   */
  stopTarget(role: RoleName): { taskId?: string; featureId?: string } {
    const { event } = this;
    if (event.spawn != null) return event.spawn.kind === "task" ? { taskId: event.spawn.id } : { featureId: event.spawn.id };
    if (event.task !== undefined) return { taskId: event.task };
    if (event.prompt === undefined) return {};
    if (role === REVIEWER) return this.reviewTarget(event.prompt);
    // The task's state may have changed since the start, so the stop names it whatever its state now.
    if (role !== WORKER) {
      const task = this.promptTask(event.prompt);
      return task === null ? {} : { taskId: task.id };
    }
    const taskId = taskIdInPrompt(event.prompt);
    return taskId === null ? {} : { taskId };
  }

  /**
   * Ends a worker's or the reviewer's run, among the runs of its role and host on what the stop
   * names (stopTarget). It ends a run only when exactly one such run is open: guessing among
   * several would record a false end, and a start left without an end is shown as a finding
   * instead. For a stop that names nothing, a run its task's close or drop ended while that one was
   * open makes the stop as unsure (trustmybot/tmb#459): it may be that run's agent stopping, not the open run's.
   * A created role's run names its task only when the task was in progress at its start, so a stop
   * naming a task with no open run on it ends, by the same rules, its role's one open run that names no task.
   * A stop of a subagent whose newest run ended ends nothing, but for a follow-up turn's: one that began after that end, for
   * which the host raises no start. It ends the open run the turn is of (refusedStartRun), else a run opened for the turn (openTurnRun).
   * A stop given again later counts nothing written after its turn's end, and ends no run that began or was reopened after it.
   */
  private runStop(role: RoleName): Decision {
    this.readTurnPart();
    const { event } = this;
    const target = this.stopTarget(role);
    const named = target.taskId !== undefined || target.featureId !== undefined;
    if (role === WORKER) this.settleFirstCall(target);
    // A stop whose subagent's start was bound to a still open run ends that run, whatever else is open: the
    // binding tells the runs apart, as the several-open refusal and the ended-with-task guard cannot. Only
    // a start's bind counts, never a stop's naming, and a stop naming something else keeps the rules below.
    const known = event.hostAgentId === undefined ? null : this.store.agentRun(role, event.host, event.hostAgentId);
    if (known !== null) {
      if (!this.isOfPlanner(known) || !agentMatchesSpawn(this.store, event, known) ||
        (event.spawn === undefined && !this.stopNamesAgentRun(target, known))) {
        return { decision: "allow", reason: "the stop conflicts with its bound run, so no run was changed" };
      }
      const turnEndedAt = event.turn?.endedAt;
      if (turnEndedAt !== undefined && known.endedAt === null && Date.parse(turnEndedAt) < Date.parse(this.store.runs.runOpenSince(known))) {
        return { decision: "allow", reason: `the stop is of a turn that ended before ${role} run ${known.id} went on, so no run was changed` };
      }
      const followsUp = event.turn !== undefined && known.endedAt !== null && Date.parse(event.turn.startedAt) > Date.parse(known.endedAt);
      const run = followsUp ? (this.refusedStartRun(known, event.turn!.startedAt) ?? this.openTurnRun(known, event.turn!.startedAt)) : known;
      this.readOwnPart(run);
      this.measureEarlierTasks(run);
      if (run.endedAt === null) return this.endStoppedRun(role, run);
      const { cost, effort } = this.event;
      if (known.stopCause !== "not_started") saveServedBy(this.store, this.actor, known.id, this.event, this.session);
      const held = heldUsage(this.store, known.id);
      if (cost !== null && cost !== undefined && known.stopCause !== "not_started" && (held === null || (tokensOf(cost) > tokensOf(held) && this.isOwnLaterReading(known)))) {
        this.store.setRunCost(this.actor, known.id, cost, usageOfStop(this.event), transcriptModel(this.event), event.hostAgentId, effort, requestsIn(this.event));
        this.run = known.id;
      } else if (cost != null && known.stopCause !== "not_started" && held !== null && sameTokens(cost, held)) {
        this.store.runs.setRunRequests(this.actor, known.id, requestsIn(this.event));
      }
      return { decision: "allow", reason: `the stop belongs to ended ${role} run ${known.id}` };
    }
    if (event.spawn !== undefined) {
      const run = unresolvedSpawnRun(this.store, event, this.session);
      if (run?.endedAt === null) return this.endStoppedRun(role, run);
      if (run !== null && event.spawnLabel !== undefined) {
        const recordedTarget = run.taskId === null ? { featureId: run.featureId ?? undefined } : { taskId: run.taskId };
        return this.lateCost(role, recordedTarget, run.id);
      }
      return { decision: "allow", reason: "The stop has no verified run target, so no run was changed." };
    }
    const own = event.hostAgentId === undefined ? null : this.store.boundAgentRun(role, event.host, event.hostAgentId);
    if (own !== null && own.endedAt === null && this.isOfPlanner(own) && this.stopNames(target, own)) return this.endStoppedRun(role, own);
    let untargeted = false;
    const ownHost = (run: Run) => run.createdBy.kind === "agent" && run.createdBy.host === event.host;
    // A stop ends only a run its own host started: another host's run is not this host's to end.
    let open = this.store
      .openRuns(role, target.taskId)
      .filter(ownHost)
      .filter((run) => this.isOfPlanner(run))
      .filter((run) => { const bound = this.store.boundAgentId(run.id); return bound === null || bound === event.hostAgentId; })
      .filter((run) => target.featureId === undefined || run.featureId === target.featureId);
    if (open.length === 0 && role !== WORKER && role !== REVIEWER && target.taskId !== undefined) {
      open = this.store.openRuns(role).filter((run) => ownHost(run) && run.taskId === null && this.isOfPlanner(run) && this.store.boundAgentId(run.id) === null);
      untargeted = true;
    }
    if (open.length === 0) return this.lateCost(role, target);
    if (open.length !== 1) {
      const names = untargeted
        ? `the stop names ${describeTarget(target)}, on which none is open, and they name no task`
        : named
          ? `the stop names ${describeTarget(target)}, which they share`
          : "the stop names no task";
      return { decision: "allow", reason: `${open.length} ${role} runs are open and ${names}, so none was ended` };
    }
    const run = open[0]!;
    // A run that names no task is as unsure to be the stop's as when the stop names none.
    if (!named || untargeted) {
      const endedWithTask = this.store
        .runsEndedSince(role, run.startedAt)
        .find((other) => ownHost(other) && other.taskId !== null && this.store.getTask(other.taskId)?.state !== IN_PROGRESS);
      if (endedWithTask !== undefined) {
        return {
          decision: "allow",
          reason: `${role} run ${endedWithTask.id} ended with its task while run ${run.id} was open, and the stop names no task, so none was ended${event.cost ? " and its cost was written to no run" : ""}`,
        };
      }
    }
    return this.endStoppedRun(role, run);
  }

  /**
   * The run a start opened for the follow-up turn that began at `turnStartedAt`, when the host refused that start and the
   * planner gave its work to the subagent of the run `ended`: the one open run on the same work, of the same role, host and
   * conversation, that names no subagent and started after `ended` and before the turn. Null when there is none, or several.
   */
  private refusedStartRun(ended: Run, turnStartedAt: string): Run | null {
    if (ended.sessionId === null || (ended.taskId === null && ended.featureId === null)) return null;
    const runs = this.store.runs
      .unresolvedAgentRuns(ended.role, this.event.host, ended.sessionId)
      .filter((run) => run.endedAt === null && run.taskId === ended.taskId && run.featureId === ended.featureId)
      .filter((run) => Date.parse(run.startedAt) > Date.parse(ended.startedAt) && Date.parse(run.startedAt) < Date.parse(turnStartedAt));
    return runs.length === 1 ? runs[0]! : null;
  }

  /** Opens a run for a follow-up turn no start opened one for, on the work of the run `ended`, which it resumes. The turn's work was done, so no state of the task or branch refuses it, and no other run ends. */
  private openTurnRun(ended: Run, startedAt: string): Run {
    const { role, taskId, featureId, runner, effort, billing } = ended;
    return this.store.getRun(this.store.appendRun(this.actor, { role, taskId, featureId, runner, effort, billing, startedAt, resumedFrom: ended.id }))!;
  }

  /** Narrows the stop to what its host's file holds from `since` to the turn's end, or to the file's own end while it does not say when the turn ended, as at a live stop. */
  private readTurnPart(since?: string): void {
    const { event } = this;
    const until = event.turn?.endedAt;
    if (event.readPart === undefined || (since === undefined && until === undefined)) return;
    // What the whole file says or may miss says nothing of the part.
    this.event = { ...event, ...NOTHING_READ, ...event.readPart(since, until) };
  }

  /** Narrows the stop to `run`'s part of a file that holds all the subagent's turns (ownPartStart). */
  private readOwnPart(run: Run): void {
    const { event } = this;
    if (event.readPart === undefined || event.hostAgentId === undefined) return;
    const since = ownPartStart(this.store, run, event.host, event.hostAgentId);
    if (since !== undefined) this.readTurnPart(since);
  }

  /** Gives the subagent's earlier runs their part of the file, when it went on from each to the next by naming a task with no stop between that could: a run nothing measured, or one reopened since. */
  private measureEarlierTasks(run: Run): void {
    const { store, event } = this;
    const { readPart, hostAgentId, host } = event;
    if (readPart === undefined || hostAgentId === undefined) return;
    const runs = store.agentRuns(run.role, host, hostAgentId);
    for (const [i, earlier] of runs.slice(0, Math.max(0, runs.findIndex(({ id }) => id === run.id))).entries()) {
      if (earlier.endedAt === null || earlier.stopCause === "not_started" || !wentOnTo(store, earlier, runs[i + 1]!)) continue;
      const isUntold = earlier.usageSource === null && !store.runs.isMeasured(earlier.id);
      if (isUntold || wentOnUnmeasured(store, earlier.id)) measureOwnPart(store, this.actor, earlier, hostAgentId, host, this.session, readPart);
    }
  }

  /**
   * Whether what the stop's file holds beyond the usage of the ended run `known` is that run's: a claimed session works on its one run
   * alone, and a subagent's run went on when it was reopened since, or still could be. Else the subagent may have been given work that
   * no run was opened for, such as another task its call did not name, and that usage is not the ended run's.
   */
  private isOwnLaterReading(known: Run): boolean {
    const { store, event } = this;
    return event.hostAgentId === event.hostSessionId || wentOnUnmeasured(store, known.id) || resumableRun(store, event)?.id === known.id;
  }

  /** Whether the planner of the event's session started `run`; true for an event that names no session. */
  private isOfPlanner(run: Run): boolean {
    return this.session === null || this.store.conversations.isSamePlanner(run.sessionId, this.session);
  }

  /** True when `run` is on what the stop names (stopTarget), or the stop names nothing. */
  stopNames(target: { taskId?: string; featureId?: string }, run: Run): boolean {
    return (target.taskId === undefined || run.taskId === target.taskId) && (target.featureId === undefined || run.featureId === target.featureId);
  }

  /** As `stopNames`, for a run that names the stop's subagent: the prompt a stop carries is that of the subagent's start, so its first run's target counts for a later one too, and a run its own call opened is its, whatever that prompt names. */
  private stopNamesAgentRun(target: { taskId?: string; featureId?: string }, run: Run): boolean {
    const first = this.store.agentRuns(run.role, this.event.host, this.event.hostAgentId!)[0] ?? run;
    return this.stopNames(target, run) || this.stopNames(target, first) || this.store.runs.isOpenedByCall(run.id);
  }

  /** Ends a run that was open when its host's process ended, with its own part of its subagent's file, unless its own stop ended it meanwhile. */
  private endWithProcess(id: string): Decision {
    const run = this.store.getRun(id);
    if (run === null || run.endedAt !== null) return { decision: "allow", reason: `no open run ${id} to end` };
    this.readOwnPart(run);
    this.measureEarlierTasks(run);
    return this.endStoppedRun(run.role, run);
  }

  /** Whether the agent was at work when its host's process ended, so it did not end by itself. */
  private get wasKilled(): boolean {
    return this.event.endedProcess?.agentEndedAt === null;
  }

  /** Ends the run a stop is found to be of, with the stop's cost and its subagent: when its agent or its turn ended, if the host's file says so, else now. */
  private endStoppedRun(role: RoleName, run: Run): Decision {
    const { event } = this;
    const endedAt = event.endedProcess?.agentEndedAt ?? event.turn?.endedAt;
    const question = this.store.questions.ofRun(run.id);
    const waits = question !== null && !this.finishedSince(run, question);
    const outcome = waits ? STOPPED : this.outcomeOf(run);
    // The stop's transcript names the model the run ran on; with no transcript evidence the model stays as it was,
    // empty unless an earlier stop reported one (trustmybot/tmb#834). Its effort goes the same way.
    // The stop names its subagent on the run, so a resume of it reopens the run (trustmybot/tmb#736).
    saveServedBy(this.store, this.actor, run.id, event, this.session);
    this.store.endRun(this.actor, run.id, {
      outcome,
      ...(endedAt === undefined || Date.parse(endedAt) < Date.parse(run.startedAt) ? {} : { endedAt }),
      ...(waits ? { stopCause: INPUT_REQUIRED, stopDetail: stopDetailOf(question.question) } : {}),
      ...(!waits && outcome === STOPPED && this.wasKilled ? { stopCause: CANCELED, stopDetail: PROCESS_ENDED } : {}),
      ...this.stopCostOn(run),
      model: transcriptModel(event),
      ...(event.effort === undefined ? {} : { effort: event.effort }),
      ...(event.hostAgentId === undefined ? {} : { hostAgentId: event.hostAgentId }),
      ...requestsIn(event),
    });
    this.run = run.id;
    return { decision: "allow", reason: `${role} run ${run.id} ended, ${outcome}` };
  }

  /**
   * A stop that found no open run to end: its agent's run may have ended with its task, closed or
   * dropped before the agent stopped, and the stop is the only event that carries the agent's cost
   * (trustmybot/tmb#133). The cost goes onto that ended run, which keeps its end and outcome: a run
   * of this host and role, on what the stop names when it names something, that ended with its task,
   * carries no cost, and ended no earlier than the newest such run started, so an older run whose
   * stop never came is not taken for it. With several such runs nothing tells them apart, and the
   * cost is written to none: never onto another agent's run.
   */
  private lateCost(role: RoleName, target: { taskId?: string; featureId?: string }, runId?: string): Decision {
    const { event } = this;
    const named = target.taskId !== undefined || target.featureId !== undefined;
    const which = named ? ` on ${describeTarget(target)}` : "";
    const none = `no open ${role} run${which} to end`;
    if (!event.cost) return { decision: "allow", reason: none };
    const newest = this.store.latestHostRun(role, event.host, target.taskId, this.session ?? undefined, target.featureId);
    if (newest === null) return { decision: "allow", reason: none };
    const candidates = this.store
      .runsEndedSince(role, newest.startedAt)
      .filter((run) => runId === undefined || run.id === runId)
      .filter((run) => run.createdBy.kind === "agent" && run.createdBy.host === event.host)
      .filter((run) => this.isOfPlanner(run))
      .filter((run) => target.taskId === undefined || run.taskId === target.taskId)
      .filter((run) => target.featureId === undefined || run.featureId === target.featureId)
      .filter((run) => this.store.boundAgentId(run.id) === null)
      .filter((run) => !this.store.runs.isMeasured(run.id) && run.stopCause !== "not_started" && run.taskId !== null && this.store.getTask(run.taskId)?.state !== IN_PROGRESS);
    if (candidates.length === 0) return { decision: "allow", reason: none };
    if (candidates.length > 1) {
      const ids = candidates.map((run) => run.id).join(", ");
      return { decision: "allow", reason: `${none}, and ${role} runs ${ids} each ended with their task without a cost, so the stop's cost was written to none of them` };
    }
    const run = candidates[0]!;
    saveServedBy(this.store, this.actor, run.id, this.event, this.session);
    this.store.setRunCost(this.actor, run.id, event.cost, usageOfStop(this.event), transcriptModel(event), event.hostAgentId, event.effort, requestsIn(event));
    this.run = run.id;
    return { decision: "allow", reason: `${role} run ${run.id} had ended with its task, so the stop's cost was written to it` };
  }

  /**
   * The cost and usage a stop writes on the run it ends. A host's stop reads the subagent's whole
   * transcript, and a resumed subagent's transcript goes on in the same file, so a reopened run's second
   * stop already holds the first stop's tokens and tool calls: they replace the first's, never add to it
   * (trustmybot/tmb#736). A later run of the same subagent holds only its own part (readOwnPart). A stop that measured nothing keeps what the earlier stop measured.
   */
  private stopCostOn(run: Run): { cost: ModelUsage[] | null; usage: RunUsage } {
    const usage = usageOfStop(this.event);
    const keepsEarlier = usage.usageSource === "not_measured" && run.usageSource !== null && this.store.runs.isMeasured(run.id);
    return { cost: this.event.cost ?? null, usage: keepsEarlier ? { ...usage, usageSource: run.usageSource! } : usage };
  }

  /**
   * How a run ended (trustmybot/tmb#133): a worker finished when its task left the open state during
   * the run, to in review or closed, since a worker starts only on an open task; a reviewer finished
   * when it recorded a verdict or a panel report during the run; a created role's agent finished when it names no task
   * or a task no longer open (trustmybot/tmb#437). Any other end is a stop. A run whose agent was killed with its host's process counts no
   * verdict from before it last began, and on no task it is a stop, as its agent did not end by itself.
   */
  private outcomeOf(run: Run): string {
    if (run.role === WORKER) {
      const task = run.taskId === null ? null : this.store.getTask(run.taskId);
      return task !== null && task.state !== IN_PROGRESS ? FINISHED : STOPPED;
    }
    if (run.role === REVIEWER) {
      const reviews = this.store.listRunReviews(run.id);
      const since = this.wasKilled ? this.store.runOpenSince(run) : null;
      return reviews.some(({ createdAt }) => since === null || createdAt >= since) ? FINISHED : STOPPED;
    }
    // A created role's agent with no task ends its work when it stops; with a task, when the task left open.
    if (run.taskId === null) return this.wasKilled ? STOPPED : FINISHED;
    return this.store.getTask(run.taskId)?.state === IN_PROGRESS ? STOPPED : FINISHED;
  }

  /** Whether a run did its work after it asked `question`, so it waits for no answer: its task left the open state, or it recorded a verdict or a report since. */
  private finishedSince(run: Run, question: Question): boolean {
    if (run.role === REVIEWER) return this.store.listRunReviews(run.id).some((review) => review.createdAt > question.askedAt);
    return run.taskId !== null && this.store.getTask(run.taskId)?.state !== IN_PROGRESS;
  }

  /**
   * A worker named its task from a folder: tmb adopts the folder as the task's worktree when its host
   * made it for the worker. Only a close is ever denied: one from inside another open task's worktree,
   * since a worker closes only the task it was started for. A folder in no open task's worktree cannot
   * say whose worker it is, so a close from there goes on.
   */
  private workerInFolder(): Decision {
    const { event } = this;
    if (event.task === undefined) return { decision: "allow", reason: "the worker named no task, so no worktree was adopted" };
    if (event.closing === true) {
      const owner = openTaskHolding(this.store, event.action);
      if (owner !== undefined && owner.id !== event.task) {
        const ownerTitle = this.store.getTask(owner.id)?.title;
        const worktree = ownerTitle === undefined ? "another task’s worktree" : `the worktree for “${ownerTitle}”`;
        const title = this.store.getTask(event.task)?.title;
        const requested = title === undefined ? "the requested task" : `“${title}”`;
        return {
          decision: "deny",
          reason: `the worker is in ${worktree} and may not close ${requested}. A worker closes only the task it was started for.`,
          worktreeOwner: owner.id,
        };
      }
    }
    return { decision: "allow", reason: adoptWorktree(this.store, this.actor, event.projectDir, event.task, event.action).reason };
  }
}

/**
 * Allows or denies a host event. With no record in the project it allows and records
 * nothing; a record it cannot read, or one a newer tmb made, denies with the cause. With a
 * readable record the event is first kept as a call not answered yet, under the session the
 * event came from, committed before the
 * rules run, so a hook that hangs or crashes leaves a trace (trustmybot/tmb#445); the rules then
 * answer it once, together with the run they start or end, which the answer names. Only a refusal, an allow
 * given without applying the rules, or one that turned down the claim of a start line, becomes a gate decision.
 * Rules that throw answer `deny` with the error, in a write of its own; when that write fails too the call stays unanswered.
 */
export function decide(event: TmbEvent, openRecord: OpenRecord = openProjectStore): Decision {
  const opened = openRecord(event.projectDir, { create: false });
  if (!opened.ok) {
    if (opened.error.failure !== "missing") return unreadableRecord(opened.error);
    return event.type === "before-agent-start" && (event.spawnRequest !== undefined || event.spawn !== undefined)
      ? { decision: "deny", reason: "tmb cannot verify this start without the project record." }
      : { decision: "allow" };
  }
  try {
    return decideOn(opened.store, event);
  } finally {
    opened.store.close();
  }
}

/** decide's answer on a record that is open already, and stays open. */
export function decideOn(store: Store, event: TmbEvent): Decision {
  // A main agent's event is recorded in the role its session has, whatever that role is.
  const main = event.role === MAIN_AGENT;
  let startedAs: RoleName | undefined;
  // A session that goes on with an answer claims a second run, which none of its earlier prompts may.
  if (event.resumes === undefined) event = asClaimedRun(store, event);
  if (event.type === "main-agent-prompt") {
    if (event.resumes === undefined && !isFirstPrompt(store, event)) return { decision: "allow" };
    const start = startLineOf(store, event.action);
    event = { ...event, action: start?.line ?? "", ...(start === null ? {} : { role: start.role }) };
    // Only tmb's own start says what the session is before its claim is judged; a pasted line's session stays its host's until it claims.
    if (event.startId !== undefined) startedAs = start?.role;
  }
  // A subagent's tool call is recorded only when it reopens or binds a run: every other such call is no decision.
  const isDecision = event.type !== "agent-tool-call" || changesRun(store, event);
  const unjoined = main || !mayMatchRun(store, event) ? null : unjoinedHostConversation(store, event.host, sessionIdOf(event));
  if (!isDecision && unjoined === null) return { decision: "allow" };
  let asked: string;
  let session: string | null = null;
  try {
    asked = store.transaction(() => {
      if (event.role === MAIN_AGENT) event = { ...event, role: mainAgentRole(store, event) };
      session = eventSession(store, event.host, sessionIdOf(event), { role: startedAs, billing: event.billing, parentId: event.startedFrom });
      if (unjoined !== null && session !== null) joinSubagentConversation(store, session, unjoined);
      if (!isDecision && !changesRun(store, event)) throw new Error("the call is about no run");
      return store.askGateDecision(actorOf(event, session, main), recordedEvent(event));
    });
  } catch (error) {
    // Rolled back with the session it opened and the join, so a call that is no decision leaves nothing.
    if (!isDecision) return { decision: "allow" };
    return { decision: "deny", reason: `tmb could not record its decision in the project's record, so it allows nothing: ${message(error)}.` };
  }
  const actor = actorOf(event, session, main);
  try {
    return store.transaction(() => {
      let resolved = event;
      const request = event.spawnRequest;
      if (event.type === "before-agent-start" && (request !== undefined || event.spawn !== undefined)) {
        const spawn = request?.name == null ? null : currentSpawn(store, request.namer, request.kind, request.name);
        resolved = spawn === null ? { ...event, spawn } : {
          ...event,
          spawn,
          spawnLabel: spawn.name,
          action: spawn.kind === "task" ? taskStartLine(spawn.id) : `feature=${spawn.id}`,
        };
      }
      const rules = new EventRules(store, resolved, session, main);
      const decision = rules.decide();
      store.answerGateDecision(actor, asked, decision.decision, decision.reason ?? NO_RULE_DENIES, rules.run,
        resolved === event || resolved.spawn === null ? undefined : recordedEvent(resolved), decision.decision === "allow" && decision.keepReason);
      return decision;
    });
  } catch (error) {
    const reason = `tmb could not decide or record its decision in the project's record, so it allows nothing: ${message(error)}.`;
    try {
      store.answerGateDecision(actor, asked, "deny", reason);
    } catch {
      // The call stays unanswered; tmb doctor names it once its hook is long over.
    }
    return { decision: "deny", reason };
  }
}

type EndedSession = { projectDir: string; host: string; hostSessionId: string };

/**
 * Ends every open run of a subagent that the session, or an earlier one of its conversation, started in the host's process
 * that ended, and leaves each whose subagent was killed before its work was done since the run last began for its planner to
 * hear of. Runs of a later session, which the next process may have started already, and a run a session claimed as its own,
 * stay open.
 */
export function endRunsOfEndedProcess(store: Store, ended: EndedSession, subagentsOf: (hostSessionIds: readonly string[]) => HostSubagent[]): void {
  const own = store.sessions.factsOf(ended.host, ended.hostSessionId);
  if (own === null) return;
  const inConversation = store.conversations.ofSession(own.id)?.sessionIds ?? [own.id];
  const sessions = inConversation.slice(0, inConversation.indexOf(own.id) + 1);
  const runs = store.unendedRuns().filter((run) => run.host === ended.host && run.sessionId !== null && sessions.includes(run.sessionId) && store.claimedRun(run.sessionId)?.id !== run.id);
  if (runs.length === 0) return;
  for (const { run, hostAgentId, read, agentEndedAt } of settleRuns(store, ended, runs, subagentsOf(sessions.map((id) => store.sessions.getFacts(id)!.hostSessionId)))) {
    decideOn(store, { type: "after-agent-stop", ...ended, role: run.role, action: run.role, endedProcess: { runId: run.id, agentEndedAt }, hostAgentId, ...read?.(), readPart: read });
    if (agentEndedAt === null) deliverInterruptedRun(store, run.id, own.id);
  }
}

/**
 * Gives each ended run of a subagent whose usage nothing told, as a host raises no stop for one it interrupted, its own part of the
 * subagent's file (ownPartStart, ownPartEnd): those that the session, or another of its conversation, started. A run keeps its
 * outcome.
 */
export function measureEndedRuns(store: Store, host: string, session: string, readerOf: EndedAgentReader): void {
  for (const { run, hostAgentId } of store.unmeasuredAgentRuns(host, session)) {
    if (run.sessionId !== null && store.claimedRun(run.sessionId)?.id === run.id) continue;
    const readPart = readerOf(hostAgentId);
    if (readPart !== null) measureOwnPart(store, { kind: "agent", role: PLANNER_ROLE, host, session }, run, hostAgentId, host, session, readPart);
  }
}

const namesNoWork = ({ taskId, featureId }: { taskId?: string | null; featureId?: string | null }): boolean => taskId == null && featureId == null;

/** How a run of an ended process ends: its subagent and what that used, as far as they can be told, and when its agent had ended by itself, null when it was killed. */
type SettledRun = { run: Run; hostAgentId?: string; read?: HostSubagent["read"]; agentEndedAt: string | null };

/**
 * Tells each open run of an ended process its subagent, and whether that was killed, before the first of them is ended; the newest run
 * first. A run's subagent is the one it names, whose files may be gone, else one that can only be its. On a task or a feature branch that is the
 * newest, once the newer runs have theirs. The runs of one role that name no work get theirs in the order they started when there is one
 * for each, else none; a run that can be left without one, as too few subagents started, counts as killed.
 */
function settleRuns(store: Store, ended: EndedSession, runs: readonly Run[], subagents: readonly HostSubagent[]): SettledRun[] {
  for (const { hostAgentId, role, start } of subagents) {
    // Its start prompt is read only while its first call alone says which run is its own.
    const bound = role !== WORKER ? undefined : store.agentRuns(WORKER, ended.host, hostAgentId).find((run) => store.runs.namedAgent(run.id)!.byFirstCall);
    if (bound === undefined) continue;
    const { prompt, at } = start();
    if (prompt === null) continue;
    const rules = new EventRules(store, { type: "after-agent-stop", ...ended, role: WORKER, action: WORKER, prompt, hostAgentId }, bound.sessionId, false);
    store.transaction(() => rules.settleFirstCall(rules.stopTarget(WORKER), at === null ? undefined : new Date(at).toISOString()));
  }
  const named = new Map(runs.flatMap((run) => {
    const settled = settleByName(store, run, subagents);
    return settled === null ? [] : [[run.id, settled]];
  }));
  const taken = new Set<string>();
  const settle = (run: Run): SettledRun => {
    const candidates = candidatesFor(store, ended, run, subagents).filter(({ hostAgentId }) => !taken.has(hostAgentId));
    if (!namesNoWork(run)) return settleWith(store, run, candidates.at(-1));
    const peers = runs.filter((peer) => peer.role === run.role && namesNoWork(peer) && !named.has(peer.id));
    const shared = candidatesFor(store, ended, peers[0]!, subagents);
    const isPaired = shared.length === peers.length && peers.every((peer, index) => shared[index]!.startedAt >= Date.parse(peer.startedAt));
    if (isPaired) return settleWith(store, run, shared[peers.indexOf(run)]);
    const canLackSubagent = peers.slice(0, peers.indexOf(run) + 1).some((peer, index) => shared.filter(({ startedAt }) => startedAt >= Date.parse(peer.startedAt)).length < peers.length - index);
    return { run, agentEndedAt: canLackSubagent ? null : endedByThemselvesAt(store, run, candidates) };
  };
  return runs.toReversed().map((run) => {
    const settled = named.get(run.id) ?? settle(run);
    if (settled.hostAgentId !== undefined) taken.add(settled.hostAgentId);
    return settled;
  });
}

const settleWith = (store: Store, run: Run, subagent: HostSubagent | undefined): SettledRun =>
  subagent === undefined ? { run, agentEndedAt: null } : { run, hostAgentId: subagent.hostAgentId, read: subagent.read, agentEndedAt: endedByThemselvesAt(store, run, [subagent]) };

/** When the last of the subagents that can be the run's ended by itself; null when there is none, or one had not since the run last began. */
function endedByThemselvesAt(store: Store, run: Run, subagents: readonly HostSubagent[]): string | null {
  const openSince = Date.parse(store.runOpenSince(run));
  const ends = subagents.map(({ endedAt }) => (endedAt === null ? -Infinity : Date.parse(endedAt)));
  return ends.length === 0 || ends.some((at) => at < openSince) ? null : new Date(Math.max(...ends)).toISOString();
}

/** The run with the subagent it names; null when it names none, or an earlier run's, which was still at work and can name this run's task too. A subagent bound to the run is the run's, whenever it started. */
function settleByName(store: Store, run: Run, subagents: readonly HostSubagent[]): SettledRun | null {
  const namedId = store.runningAgentId(run);
  if (namedId === null) return null;
  // A subagent with a run of its own only read this run's task.
  const own = run.host === null ? [] : store.agentRuns(run.role, run.host, namedId);
  if (own.length > 0 && !own.some(({ id }) => id === run.id)) return null;
  const subagent = subagents.find(({ hostAgentId }) => hostAgentId === namedId);
  if (subagent === undefined) return { run, hostAgentId: namedId, agentEndedAt: null };
  const { at } = subagent.start();
  return at === null || Date.parse(at) >= Date.parse(run.startedAt) || store.boundAgentId(run.id) === namedId ? settleWith(store, run, subagent) : null;
}

/** The subagents that can be the open `run`'s by their role, their start and the work their prompt names, and that no other run names; the first started first. */
function candidatesFor(store: Store, ended: EndedSession, run: Run, subagents: readonly HostSubagent[]): (HostSubagent & { startedAt: number })[] {
  const otherOpenRuns = store.openRuns(run.role).filter(({ id }) => id !== run.id);
  const isAnothers = (id: string) => store.agentRuns(run.role, ended.host, id).some((other) => other.id !== run.id) || otherOpenRuns.some((other) => store.runningAgentId(other) === id);
  const onItsWork = (prompt: string) => {
    const rules = new EventRules(store, { type: "after-agent-stop", ...ended, role: run.role, action: run.role, prompt }, run.sessionId, false);
    const target = rules.stopTarget(run.role);
    return namesNoWork(target) ? namesNoWork(run) : rules.stopNames(target, run);
  };
  return subagents
    .filter(({ hostAgentId, role }) => role === run.role && !isAnothers(hostAgentId))
    .flatMap((subagent) => {
      const { prompt, at } = subagent.start();
      return prompt !== null && at !== null && Date.parse(at) >= Date.parse(run.startedAt) && onItsWork(prompt) ? [{ ...subagent, startedAt: Date.parse(at) }] : [];
    })
    .sort((one, other) => one.startedAt - other.startedAt);
}

/**
 * Judges an event of a host's main agent only when its session claimed a run (trustmybot/tmb#802), or its host
 * says the session was started as a worker, a reviewer or a created role; any other
 * main agent's is allowed and not recorded, and so is one whose record tmb cannot read, as whose session it is cannot be told.
 */
export function decideClaimed(event: TmbEvent): Decision {
  if (event.hostSessionId === undefined) return { decision: "allow" };
  const opened = openProjectStore(event.projectDir, { create: false });
  if (!opened.ok) return { decision: "allow" };
  try {
    if (claimedRunOf(opened.store, event.host, event.hostSessionId) === null && !startedAsRole(opened.store, event)) return { decision: "allow" };
  } catch {
    return { decision: "allow" };
  } finally {
    opened.store.close();
  }
  return decide(event);
}

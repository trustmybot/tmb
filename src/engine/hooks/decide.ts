// The gate's answer to a host event. Every host raises the same tmb events, and every rule
// is written against them here. A worker starts only on an open task with its worktree
// ready, and once it names that task from a worktree its host made for it, tmb adopts that
// worktree as the task's; a worker's, a reviewer's and a created role's start and stop are recorded as a run. tmb
// judges no file write and reads no shell command: git's pre-push hook holds every push, whatever
// was typed, and a step only the Human may take runs only on a terminal.
// A record tmb cannot read denies, so nothing runs unguarded in a project whose record is broken.
import { realpathSync } from "node:fs";
import path from "node:path";
import { adoptWorktree, featureNameInPrompt, IN_REVIEW, reviewGroupTaskIds, reviewTaskIdInPrompt, reviewTaskIdsInPrompt, taskIdInPrompt, taskStartLine, TRUEST, worktreeReady } from "../tools/handlers/index.ts";
import { frozenRefusal } from "../gates/index.ts";
import { openProjectStore } from "../workspace/index.ts";
import { hostRole } from "../workspace/index.ts";
import { FINISHED, type RunStart, STOPPED, roleEffort, startRunAfter, startTaskRun } from "../team/index.ts";
import { type Actor, IN_PROGRESS, MAIN_AGENT, mainModelOf, OPEN, type ModelUsage, ROLES, UNNAMED_AGENT, type Role, type RoleName, type OpenResult, type Run, type RunUsage, type Store, type StoreOpenError, type ToolUse, type UsageSource } from "../record/index.ts";

export { MAIN_AGENT, UNNAMED_AGENT };

export const TMB_EVENT_TYPES = [
  "session-start",
  "before-agent-start",
  "agent-start-failed",
  "after-agent-stop",
  "worker-in-folder",
  "agent-tool-call",
] as const;
export type TmbEventType = (typeof TMB_EVENT_TYPES)[number];


/** A host-neutral event: the same fields whatever host raised it. */
export type TmbEvent = {
  type: TmbEventType;
  projectDir: string;
  /** The host's id, as its adapter names it. */
  host: string;
  /** The host's own id for the session the event came from, when the host gives one (trustmybot/tmb#63). */
  hostSessionId?: string;
  /** Parent session when the host identifies a subagent thread separately. */
  parentHostSessionId?: string;
  /** The role of the agent starting or stopping; for any other event, MAIN_AGENT or the subagent the event came from. */
  role: string;
  task?: string;
  /** A start exposing only the review group's first task through the host's spawn name. */
  reviewGroupFromQueue?: boolean;
  /** For an agent stopping: the tokens it used, per model, when its host gives them (trustmybot/tmb#133). */
  cost?: ModelUsage[] | null;
  /** For an agent stopping: where its cost came from; a cost with none named is the host's own report (trustmybot/tmb#256). */
  usageSource?: UsageSource;
  /** For an agent stopping: its tool calls in all, and per tool with the characters of their results, when its host's transcript gave them. */
  toolCalls?: number;
  tools?: Record<string, ToolUse>;
  /** For an agent starting or stopping: the effort its start's call names, or the one its host's transcript says it ran at; a stop's replaces what the start asked for. */
  effort?: string;
  /** For an agent starting: the model its host was asked to run it on, when the start names one (trustmybot/tmb#834). */
  requestedModel?: string;
  /** For an agent starting: the name of the configured agent the host starts, when it names one (trustmybot/tmb#411). */
  runner?: string;
  /** For an agent stopping: the prompt it started with, when its host gives it; the stop is matched to its run by what it names. */
  prompt?: string;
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
  /** For a worker naming its task: true when the call closes the task, which only that task's worker may do. */
  closing?: boolean;
  /**
   * What is about to happen: the start prompt of an agent starting or of one whose
   * start failed, or the role of one stopping; for a worker naming its task, the folder it works in;
   * for a subagent's call of a tmb tool, the tool's name.
   */
  action: string;
};

/**
 * A deny always says why; an allow may. A worker's close denied from inside another open task's
 * worktree names that task as `worktreeOwner`, so a host tells the ownership deny from any other.
 */
export type Decision = { decision: "allow"; reason?: string } | { decision: "deny"; reason: string; worktreeOwner?: string };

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
 * The actor a decision is recorded under. A subagent that is not a tmb role works inside
 * the planner's session, so its decisions are the planner's; the recorded event keeps the
 * role the host named. It names the session the event came from, when the host gave one.
 */
function actorOf(event: TmbEvent, session: string | null): Actor {
  const role: Role = (ROLES as readonly string[]).includes(event.role) ? (event.role as Role) : "planner";
  return session === null ? { kind: "agent", role, host: event.host } : { kind: "agent", role, host: event.host, session };
}

/**
 * The `sessions` row of the session the event came from: the row the host's session start opened,
 * or one opened now with the host's role when no start was seen. Null when the host gave no id, or
 * when finding or opening the row fails: the gate's answer must not hang on the sessions write, so
 * the event is then decided and recorded as one with no session.
 */
export function eventSession(store: Store, host: string, hostSessionId: string | undefined): string | null {
  if (hostSessionId === undefined || hostSessionId.trim() === "") return null;
  try {
    return store.sessionOf(host, hostSessionId)?.id ?? store.openSession({ host, hostSessionId, role: hostRole(store, host) });
  } catch {
    return null;
  }
}

/** The `sessions` row of the session the event came from, read only: null when the host gave no id or no row is open for it. */
function existingSession(store: Store, event: TmbEvent): string | null {
  if (event.hostSessionId === undefined || event.hostSessionId.trim() === "") return null;
  return store.sessionOf(event.host, event.hostSessionId)?.id ?? null;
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
function transcriptModel(event: TmbEvent): string | null {
  return event.cost && event.usageSource === "transcript" ? mainModelOf(event.cost) : null;
}

/** The effort a start asks for: the one its call names, else its role's on the host. A settings file tmb cannot read gives none, as it must not stop the start. */
function askedEffort(store: Store, event: TmbEvent): string | undefined {
  if (event.effort !== undefined) return event.effort;
  try {
    return roleEffort(store, event.host, event.role);
  } catch {
    return undefined;
  }
}

/** What the start of an agent says of the run it opens. */
function runStart(store: Store, event: TmbEvent): RunStart {
  const effort = askedEffort(store, event);
  return {
    ...(effort === undefined ? {} : { effort }),
    ...(event.requestedModel === undefined ? {} : { requestedModel: event.requestedModel }),
    ...(event.runner === undefined ? {} : { runner: event.runner }),
  };
}

/** `dir` with its symlinks resolved where it exists, so /tmp and /private/tmp compare equal; else only made absolute. */
function resolvedPath(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

const WORKER: Role = "worker";
const REVIEWER: Role = "reviewer";

/** The task states in which a reviewer's run on a task still has work: the task is being made or awaits its review. */
const REVIEWABLE_TASK_STATES: readonly string[] = [IN_PROGRESS, "in_review"];

/**
 * The run a subagent's call reopens (trustmybot/tmb#736): the run of its role that this same subagent's
 * stop ended, when the host resumed it after that stop. Null when the event names no subagent, its role
 * keeps no runs, no stop of it ended one, or the run has moved on: a newer run of its role names the same
 * task and feature branch, or its task or feature branch is past the work the run did. A worker's or a
 * created role's task must still be in progress; a reviewer's task in progress or in review, and its
 * feature branch open.
 */
function keepsRuns(store: Store, role: string): boolean {
  return role === WORKER || role === REVIEWER || (!(ROLES as readonly string[]).includes(role) && store.listRoles().some((created) => created.name === role));
}

function reopenableRun(store: Store, event: TmbEvent): Run | null {
  if (event.hostAgentId === undefined) return null;
  const role = event.role;
  if (!keepsRuns(store, role)) return null;
  const run = store.agentStoppedRun(role, event.host, event.hostAgentId);
  if (run === null || run.stopCause === "not_started" || store.hasLaterRun(run)) return null;
  if (run.taskId !== null) {
    const state = store.getTask(run.taskId)?.state;
    const live = run.role === REVIEWER ? REVIEWABLE_TASK_STATES : [IN_PROGRESS];
    if (state === undefined || !live.includes(state)) return null;
  }
  if (run.featureId !== null && store.getFeature(run.featureId)?.state !== OPEN) return null;
  return run;
}

/**
 * The run a subagent's start binds it to: the newest open run of its role that the event's session
 * started on its host and that names no subagent yet. Null when the event is no start, names no
 * subagent or session, its role keeps no runs, or a run already names the subagent, as on a resume.
 */
function bindableRun(store: Store, event: TmbEvent, session: string | null): Run | null {
  if (event.started !== true || event.hostAgentId === undefined || session === null) return null;
  if (!keepsRuns(store, event.role)) return null;
  if (store.agentRun(event.role, event.host, event.hostAgentId) !== null) return null;
  return store.unboundOpenRun(event.role, event.host, session);
}

/** Fail reviews since a truest task's newest pass at which no worker starts until a newer decision is recorded (trustmybot/tmb#400). */
const REWORK_BOUND = 2;

function howToStart(): string {
  return `Start the task first with the task_start tool, then start the worker with the ${taskStartLine("<id>")} line from its brief in the start prompt.`;
}

/** The rules for one event, read against the record it is recorded in. */
class EventRules {
  private readonly actor: Actor;
  /** The run the event started or is about, once a rule knows it; its gate decision names it (trustmybot/tmb#406). */
  run: string | null = null;

  constructor(
    private readonly store: Store,
    private readonly event: TmbEvent,
    private readonly session: string | null,
  ) {
    this.actor = actorOf(event, session);
  }

  /** The decision for the event; with a run to start or end, that run's start or end is recorded too. */
  decide(): Decision {
    const { event } = this;
    if (event.role === UNNAMED_AGENT && event.type === "before-agent-start") {
      return { decision: "allow", reason: "finding: the host did not say which agent is starting, so tmb could not apply a role's rules to its start" };
    }
    if (event.role === WORKER && event.type === "before-agent-start") return this.workerStart();
    if (event.role === REVIEWER && event.type === "before-agent-start") return this.reviewerStart();
    if ((event.role === WORKER || event.role === REVIEWER) && event.type === "after-agent-stop") return this.runStop(event.role);
    if ((event.role === WORKER || event.role === REVIEWER) && event.type === "agent-start-failed") return this.startFailed(event.role);
    if (event.type === "agent-tool-call") return this.reopen() ?? this.bind() ?? { decision: "allow", reason: "no run of this subagent to reopen" };
    if (event.role === WORKER && event.type === "worker-in-folder") {
      const reopened = this.reopen();
      const answer = this.workerInFolder();
      return reopened === null ? answer : { ...answer, reason: `${reopened.reason}; ${answer.reason ?? NO_RULE_DENIES}` };
    }
    if (this.isCreatedRole(event.role)) {
      if (event.type === "before-agent-start") return this.createdStart(event.role);
      if (event.type === "after-agent-stop") return this.runStop(event.role);
      if (event.type === "agent-start-failed") return this.startFailed(event.role);
    }
    return { decision: "allow" };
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

  /** Binds a starting subagent to its run (bindableRun); null when there is none to bind. */
  private bind(): { decision: "allow"; reason: string } | null {
    const run = bindableRun(this.store, this.event, this.session);
    if (run === null) return null;
    this.store.bindRunAgent(this.actor, run.id, this.event.hostAgentId!);
    this.run = run.id;
    return { decision: "allow", reason: `${run.role} run ${run.id} bound to the subagent ${this.event.hostAgentId} that started for it` };
  }

  /** True for a role the project created and has not deleted (trustmybot/tmb#437); a shipped role is never one. */
  private isCreatedRole(role: string): boolean {
    if ((ROLES as readonly string[]).includes(role)) return false;
    return this.store.listRoles().some((created) => created.name === role);
  }

  /**
   * A created role's agent may start on anything: no role rule gates it (trustmybot/tmb#437), but a freeze
   * denies it like any agent start. Its start is recorded as a run of that role, naming the task of its
   * prompt's task_id= line when that task is open.
   */
  private createdStart(role: RoleName): Decision {
    const frozen = this.frozen(`a ${role}'s start`);
    if (frozen !== null) return frozen;
    const openTask = this.createdRunTask(this.event.action);
    const runId = this.store.appendRun(this.actor, { role, ...(openTask === undefined ? {} : { taskId: openTask }), ...runStart(this.store, this.event) });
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

  /**
   * A worker starts only when its start prompt names a task in progress whose worktree is ready; the start is recorded as a run.
   * In truest mode rework is bounded (trustmybot/tmb#400): see reworkBound.
   */
  private workerStart(): Decision {
    const frozen = this.frozen("a worker's start");
    if (frozen !== null) return frozen;
    const deny = (why: string): Decision => ({
      decision: "deny",
      reason: `A worker starts only on a task in progress whose worktree is ready, named in its start prompt as ${taskStartLine("<id>")}. ${why} ${howToStart()}`,
    });
    const taskId = taskIdInPrompt(this.event.action);
    if (taskId === null) return deny("This start prompt names no task.");
    const task = this.store.getTask(taskId);
    if (!task) return deny(`No task ${taskId} is in the record.`);
    if (task.state !== IN_PROGRESS) return deny(`Task ${taskId} is ${task.state}.`);
    if (!worktreeReady(task)) return deny(`Task ${taskId}'s worktree ${task.worktree ?? "(none)"} is missing.`);
    if (task.reviewMode === TRUEST) {
      const bound = this.reworkBound(task.id, task.issueId);
      if (bound !== null) return { decision: "deny", reason: bound };
    }
    const runId = startTaskRun(this.store, this.actor, taskId, WORKER, runStart(this.store, this.event));
    this.run = runId;
    return { decision: "allow", reason: `worker run ${runId} started on open task ${taskId}` };
  }

  /** A deny naming the freeze while the project is frozen (trustmybot/tmb#64), or null when it is not; it opens no run. */
  private frozen(doing: string): Decision | null {
    const freeze = this.store.activeFreeze();
    return freeze === null ? null : { decision: "deny", reason: frozenRefusal(freeze, doing) };
  }

  /**
   * Why no worker may start on a truest task, or null when one may (trustmybot/tmb#400): with two or
   * more fail reviews since its newest pass, a worker starts only once a decision on the task's issue
   * is newer than the latest fail. Records sort by id in the order they were made, so ids compare
   * across reviews and comments; a waiver is not a review and counts for nothing.
   */
  private reworkBound(taskId: string, issueId: string): string | null {
    const reviews = this.store.listTaskReviews(taskId);
    const lastPass = reviews.findLastIndex((review) => review.verdict === "pass");
    const fails = reviews.slice(lastPass + 1).filter((review) => review.verdict === "fail");
    if (fails.length < REWORK_BOUND) return null;
    const latestFail = fails.at(-1)!;
    const decision = this.store.newestDecision(issueId);
    if (decision !== null && decision.id > latestFail.id) return null;
    const since = lastPass === -1 ? "with no pass yet" : "since its last pass";
    return (
      `Task ${taskId} has failed review ${fails.length} times ${since}, so no worker starts on it until the cause is recorded. ` +
      `Record the root cause with issue_note kind=decision on issue ${issueId}, then start the worker again.`
    );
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
   * feature= line, the task of its review_task= or task_id= line, or nothing, as for a name not in the record.
   * A start that names something first stops this host's earlier open reviewer runs on it, as a
   * worker's does on its task: their agents are gone, and while two are open no stop there ends either.
   */
  private reviewerStart(): Decision {
    const frozen = this.frozen("a reviewer's start");
    if (frozen !== null) return frozen;
    const target = this.reviewTarget();
    const { host } = this.event;
    const sameTarget = (run: Run) =>
      target.featureId !== undefined ? run.featureId === target.featureId : target.taskId !== undefined && run.featureId === null && run.taskId === target.taskId;
    const earlier = (run: Run) => run.createdBy.kind === "agent" && run.createdBy.host === host && sameTarget(run);
    const reviewTaskIds = target.taskId === undefined || target.featureId !== undefined ? undefined : this.assignedReviewTasks(target.taskId);
    const runId = startRunAfter(this.store, this.actor, { role: REVIEWER, ...target, ...runStart(this.store, this.event), reviewTaskIds }, earlier);
    this.run = runId;
    const names = target.featureId !== undefined ? ` on feature branch ${target.featureId}` : target.taskId !== undefined ? ` on task ${target.taskId}` : "";
    return { decision: "allow", reason: `reviewer run ${runId} started${names}` };
  }

  private assignedReviewTasks(taskId: string): string[] {
    if (this.event.reviewGroupFromQueue) return reviewGroupTaskIds(this.store, this.event.projectDir, taskId);
    return reviewTaskIdsInPrompt(this.event.action).filter((id) => {
      const task = this.store.getTask(id);
      return task?.state === IN_REVIEW && task.reviewMode === TRUEST;
    });
  }

  /**
   * What a reviewer's start prompt names for its run: a feature branch or a task in the record, each
   * by id. A group review, two or more review_task= lines, names its first task, as one line does
   * (trustmybot/tmb#442), so the run ends when that task ends.
   */
  private reviewTarget(prompt: string = this.event.action): { featureId?: string; taskId?: string } {
    const name = featureNameInPrompt(prompt);
    // A host that cannot pass a feature's name, as Codex's task_name cannot hold `/`, names its record id instead.
    const feature = name === null ? null : (this.store.findFeature(name) ?? this.store.getFeature(name.toUpperCase()));
    // A truest task's review line names its task as a worker's start line does.
    const taskId = reviewTaskIdInPrompt(prompt) ?? taskIdInPrompt(prompt);
    const task = taskId === null ? null : this.store.getTask(taskId);
    return { ...(feature ? { featureId: feature.id } : {}), ...(task ? { taskId: task.id } : {}) };
  }

  /**
   * What a stop names of its run (a worker's or created role's task, a reviewer's task or feature
   * branch): the task the event names, else what its agent's start prompt named, read as the start
   * read it; for a created role, the task_id= line's task in any state, matched in runStop against
   * the task its run recorded. Nothing when the stop names nothing.
   */
  private stopTarget(role: RoleName): { taskId?: string; featureId?: string } {
    const { event } = this;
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
   */
  private runStop(role: RoleName): Decision {
    const { event } = this;
    const target = this.stopTarget(role);
    const named = target.taskId !== undefined || target.featureId !== undefined;
    // A stop whose subagent's start was bound to a still open run ends that run, whatever else is open: the
    // binding tells the runs apart, as the several-open refusal and the ended-with-task guard cannot. Only
    // a start's bind counts, never a stop's naming, and a stop naming something else keeps the rules below.
    const known = event.hostAgentId === undefined ? null : this.store.agentRun(role, event.host, event.hostAgentId);
    if (known !== null) {
      if ((this.session !== null && known.sessionId !== this.session) || !this.stopNames(target, known)) {
        return { decision: "allow", reason: "the stop conflicts with its bound run, so no run was changed" };
      }
      if (known.endedAt === null) return this.endStoppedRun(role, known);
      if (event.cost !== null && event.cost !== undefined && known.cost === null && known.stopCause !== "not_started") {
        this.store.setRunCost(this.actor, known.id, event.cost, this.stopUsage(), transcriptModel(event), event.hostAgentId, event.effort);
        this.run = known.id;
      }
      return { decision: "allow", reason: `the stop belongs to ended ${role} run ${known.id}` };
    }
    const own = event.hostAgentId === undefined ? null : this.store.boundAgentRun(role, event.host, event.hostAgentId);
    if (own !== null && own.endedAt === null && (this.session === null || own.sessionId === this.session) && this.stopNames(target, own)) return this.endStoppedRun(role, own);
    let untargeted = false;
    const ownHost = (run: Run) => run.createdBy.kind === "agent" && run.createdBy.host === event.host;
    // A stop ends only a run its own host started: another host's run is not this host's to end.
    let open = this.store
      .openRuns(role, target.taskId)
      .filter(ownHost)
      .filter((run) => this.session === null || run.sessionId === this.session)
      .filter((run) => { const bound = this.store.boundAgentId(run.id); return bound === null || bound === event.hostAgentId; })
      .filter((run) => target.featureId === undefined || run.featureId === target.featureId);
    if (open.length === 0 && role !== WORKER && role !== REVIEWER && target.taskId !== undefined) {
      open = this.store.openRuns(role).filter((run) => ownHost(run) && run.taskId === null && (this.session === null || run.sessionId === this.session) && this.store.boundAgentId(run.id) === null);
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

  /** True when `run` is on what the stop names (stopTarget), or the stop names nothing. */
  private stopNames(target: { taskId?: string; featureId?: string }, run: Run): boolean {
    return (target.taskId === undefined || run.taskId === target.taskId) && (target.featureId === undefined || run.featureId === target.featureId);
  }

  /** Ends the run a stop is found to be of, with the stop's cost and its subagent. */
  private endStoppedRun(role: RoleName, run: Run): Decision {
    const { event } = this;
    const outcome = this.outcomeOf(run);
    // The stop's transcript names the model the run ran on; with no transcript evidence the model stays as it was,
    // empty unless an earlier stop reported one (trustmybot/tmb#834). Its effort goes the same way.
    // The stop names its subagent on the run, so a resume of it reopens the run (trustmybot/tmb#736).
    this.store.endRun(this.actor, run.id, {
      outcome,
      ...this.stopCostOn(run),
      model: transcriptModel(event),
      ...(event.effort === undefined ? {} : { effort: event.effort }),
      ...(event.hostAgentId === undefined ? {} : { hostAgentId: event.hostAgentId }),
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
  private lateCost(role: RoleName, target: { taskId?: string; featureId?: string }): Decision {
    const { event } = this;
    const named = target.taskId !== undefined || target.featureId !== undefined;
    const which = named ? ` on ${describeTarget(target)}` : "";
    const none = `no open ${role} run${which} to end`;
    if (!event.cost) return { decision: "allow", reason: none };
    const newest = this.store.latestHostRun(role, event.host, target.taskId, this.session ?? undefined, target.featureId);
    if (newest === null) return { decision: "allow", reason: none };
    const candidates = this.store
      .runsEndedSince(role, newest.startedAt)
      .filter((run) => run.createdBy.kind === "agent" && run.createdBy.host === event.host)
      .filter((run) => this.session === null || run.sessionId === this.session)
      .filter((run) => target.taskId === undefined || run.taskId === target.taskId)
      .filter((run) => target.featureId === undefined || run.featureId === target.featureId)
      .filter((run) => this.store.boundAgentId(run.id) === null)
      .filter((run) => run.cost === null && run.stopCause !== "not_started" && run.taskId !== null && this.store.getTask(run.taskId)?.state !== IN_PROGRESS);
    if (candidates.length === 0) return { decision: "allow", reason: none };
    if (candidates.length > 1) {
      const ids = candidates.map((run) => run.id).join(", ");
      return { decision: "allow", reason: `${none}, and ${role} runs ${ids} each ended with their task without a cost, so the stop's cost was written to none of them` };
    }
    const run = candidates[0]!;
    this.store.setRunCost(this.actor, run.id, event.cost, this.stopUsage(), transcriptModel(event), event.hostAgentId, event.effort);
    this.run = run.id;
    return { decision: "allow", reason: `${role} run ${run.id} had ended with its task, so the stop's cost was written to it` };
  }

  /**
   * The cost and usage a stop writes on the run it ends. A host's stop reads the subagent's whole
   * transcript, and a resumed subagent's transcript goes on in the same file, so a reopened run's second
   * stop already holds the first stop's tokens and tool calls: they replace the first's, never add to it
   * (trustmybot/tmb#736). A stop that measured nothing keeps what the earlier stop measured.
   */
  private stopCostOn(run: Run): { cost: ModelUsage[] | null; usage: RunUsage } {
    const usage = this.stopUsage();
    const keepsEarlier = usage.usageSource === "not_measured" && run.cost !== null && run.usageSource !== null;
    return { cost: this.event.cost ?? null, usage: keepsEarlier ? { ...usage, usageSource: run.usageSource! } : usage };
  }

  /**
   * What the stop says of its run's usage (trustmybot/tmb#256): the source the host named for its cost,
   * the host's own report for a cost with none named, not measured when it carried no cost; and its
   * tool calls when the host counted them.
   */
  private stopUsage(): RunUsage {
    const { event } = this;
    const usageSource: UsageSource = event.cost ? (event.usageSource ?? "host_report") : "not_measured";
    return { usageSource, ...(event.toolCalls === undefined ? {} : { toolCalls: event.toolCalls }), ...(event.tools === undefined ? {} : { tools: event.tools }) };
  }

  /**
   * How a run ended (trustmybot/tmb#133): a worker finished when its task left the open state during
   * the run, to in review or closed, since a worker starts only on an open task; a reviewer finished
   * when it recorded a verdict during the run; a created role's agent finished when it names no task
   * or a task no longer open (trustmybot/tmb#437). Any other end is a stop.
   */
  /**
   * The open task whose worktree holds `folder`, compared resolved and at a path separator; none when
   * no open task's does. Of nested worktrees that hold it, the deepest, with the longest resolved path.
   */
  private openTaskHolding(folder: string): { id: string; worktree: string } | undefined {
    const here = resolvedPath(folder);
    let holder: { id: string; worktree: string; resolved: string } | undefined;
    for (const open of this.store.listTasks(IN_PROGRESS)) {
      if (open.worktree === null) continue;
      const worktree = resolvedPath(open.worktree);
      const holds = here === worktree || here.startsWith(worktree.endsWith(path.sep) ? worktree : worktree + path.sep);
      if (holds && (holder === undefined || worktree.length > holder.resolved.length)) holder = { id: open.id, worktree: open.worktree, resolved: worktree };
    }
    return holder === undefined ? undefined : { id: holder.id, worktree: holder.worktree };
  }

  private outcomeOf(run: Run): string {
    if (run.role === WORKER) {
      const task = run.taskId === null ? null : this.store.getTask(run.taskId);
      return task !== null && task.state !== IN_PROGRESS ? FINISHED : STOPPED;
    }
    if (run.role === REVIEWER) return this.store.listRunReviews(run.id).length > 0 ? FINISHED : STOPPED;
    // A created role's agent with no task ends its work when it stops; with a task, when the task left open.
    if (run.taskId === null) return FINISHED;
    return this.store.getTask(run.taskId)?.state === IN_PROGRESS ? STOPPED : FINISHED;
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
      const owner = this.openTaskHolding(event.action);
      if (owner !== undefined && owner.id !== event.task) {
        return {
          decision: "deny",
          reason: `the worker's folder ${event.action} is inside task ${owner.id}'s worktree ${owner.worktree}, so it may not close task ${event.task}: a worker closes only the task it was started for. Close task ${event.task} from its own worker.`,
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
 * readable record the event is first written as a gate decision `pending`, under the session the
 * event came from, committed before the
 * rules run, so a hook that hangs or crashes leaves a record (trustmybot/tmb#445); the rules then
 * answer it once, together with the run they start or end, which the decision names. Rules that throw answer `deny` with the
 * error, in a write of its own; when that write fails too the decision stays `pending`.
 */
export function decide(event: TmbEvent, openRecord: OpenRecord = openProjectStore): Decision {
  const opened = openRecord(event.projectDir, { create: false });
  if (!opened.ok) return opened.error.failure === "missing" ? { decision: "allow" } : unreadableRecord(opened.error);
  const store = opened.store;
  try {
    // A subagent's tool call is recorded only when it reopens or binds a run: every other such call is no decision.
    if (event.type === "agent-tool-call" && reopenableRun(store, event) === null && bindableRun(store, event, existingSession(store, event)) === null) return { decision: "allow" };
    let asked: string;
    let session: string | null = null;
    try {
      asked = store.transaction(() => {
        if (event.role === MAIN_AGENT) event = { ...event, role: hostRole(store, event.host) };
        session = eventSession(store, event.host, event.parentHostSessionId ?? event.hostSessionId);
        return store.askGateDecision(actorOf(event, session), recordedEvent(event));
      });
    } catch (error) {
      return { decision: "deny", reason: `tmb could not record its decision in the project's record, so it allows nothing: ${message(error)}.` };
    }
    const actor = actorOf(event, session);
    try {
      return store.transaction(() => {
        const rules = new EventRules(store, event, session);
        const decision = rules.decide();
        store.answerGateDecision(actor, asked, decision.decision, decision.reason ?? NO_RULE_DENIES, rules.run);
        return decision;
      });
    } catch (error) {
      const reason = `tmb could not decide or record its decision in the project's record, so it allows nothing: ${message(error)}.`;
      try {
        store.answerGateDecision(actor, asked, "deny", reason);
      } catch {
        // The decision stays `pending`; tmb doctor names it once its hook is long over.
      }
      return { decision: "deny", reason };
    }
  } finally {
    opened.store.close();
  }
}

// A host set up as the reviewer reviews in its main agent, so no subagent start or stop marks
// its run. Its run opens at the host's session start, or when it next reads a brief after a
// verdict, and ends with the verdict it records or, failing that, with the session.
import { hostRole } from "../workspace/index.ts";
import { startBilling } from "./start-billing.ts";
import { type Actor, type Billing, type NewRun, type Role, type Run, type StopCause, type Store } from "../record/index.ts";

/** A run that did what it was started for: a worker's task left the open state, a reviewer recorded its verdict (trustmybot/tmb#133). */
export const FINISHED = "finished";
/** A run that ended any other way. */
export const STOPPED = "stopped";
/** The outcome of a reviewer host's run whose session ended before a verdict. */
export const NO_VERDICT = STOPPED;

/** Whether the host's main agent is the project's reviewer. */
export function isReviewerHost(store: Store, host: string): boolean {
  return hostRole(store, host) === "reviewer";
}

/** The reviewer host's main agent, in the host session it acts in when one is known (trustmybot/tmb#63). */
function reviewerActor(host: string, session?: string): Actor {
  return session === undefined ? { kind: "agent", role: "reviewer", host } : { kind: "agent", role: "reviewer", host, session };
}

/** The host's open reviewer runs, oldest first; the oldest is the one a verdict from that host is written by. */
export function openRunsOf(store: Store, host: string): Run[] {
  return store.openRuns("reviewer").filter((run) => run.createdBy.kind === "agent" && run.createdBy.host === host);
}

/** The run a host's main session claimed as its own (trustmybot/tmb#802), open or ended; null when it claimed none. */
export function claimedRunOf(store: Store, host: string, hostSessionId: string): Run | null {
  const session = store.sessions.factsOf(host, hostSessionId);
  return session === null ? null : store.claimedRun(session.id);
}

/** Opens a run for the reviewer host's main agent, in its session when one is known; returns its id. */
export function openHostReviewerRun(store: Store, host: string, session?: string): string {
  return store.appendRun(reviewerActor(host, session), { role: "reviewer", billing: startBilling(store, host, { session }) });
}

/** Opens a run for the reviewer host unless one is open already. */
export function ensureHostReviewerRun(store: Store, host: string, session?: string): void {
  if (isReviewerHost(store, host) && openRunsOf(store, host).length === 0) openHostReviewerRun(store, host, session);
}

/**
 * Ends one of the reviewer host's open runs with the outcome: the run `runId` names, when it is
 * one of them, such as the run a verdict was written by; otherwise the oldest. Returns its id, or
 * null when no such run was open.
 */
export function endHostReviewerRun(store: Store, host: string, outcome: string, runId?: string, session?: string): string | null {
  const open = openRunsOf(store, host);
  const run = runId === undefined ? open[0] : open.find((each) => each.id === runId);
  if (!run) return null;
  store.endRun(reviewerActor(host, session), run.id, { outcome });
  return run.id;
}

/** What a start says of its run: the effort and the model asked for, and the configured agent that runs it, each when the host says (trustmybot/tmb#256, trustmybot/tmb#411), its billing when the start has its own, and the run whose conversation it continues. */
export type RunStart = { effort?: string; requestedModel?: string; runner?: string; billing?: Billing; resumedFrom?: string; spawnName?: string };

/**
 * Opens a run of `role` on a task; returns its id. The task's earlier open runs of that role end
 * as stopped first (trustmybot/tmb#459): a new start on the task means the old agent is gone, and
 * a stop that names no task could never end it. The new run names the effort and model its start asked for and its runner, if any.
 */
export function startTaskRun(store: Store, actor: Actor, taskId: string, role: Role, start: RunStart = {}): string {
  return startRunAfter(store, actor, { taskId, role, ...start }, (open) => open.taskId === taskId);
}

/**
 * Opens `run` and returns its id; first, in the same transaction, every open run of its role that
 * `earlier` picks ends as stopped with no cost or cause: a new start there means the old agent is gone.
 * The run is billed as it says, else as startBilling says for the host it runs on, the one it names or else the actor's.
 */
export function startRunAfter(store: Store, actor: Actor, run: NewRun, earlier: (open: Run) => boolean): string {
  return store.transaction(() => {
    for (const open of store.openRuns(run.role)) if (earlier(open)) store.endRun(actor, open.id, { outcome: STOPPED, cost: null });
    const agent = actor.kind === "agent" ? actor : null;
    const host = run.host ?? agent?.host ?? null;
    return store.appendRun(actor, host === null ? run : { ...run, billing: startBilling(store, host, { own: run.billing, session: agent?.session }) });
  });
}

/** What a verdict judges: a feature branch. */
export type VerdictTarget = { featureId: string };

/**
 * The open reviewer run a verdict on `target` is written by (trustmybot/tmb#459): among the open
 * reviewer runs of `host`, the oldest that names the target, then the oldest that names nothing.
 * Undefined when no run fits.
 */
export function verdictRunOf(store: Store, host: string, target: VerdictTarget): Run | undefined {
  const open = openRunsOf(store, host);
  return open.find((run) => run.featureId === target.featureId) ?? open.find((run) => run.featureId === null && run.taskId === null);
}

/** Why runs a task's end stopped, and in what words: a drop kills them, with the drop's reason (trustmybot/tmb#256). */
export type RunStop = { cause: StopCause; detail: string };

/**
 * Ends every open run on a task, of any role, with the outcome (trustmybot/tmb#459): finished when
 * the task closes, stopped when it is dropped, then with the stop's cause and detail. The caller runs
 * it in the transaction that records the task's new state, so the two are written together.
 */
export function endTaskRuns(store: Store, actor: Actor, taskId: string, outcome: string, stop?: RunStop): void {
  // Every role, a created role's included (trustmybot/tmb#437), not only the shipped ones.
  for (const run of store.listTaskRuns(taskId)) {
    if (run.endedAt !== null) continue;
    store.endRun(actor, run.id, { outcome, cost: null, ...(stop === undefined ? {} : { stopCause: stop.cause, stopDetail: stop.detail }) });
  }
}

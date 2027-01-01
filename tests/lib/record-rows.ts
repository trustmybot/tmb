// Rows of the record that tests write or read and no product code does: a gate decision made at once, an
// import, every gate decision and the passed checks of a commit.
import { type Actor, type GateAnswer, type GateDecision, type NewPassedCheck, type Store, sessionOfActor } from "../../src/engine/record/index.ts";

/** A call of the gate asked and answered as the gate does it; returns its id, which a gate decision in the log keeps: a refusal, or an allow kept for its reason. */
export function writeGateDecision(store: Store, actor: Actor, given: { event: string; decision: GateAnswer; reason: string; runId?: string | null }): string {
  const id = store.askGateDecision(actor, given.event);
  store.answerGateDecision(actor, id, given.decision, given.reason, given.runId ?? null);
  return id;
}

/** A gate decision as a tmb that logged every call wrote it: `pending` in the log, then answered unless `decision` is left out. Returns its id. */
export function writeOlderGateDecision(store: Store, actor: Actor, given: { event: string; decision?: GateAnswer; reason?: string; runId?: string }): string {
  const id = store["log"].create(actor, "gate_decision", { event: given.event, decision: "pending", reason: null, session_id: sessionOfActor(actor), run_id: null });
  if (given.decision !== undefined) store["log"].update(actor, "gate_decision", id, { decision: given.decision, reason: given.reason ?? "no rule denies it", ...(given.runId === undefined ? {} : { run_id: given.runId }) });
  return id;
}

/** The newest allowed call of each kind, as the record holds it, the one first seen first. */
export function allowedGateCallsOf(store: Store): { type: string; role: string | null; taskId: string | null; hostAgentId: string | null; sessionId: string | null; runId: string | null; lastAt: string }[] {
  return store["log"].db
    .query("SELECT type, role, task_id AS taskId, host_agent_id AS hostAgentId, session_id AS sessionId, run_id AS runId, last_at AS lastAt FROM allowed_gate_calls ORDER BY rowid")
    .all() as ReturnType<typeof allowedGateCallsOf>;
}

/** Every gate decision, oldest first. */
export function gateDecisionsOf(store: Store): GateDecision[] {
  const rows = store["log"].db
    .query(
      `SELECT id, event, decision, reason, session_id AS sessionId, run_id AS runId, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt
       FROM gate_decisions ORDER BY id`,
    )
    .all() as (Omit<GateDecision, "createdBy"> & { createdBy: string })[];
  return rows.map((row) => ({ ...row, createdBy: JSON.parse(row.createdBy) as Actor }));
}

/** An import, as a tmb that took over a plugin's record wrote it, of one repo when `repo` names it; returns its id. */
export function writeImport(store: Store, actor: Actor, given: { source: string; repo?: string; detail: unknown }): string {
  return store["log"].create(actor, "import", { source: given.source, repo_id: given.repo === undefined ? null : store.mirror.repoId(actor, given.repo), detail: given.detail });
}

/** The passed checks held on a commit, in the order they ended. */
export function passedChecksOf(store: Store, commit: string): (NewPassedCheck & { id: string })[] {
  return store["log"].db
    .query(
      `SELECT id, remote_id AS remoteId, name, workflow, head_commit AS headCommit, conclusion, suite_attempt AS suiteAttempt, started_at AS startedAt, ended_at AS endedAt, url
       FROM passed_checks WHERE head_commit = ? ORDER BY ended_at, id`,
    )
    .all(commit) as (NewPassedCheck & { id: string })[];
}

// Rows of the record that tests write or read and no product code does: a gate decision made at once, an
// import, every gate decision, the passed checks of a commit and a host's report of a run.
import type { Actor, GateAnswer, GateDecision, HostProcess, HostReport, NewPassedCheck, Store } from "../../src/engine/record/index.ts";

/** A gate decision asked and answered as the gate does it; returns its id. */
export function writeGateDecision(store: Store, actor: Actor, given: { event: string; decision: GateAnswer; reason: string; runId?: string | null }): string {
  const id = store.askGateDecision(actor, given.event);
  store.answerGateDecision(actor, id, given.decision, given.reason, given.runId ?? null);
  return id;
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

/** What the host of a run reported, with its process's end; null on a run tmb did not start the host of. */
export function hostReportOf(store: Store, runId: string): (HostReport & HostProcess) | null {
  const { host_report: report } = store["log"].db.query("SELECT host_report FROM runs WHERE id = ?").get(runId) as { host_report: string | null };
  return report === null ? null : (JSON.parse(report) as HostReport & HostProcess);
}

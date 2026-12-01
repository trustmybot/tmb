// Agent runs and check runs: what ran, when, and how it ended.
import { type Actor, type Role, sessionOfActor } from "./actor.ts";
import { version } from "../platform/index.ts";
import { type EventLog, actorOf, nowIso } from "./event-log.ts";

/** Tokens one model used in a run, as the host reported them; never money (trustmybot/tmb#133). */
export type ModelUsage = { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
export type Run = {
  id: string;
  taskId: string | null;
  /** The feature branch a branch review's run reviewed; a worker's run reads its feature through its task. */
  featureId: string | null;
  role: Role;
  startedAt: string;
  endedAt: string | null;
  outcome: string | null;
  /** One entry per model, or null when the host gave none. */
  cost: ModelUsage[] | null;
  createdBy: Actor;
};
export type RunEnd = { endedAt?: string; outcome?: string | null; cost?: ModelUsage[] | null };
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
  role: Role;
  startedAt?: string;
  endedAt?: string | null;
  outcome?: string | null;
  cost?: ModelUsage[] | Record<string, unknown> | null;
  featureId?: string | null;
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
  task_id: string | null;
  feature_id: string | null;
  role: Role;
  started_at: string;
  ended_at: string | null;
  outcome: string | null;
  cost: string | null;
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
    taskId: row.task_id,
    featureId: row.feature_id,
    role: row.role,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    outcome: row.outcome,
    cost: row.cost === null ? null : (JSON.parse(row.cost) as ModelUsage[]),
    createdBy: actorOf(row.created_by),
  };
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

export class RunRepository {
  constructor(private readonly log: EventLog) {}

  /** Opens a run; it names the session its starter acted in, when there is one (trustmybot/tmb#63), and the tmb that serves it (trustmybot/tmb#406). */
  appendRun(actor: Actor, run: NewRun): string {
    const session = sessionOfActor(actor);
    return this.log.create(actor, "run", {
      ...(session === null ? {} : { session_id: session }),
      task_id: run.taskId ?? null,
      role: run.role,
      started_at: run.startedAt ?? nowIso(),
      ended_at: run.endedAt ?? null,
      outcome: run.outcome ?? null,
      cost: run.cost ?? null,
      feature_id: run.featureId ?? null,
      tmb_version: version,
    }, run.id);
  }

  endRun(actor: Actor, id: string, end: RunEnd = {}): void {
    this.log.update(actor, "run", id, {
      ended_at: end.endedAt ?? nowIso(),
      outcome: end.outcome ?? null,
      ...(end.cost === undefined || end.cost === null ? {} : { cost: end.cost }),
    });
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
  openRuns(role: Role, taskId?: string): Run[] {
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
  runsEndedSince(role: Role, since: string): Run[] {
    return (this.log.db.query("SELECT * FROM runs WHERE role = ? AND ended_at IS NOT NULL AND ended_at >= ? ORDER BY id").all(role, since) as RunRow[]).map(toRun);
  }

  /**
   * The newest run of a role an agent on `host` started, by start time; only on `taskId` when
   * given. Null when that host started none.
   */
  latestHostRun(role: Role, host: string, taskId?: string): Run | null {
    const where = "role = ? AND json_extract(created_by, '$.kind') = 'agent' AND json_extract(created_by, '$.host') = ?";
    const row = (
      taskId === undefined
        ? this.log.db.query(`SELECT * FROM runs WHERE ${where} ORDER BY started_at DESC, id DESC LIMIT 1`).get(role, host)
        : this.log.db.query(`SELECT * FROM runs WHERE ${where} AND task_id = ? ORDER BY started_at DESC, id DESC LIMIT 1`).get(role, host, taskId)
    ) as RunRow | null;
    return row ? toRun(row) : null;
  }

  /** Writes a cost onto a run, ended or not; its end and outcome stay as they are (trustmybot/tmb#133). */
  setRunCost(actor: Actor, id: string, cost: ModelUsage[]): void {
    this.log.update(actor, "run", id, { cost });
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
    else if (filter.state === "running") where.push(`${UNENDED} AND (runs.task_id IS NULL OR runs.task_id IN (SELECT id FROM tasks WHERE state = 'open'))`);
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

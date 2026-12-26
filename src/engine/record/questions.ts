// The questions roles asked the planner in the middle of a run, and their answers (trustmybot/tmb#1167). A question goes with
// the run that asked it; that run's continuation is a run of its own in the same session, linked by `resumed_from`.
import type { Actor } from "./actor.ts";
import { OPEN_FEATURE_STATES } from "./feature-dependencies.ts";
import { type EventLog, nowIso } from "./event-log.ts";
import { type AnsweredBy, IN_PROGRESS, PANEL_REPORT } from "./values.ts";

export type Question = {
  id: string;
  /** The run that asked. */
  runId: string;
  question: string;
  /** The answers the role offered; null when it offered none. */
  options: string[] | null;
  /** The answer the role recommends; null when it recommends none. */
  recommended: string | null;
  askedAt: string;
  answer: string | null;
  answeredBy: AnsweredBy | null;
  answeredAt: string | null;
};

export type NewQuestion = { runId: string; question: string; options?: readonly string[]; recommended?: string };

/** Why a question waits for nothing any more: the run or the state that took its place. */
export type QuestionOver =
  | { reason: "continued"; runId: string }
  | { reason: "task_closed"; taskId: string; state: string }
  | { reason: "feature_closed"; feature: string; state: string }
  | { reason: "reviewed"; feature: string }
  | { reason: "replaced"; runId: string };

type QuestionRow = {
  id: string;
  run_id: string;
  question: string;
  options: string | null;
  recommended: string | null;
  asked_at: string;
  answer: string | null;
  answered_by: AnsweredBy | null;
  answered_at: string | null;
};

const toQuestion = (row: QuestionRow): Question => ({
  id: row.id,
  runId: row.run_id,
  question: row.question,
  options: row.options === null ? null : (JSON.parse(row.options) as string[]),
  recommended: row.recommended,
  askedAt: row.asked_at,
  answer: row.answer,
  answeredBy: row.answered_by,
  answeredAt: row.answered_at,
});

type AskingRun = { id: string; role: string; task_id: string | null; feature_id: string | null; session_id: string | null };

export class QuestionRepository {
  constructor(private readonly log: EventLog) {}

  /** Saves a question of a run; its table refuses a second open one of the run. */
  ask(actor: Actor, { runId, question, options, recommended }: NewQuestion): Question {
    const id = this.log.transaction(() =>
      this.log.create(actor, "question", { run_id: runId, question, options: options === undefined ? null : [...options], recommended: recommended ?? null, asked_at: nowIso() }),
    );
    return this.get(id)!;
  }

  answer(actor: Actor, id: string, answer: string, answeredBy: AnsweredBy): Question {
    this.log.transaction(() => this.log.update(actor, "question", id, { answer, answered_by: answeredBy, answered_at: nowIso() }));
    return this.get(id)!;
  }

  get(id: string): Question | null {
    const row = this.log.db.query("SELECT * FROM questions WHERE id = ?").get(id) as QuestionRow | null;
    return row === null ? null : toQuestion(row);
  }

  /** The newest question of a run, answered or not; null when it asked none. */
  ofRun(runId: string): Question | null {
    const row = this.log.db.query("SELECT * FROM questions WHERE run_id = ? ORDER BY id DESC LIMIT 1").get(runId) as QuestionRow | null;
    return row === null ? null : toQuestion(row);
  }

  /** Every question that still waits, for its answer or for its run to be continued with it, newest first. */
  waiting(): Question[] {
    const rows = this.log.db.query("SELECT * FROM questions ORDER BY id DESC").all() as QuestionRow[];
    return rows.map(toQuestion).filter((question) => this.over(question) === null);
  }

  /** The question that waits on a task, or on a feature branch's review; null when none does. */
  waitingOn(target: { taskId: string } | { featureId: string }): Question | null {
    const [column, id] = "taskId" in target ? ["task_id", target.taskId] : ["feature_id", target.featureId];
    const rows = this.log.db.query(`SELECT questions.* FROM questions JOIN runs ON runs.id = questions.run_id WHERE runs.${column} = ? ORDER BY questions.id DESC`).all(id) as QuestionRow[];
    return rows.map(toQuestion).find((question) => this.over(question) === null) ?? null;
  }

  /** The run that continued the conversation of the run `runId` with an answer; null while none did. */
  continuationOf(runId: string): string | null {
    const row = this.log.db
      .query("SELECT next.id FROM runs AS next JOIN runs AS asked ON asked.id = next.resumed_from WHERE asked.id = ? AND next.session_id = asked.session_id ORDER BY next.id LIMIT 1")
      .get(runId) as { id: string } | null;
    return row?.id ?? null;
  }

  /**
   * Why the question waits for nothing any more, or null while it waits: its run was continued, its work ended or was
   * reviewed after it was asked, or a newer start of its role took that work over. A run on no task and no feature branch
   * is never replaced, as nothing says that a later run of its role does the same work.
   */
  over({ runId, askedAt }: Pick<Question, "runId" | "askedAt">): QuestionOver | null {
    const { db } = this.log;
    const run = db.query("SELECT id, role, task_id, feature_id, session_id FROM runs WHERE id = ?").get(runId) as AskingRun;
    const next = this.continuationOf(runId);
    if (next !== null) return { reason: "continued", runId: next };
    if (run.task_id !== null) {
      const { state } = db.query("SELECT state FROM tasks WHERE id = ?").get(run.task_id) as { state: string };
      if (state !== IN_PROGRESS) return { reason: "task_closed", taskId: run.task_id, state };
    }
    if (run.feature_id !== null) {
      const { name, state } = db.query("SELECT name, state FROM features WHERE id = ?").get(run.feature_id) as { name: string; state: string };
      if (!(OPEN_FEATURE_STATES as readonly string[]).includes(state)) return { reason: "feature_closed", feature: name, state };
      const judged = db
        .query("SELECT 1 FROM reviews WHERE feature_id = ?1 AND created_at > ?2 AND (verdict <> ?3 OR run_id = ?4) UNION ALL SELECT 1 FROM waivers WHERE feature_id = ?1 AND created_at > ?2 LIMIT 1")
        .get(run.feature_id, askedAt, PANEL_REPORT, runId);
      if (judged !== null) return { reason: "reviewed", feature: name };
    }
    if (run.task_id === null && run.feature_id === null) return null;
    const later = db.query("SELECT id FROM runs WHERE role = ? AND id > ? AND task_id IS ? AND feature_id IS ? ORDER BY id DESC LIMIT 1").get(run.role, run.id, run.task_id, run.feature_id) as { id: string } | null;
    return later === null ? null : { reason: "replaced", runId: later.id };
  }
}

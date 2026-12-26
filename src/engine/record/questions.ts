// The questions roles asked the planner in the middle of a run, and their answers (trustmybot/tmb#1167). A question goes with
// the run that asked it; that run's continuation is a run of its own in the same session, linked by `resumed_from`.
import { type Actor, REVIEWER } from "./actor.ts";
import type { ProcessMark } from "../platform/index.ts";
import { type EventLog, nowIso } from "./event-log.ts";
import { type AnsweredBy, IN_PROGRESS, OPEN_FEATURE_STATES, PANEL_REPORT } from "./values.ts";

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

/** The event data key that names the start that goes on with an answer, and its processes. */
const RESERVED_BY = "reserved_by";

/** The start that goes on with an answer, by its id, and its processes: `tmb role start` and, once it runs, its host. */
export type QuestionReservation = { startId: string; processes: ProcessMark[] };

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

type AskingRun = { id: string; role: string; host: string | null; task_id: string | null; feature_id: string | null };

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

  /** Keeps an answered question for one start, which takes the place of an earlier one; nothing of the question itself changes. */
  reserve(actor: Actor, { id, answeredAt }: Question, reservation: QuestionReservation): void {
    // An update must set a column, so the answer's time is written as it is.
    this.log.update(actor, "question", id, { answered_at: answeredAt, [RESERVED_BY]: reservation });
  }

  /** The newest start an answered question was kept for, whether or not it still runs; null when none was. */
  reservation(id: string): QuestionReservation | null {
    const row = this.log.db
      .query(`SELECT json_extract(data, '$.${RESERVED_BY}') AS reservation FROM events WHERE record_kind = 'question' AND record_id = ? AND json_extract(data, '$.${RESERVED_BY}') IS NOT NULL ORDER BY id DESC LIMIT 1`)
      .get(id) as { reservation: string } | null;
    return row === null ? null : (JSON.parse(row.reservation) as QuestionReservation);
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

  /** Every question the runs on a task asked, answered or not, oldest first. */
  ofTask(taskId: string): Question[] {
    const rows = this.log.db.query("SELECT questions.* FROM questions JOIN runs ON runs.id = questions.run_id WHERE runs.task_id = ? ORDER BY questions.id").all(taskId) as QuestionRow[];
    return rows.map(toQuestion);
  }

  /** Every question that still waits, for its answer or for its run to be continued with it, newest first. */
  waiting(): Question[] {
    const rows = this.log.db.query("SELECT * FROM questions ORDER BY id DESC").all() as QuestionRow[];
    return rows.map(toQuestion).filter((question) => this.over(question) === null);
  }

  /**
   * The question a task's or a feature branch's brief shows: the one that waits, or the newest when it was answered and a
   * newer run took the work over, as that run never saw the answer. Null when there is none; `host` leaves out the other hosts'.
   */
  shownOn(target: { taskId: string } | { featureId: string }, host?: string): Question | null {
    const [column, id] = "taskId" in target ? ["task_id", target.taskId] : ["feature_id", target.featureId];
    const rows = this.log.db.query(`SELECT questions.* FROM questions JOIN runs ON runs.id = questions.run_id WHERE runs.${column} = ?1 AND (?2 IS NULL OR runs.host = ?2) ORDER BY questions.id DESC`).all(id, host ?? null) as QuestionRow[];
    const found = rows.map(toQuestion);
    const newest = found[0];
    return found.find((question) => this.over(question) === null) ?? (newest?.answer != null && this.over(newest)?.reason === "replaced" ? newest : null);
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
   * is never replaced, as nothing says that a later run of its role does the same work; nor is a reviewer's by another
   * host's, as the hosts of a panel review work side by side.
   */
  over({ runId, askedAt }: Pick<Question, "runId" | "askedAt">): QuestionOver | null {
    const { db } = this.log;
    const run = db.query("SELECT id, role, host, task_id, feature_id FROM runs WHERE id = ?").get(runId) as AskingRun;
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
    const later = db.query("SELECT id FROM runs WHERE role = ?1 AND id > ?2 AND task_id IS ?3 AND feature_id IS ?4 AND (?1 <> ?5 OR host IS ?6) ORDER BY id DESC LIMIT 1").get(run.role, run.id, run.task_id, run.feature_id, REVIEWER, run.host) as { id: string } | null;
    return later === null ? null : { reason: "replaced", runId: later.id };
  }
}

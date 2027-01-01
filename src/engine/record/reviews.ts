// Reviews and what stands beside them: the Human's waivers, and the marks tmb set on commits.
import type { Actor } from "./actor.ts";
import { type EntryDetail, type EventLog, actorOf } from "./event-log.ts";
import { type EntryColumns, entryData } from "./packed-entries.ts";
import { PANEL_REPORT, ValueError } from "./values.ts";

/** A Human waiver of a review at one commit, of one task or one feature branch; or one a rebase carried. */
export type NewWaiver = { taskId?: string | null; featureId?: string | null; commitSha: string; reason: string; carriedFrom?: string | null; detail?: EntryDetail };
export type WaiverEntry = {
  id: string;
  taskId: string | null;
  featureId: string | null;
  carriedFrom: string | null;
  commitSha: string;
  reason: string;
  createdBy: Actor;
  createdAt: string;
};
/** The mark tmb set, or tried to set, on a commit for a verdict or a waiver. */
export type NewReviewMark = {
  taskId?: string | null;
  featureId?: string | null;
  commitSha: string;
  kind: string;
  state: string;
  sentAt?: string | null;
  /** The text the remote is shown. */
  description: string;
  detail?: EntryDetail;
};
export type ReviewMark = {
  id: string;
  taskId: string | null;
  featureId: string | null;
  commitSha: string;
  kind: string;
  state: string;
  sentAt: string | null;
  description: string;
  createdBy: Actor;
  createdAt: string;
};
/** A review names exactly one of the task or the feature branch it judged, and the commit it judged it at (trustmybot/tmb#406). */
export type NewReview = {
  id?: string;
  taskId?: string | null;
  featureId?: string | null;
  commitSha: string;
  /** `pass`, `fail`, or `PANEL_REPORT` for one panel reviewer's report or answer. */
  verdict: string;
  findings?: unknown[];
  /** The reviewer run that wrote it. */
  runId?: string | null;
  /** The review a rebase carried to this commit. */
  carriedFrom?: string | null;
  detail?: EntryDetail;
};
/**
 * A recorded review. It names its task or its feature branch; a review from before version 24 of a
 * commit no task held names neither. Its commit is the empty text only on a review from before
 * version 24 that named none.
 */
export type Review = {
  id: string;
  verdict: string;
  findings: unknown[];
  taskId: string | null;
  featureId: string | null;
  commitSha: string;
  runId: string | null;
  carriedFrom: string | null;
  createdBy: Actor;
  createdAt: string;
};

/** A feature branch's failed review; `round` is which failed review of the branch it is, from 1. */
export type FailedReview = { review: Review; round: number };

type WaiverRow = {
  id: string;
  task_id: string | null;
  feature_id: string | null;
  carried_from: string | null;
  commit_sha: string;
  reason: string;
  created_by: string;
  created_at: string;
};
type ReviewMarkRow = EntryColumns & {
  id: string;
  task_id: string | null;
  feature_id: string | null;
  commit_sha: string;
  kind: string;
  state: string;
  sent_at: string | null;
  event_id: string;
  created_by: string;
  created_at: string;
};
type ReviewRow = {
  id: string;
  verdict: string;
  findings: string;
  task_id: string | null;
  feature_id: string | null;
  commit_sha: string;
  run_id: string | null;
  carried_from?: string | null;
  created_by: string;
  created_at: string;
};

function toWaiver(row: WaiverRow): WaiverEntry {
  return {
    id: row.id,
    taskId: row.task_id,
    featureId: row.feature_id,
    carriedFrom: row.carried_from,
    commitSha: row.commit_sha,
    reason: row.reason,
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
  };
}

function toReviewMark(row: ReviewMarkRow): ReviewMark {
  const data = entryData({ ...row, id: row.event_id }) as { description?: unknown };
  return {
    id: row.id,
    taskId: row.task_id,
    featureId: row.feature_id,
    commitSha: row.commit_sha,
    kind: row.kind,
    state: row.state,
    sentAt: row.sent_at,
    description: typeof data.description === "string" ? data.description : "",
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
  };
}

function toReview(row: ReviewRow): Review {
  return {
    id: row.id,
    verdict: row.verdict,
    findings: JSON.parse(row.findings) as unknown[],
    taskId: row.task_id,
    featureId: row.feature_id,
    commitSha: row.commit_sha,
    runId: row.run_id,
    carriedFrom: row.carried_from ?? null,
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
  };
}

/** Leaves the panel reports out: a query of `reviews` whose rows are read as verdicts holds to it. */
const IS_VERDICT = `verdict <> '${PANEL_REPORT}'`;

export class ReviewRepository {
  constructor(private readonly log: EventLog) {}

  /** Records a review; one that names neither or both of a task and a feature branch, or no commit, is refused, and so is a panel report of a task, or with no run to name its host. */
  appendReview(actor: Actor, review: NewReview): string {
    const taskId = review.taskId ?? null;
    const featureId = review.featureId ?? null;
    if ((taskId === null) === (featureId === null)) {
      throw new ValueError(`a review names exactly one of its task and its feature branch, got ${taskId === null ? "neither" : `task ${taskId} and feature branch ${featureId}`}`);
    }
    if (typeof review.commitSha !== "string" || review.commitSha.trim() === "") {
      throw new ValueError(`a review names the commit it judged, got ${JSON.stringify(review.commitSha)}`);
    }
    if (review.verdict === PANEL_REPORT && (featureId === null || (review.runId ?? null) === null)) {
      throw new ValueError(`a panel report names its feature branch and the run that wrote it, got feature branch ${featureId ?? "none"} and run ${review.runId ?? "none"}`);
    }
    return this.log.create(actor, "review", {
      task_id: taskId,
      feature_id: featureId,
      commit_sha: review.commitSha,
      verdict: review.verdict,
      findings: review.findings ?? [],
      run_id: review.runId ?? null,
      ...(review.carriedFrom === undefined || review.carriedFrom === null ? {} : { carried_from: review.carriedFrom }),
      ...review.detail,
    }, review.id);
  }

  /** What a run wrote, its verdicts and its panel reports, oldest first. */
  listRunReviews(runId: string): Review[] {
    const rows = this.log.db.query("SELECT * FROM reviews WHERE run_id = ? ORDER BY id").all(runId) as ReviewRow[];
    return rows.map(toReview);
  }

  /** The passes and fails of one feature branch, oldest first, without its panel reports. */
  listFeatureReviews(featureId: string): Review[] {
    const rows = this.log.db.query(`SELECT * FROM reviews WHERE feature_id = ? AND ${IS_VERDICT} ORDER BY id`).all(featureId) as ReviewRow[];
    return rows.map(toReview);
  }

  /** The panel reports and answers of one feature branch, oldest first; each one's host and model are its run's. */
  listPanelReports(featureId: string): Review[] {
    const rows = this.log.db.query("SELECT * FROM reviews WHERE feature_id = ? AND verdict = ? ORDER BY id").all(featureId, PANEL_REPORT) as ReviewRow[];
    return rows.map(toReview);
  }

  /** The reviews of an old per-task task's commits, oldest first; never a panel report, which names a feature branch. */
  listTaskReviews(taskId: string): Review[] {
    const rows = this.log.db.query("SELECT * FROM reviews WHERE task_id = ? ORDER BY id").all(taskId) as ReviewRow[];
    return rows.map(toReview);
  }

  /** Every pass and fail of one commit, whatever it judged, oldest first, without panel reports. */
  listCommitReviews(commitSha: string): Review[] {
    const rows = this.log.db.query(`SELECT * FROM reviews WHERE commit_sha = ? AND ${IS_VERDICT} ORDER BY id`).all(commitSha) as ReviewRow[];
    return rows.map(toReview);
  }

  /** Every pass and fail as listCommitReviews gives them, by one read of the table, for a caller that asks about many commits. */
  verdictsByCommit(): (commitSha: string) => Review[] {
    const rows = Map.groupBy(this.log.db.query(`SELECT * FROM reviews WHERE ${IS_VERDICT} ORDER BY id`).all() as ReviewRow[], (row) => row.commit_sha);
    return (commitSha) => (rows.get(commitSha) ?? []).map(toReview);
  }

  getReview(id: string): Review | null {
    const row = this.log.db.query("SELECT * FROM reviews WHERE id = ?").get(id) as ReviewRow | null;
    return row === null ? null : toReview(row);
  }

  /** Every pass and fail, oldest first, without panel reports. */
  listReviews(): Review[] {
    const rows = this.log.db.query(`SELECT * FROM reviews WHERE ${IS_VERDICT} ORDER BY id`).all() as ReviewRow[];
    return rows.map(toReview);
  }

  /** The fails of feature branches given from `since` on and before `until`, ISO times, newest first, without panel reports; one a rebase carried is not a review of its own. */
  listFailedReviews({ since, until, featureId }: { since?: string; until?: string; featureId?: string }): FailedReview[] {
    const rows = this.log.db
      .query(
        `SELECT * FROM (SELECT *, row_number() OVER (PARTITION BY feature_id ORDER BY julianday(created_at), id) AS round
                        FROM reviews WHERE feature_id IS NOT NULL AND verdict = 'fail' AND carried_from IS NULL)
         WHERE ($feature IS NULL OR feature_id = $feature) AND ($since IS NULL OR julianday(created_at) >= julianday($since)) AND ($until IS NULL OR julianday(created_at) < julianday($until))
         ORDER BY julianday(created_at) DESC, id DESC`,
      )
      .all({ $feature: featureId ?? null, $since: since ?? null, $until: until ?? null }) as (ReviewRow & { round: number })[];
    return rows.map((row) => ({ review: toReview(row), round: row.round }));
  }

  recordWaiver(actor: Actor, waiver: NewWaiver): string {
    return this.log.create(actor, "waiver", {
      ...waiver.detail,
      task_id: waiver.taskId ?? null,
      feature_id: waiver.featureId ?? null,
      carried_from: waiver.carriedFrom ?? null,
      commit_sha: waiver.commitSha,
      reason: waiver.reason,
    });
  }

  /** Every waiver, oldest first. */
  listWaivers(): WaiverEntry[] {
    return (this.log.db.query("SELECT * FROM waivers ORDER BY id").all() as WaiverRow[]).map(toWaiver);
  }

  getWaiver(id: string): WaiverEntry | null {
    const row = this.log.db.query("SELECT * FROM waivers WHERE id = ?").get(id) as WaiverRow | null;
    return row ? toWaiver(row) : null;
  }

  recordReviewMark(actor: Actor, mark: NewReviewMark): string {
    return this.log.create(actor, "review_mark", {
      ...mark.detail,
      task_id: mark.taskId ?? null,
      feature_id: mark.featureId ?? null,
      commit_sha: mark.commitSha,
      kind: mark.kind,
      state: mark.state,
      sent_at: mark.sentAt ?? null,
      description: mark.description,
    });
  }

  /** Records that the remote now has a mark recorded as not sent. */
  markSent(actor: Actor, id: string, at: string): void {
    this.log.update(actor, "review_mark", id, { sent_at: at });
  }

  /** Every review mark, oldest first, with the text it was set with. */
  listReviewMarks(): ReviewMark[] {
    const rows = this.log.db
      .query("SELECT m.*, e.id AS event_id, e.data AS data, e.packed AS packed FROM review_marks m JOIN events e ON e.record_id = m.id AND e.type = 'created' ORDER BY m.id")
      .all() as ReviewMarkRow[];
    return rows.map(toReviewMark);
  }
}

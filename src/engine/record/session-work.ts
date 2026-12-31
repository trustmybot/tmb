// Which sessions work on an issue or a pull request, or did before (trustmybot/tmb#1146), from who wrote the record's own events. A change
// of a label or a field is no work. Which of these sessions hears of a change is decided elsewhere; this file only finds them.
import type { EventLog } from "./event-log.ts";
import { newestInChain } from "./conversations.ts";
import { HAS_TMB_WORK } from "./tmb-work.ts";
import { ABANDONED, DONE, OPEN_FEATURE_STATES } from "./values.ts";

/** What a change is about: an issue, or a pull request with the issues it belongs to. */
export type WorkItem = { issueIds: readonly string[]; pullRequestId: string | null };

/** The current session of the conversation that did the work, and the newest event by which it did the work. */
export type SessionWork = { sessionId: string; eventId: string };

const listed = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(", ");
/** The feature branch of the pull request ?1: its own, else its task's. */
const FEATURE_OF_PULL = "(SELECT coalesce(p.feature_id, t.feature_id) FROM pull_requests p LEFT JOIN tasks t ON t.id = p.task_id WHERE p.id = ?1)";
/** The issues of ?1, the parents of each and its sub-issues. */
const FAMILY = `
  SELECT value FROM json_each(?1)
  UNION SELECT target_id FROM issue_links WHERE kind = 'parent' AND removed_at IS NULL AND issue_id IN (SELECT value FROM json_each(?1))
  UNION SELECT issue_id FROM issue_links WHERE kind = 'parent' AND removed_at IS NULL AND target_id IN (SELECT value FROM json_each(?1))`;

export class SessionWorkRepository {
  constructor(private readonly log: EventLog) {}

  /** The issues a pull request belongs to: those of its task or its feature branch's tasks, and those on its remote that it closes. */
  issuesOfPullRequest(pullRequestId: string): string[] {
    const rows = this.log.db
      .query(
        `SELECT issue_id AS id FROM tasks WHERE state <> '${ABANDONED}' AND (id = (SELECT task_id FROM pull_requests WHERE id = ?1) OR feature_id = ${FEATURE_OF_PULL})
         UNION SELECT i.id FROM pull_requests p JOIN json_each(p.closes) c JOIN issues i ON i.remote = p.remote AND i.remote_url LIKE '%/issues/' || c.value WHERE p.id = ?1`,
      )
      .all(pullRequestId) as { id: string }[];
    return rows.map(({ id }) => id);
  }

  /** The sessions that started an open feature branch or an unfinished task for the pull request, or, for an issue, for that issue. */
  doing({ issueIds, pullRequestId }: WorkItem): SessionWork[] {
    const tasks = `SELECT id, feature_id FROM tasks WHERE state <> '${ABANDONED}' AND`;
    const mine = pullRequestId === null ? `${tasks} issue_id IN (SELECT value FROM json_each(?1))` : `${tasks} (id = (SELECT task_id FROM pull_requests WHERE id = ?1) OR feature_id = ${FEATURE_OF_PULL})`;
    const feature = pullRequestId === null ? "SELECT feature_id FROM mine" : `SELECT ${FEATURE_OF_PULL}`;
    return this.startersOf(
      `WITH mine AS (${mine})
       SELECT id FROM tasks WHERE state <> '${DONE}' AND id IN (SELECT id FROM mine)
       UNION SELECT id FROM features WHERE state IN (${listed(OPEN_FEATURE_STATES)}) AND id IN (${feature})`,
      pullRequestId ?? JSON.stringify(issueIds),
    );
  }

  /** The sessions that started a task on one of the issues, its parent or a sub-issue, or wrote a note or a decision there. */
  worked(issueIds: readonly string[]): SessionWork[] {
    return this.startersOf(
      `WITH family AS (${FAMILY})
       SELECT id FROM tasks WHERE issue_id IN (SELECT value FROM family)
       UNION SELECT id FROM comments WHERE kind IN ('note', 'decision') AND issue_id IN (SELECT value FROM family)`,
      JSON.stringify(issueIds),
    );
  }

  /** Whether the session, or another one of its conversation, has tmb work: the usage of one with none is not kept. */
  hasTmbWork(sessionId: string): boolean {
    return this.log.db.query(`SELECT 1 FROM sessions WHERE id = ? AND ${HAS_TMB_WORK}`).get(sessionId) !== null;
  }

  /** The sessions that made the records `ids` selects, each with its newest. */
  private startersOf(ids: string, value: string): SessionWork[] {
    const works = this.log.db
      .query(`SELECT actor_session AS sessionId, max(id) AS eventId FROM events WHERE type = 'created' AND actor_session IS NOT NULL AND record_id IN (${ids}) GROUP BY actor_session ORDER BY actor_session`)
      .all(value) as SessionWork[];
    return works.map(({ sessionId, eventId }) => ({ sessionId: newestInChain(this.log, sessionId), eventId }));
  }
}

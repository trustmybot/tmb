// Which sessions work on an issue or a pull request, or did before (trustmybot/tmb#1146), from who wrote the record's own events. A change
// of a label or a field is no work. Which of these sessions hears of a change is decided elsewhere; this file only finds them.
import type { EventLog } from "./event-log.ts";
import { newestInChain } from "./conversations.ts";
import type { StoredEvent } from "./projections.ts";
import { HAS_TMB_WORK } from "./tmb-work.ts";
import { ABANDONED, DONE, MERGED, OPEN_FEATURE_STATES } from "./values.ts";
import type { LinkToWork } from "./work-base.ts";

/** What a change is about: an issue, or a pull request with the issues it belongs to. */
export type WorkItem = { issueIds: readonly string[]; pullRequestId: string | null };

/** The current session of the conversation that did the work, and the newest event by which it did the work. */
export type SessionWork = { sessionId: string; eventId: string };

/** A session that ran a task or wrote an event of it. */
export type TaskSession = { taskId: string; id: string; host: string; role: string };
/**
 * A merged pull request by one of its links to a task: when it merged, by the remote's time where it gave one, whether the task's own commit is
 * its head or in what the record holds of its commits, and whether the record holds them all.
 */
export type LinkedMerge = LinkToWork & { taskId: string; mergedAt: string; hasCommit: boolean; isListWhole: boolean };
/** An agent of the runs on a feature branch that belong to no task, such as a reviewer's. */
export type BranchAgent = Omit<TaskAgent, "taskId"> & { featureId: string };
/** An agent that ran a task, and in how many runs; `model` is the one its host reported, and `requestedModel` the one its start asked for. */
export type TaskAgent = { taskId: string; host: string | null; role: string; model: string | null; requestedModel: string | null; runs: number };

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

  /** As issuesOfPullRequest, with the issues of the tasks the pull request is linked to one by one (pull_request_tasks). */
  issuesLinkedTo(pullRequestId: string): string[] {
    const rows = this.log.db
      .query("SELECT DISTINCT t.issue_id AS id FROM pull_request_tasks l JOIN tasks t ON t.id = l.task_id WHERE l.pull_request_id = ?")
      .all(pullRequestId) as { id: string }[];
    return [...new Set([...this.issuesOfPullRequest(pullRequestId), ...rows.map(({ id }) => id)])].sort();
  }

  /** The pull requests of the issues, each with the task that links it, by the links issuesLinkedTo follows; `taskId` is null where it closes the issue. */
  pullRequestsOfIssues(issueIds: readonly string[]): { pullRequestId: string; taskId: string | null }[] {
    return this.log.db
      .query(
        `WITH mine AS (SELECT id, feature_id, state FROM tasks WHERE issue_id IN (SELECT value FROM json_each(?1)))
         SELECT p.id AS pullRequestId, mine.id AS taskId FROM mine JOIN pull_requests p ON p.task_id = mine.id
         UNION SELECT p.id, mine.id FROM mine JOIN pull_requests p ON p.feature_id = mine.feature_id WHERE mine.state <> '${ABANDONED}'
         UNION SELECT l.pull_request_id, mine.id FROM mine JOIN pull_request_tasks l ON l.task_id = mine.id
         UNION SELECT p.id, NULL FROM issues i JOIN pull_requests p ON p.remote = i.remote JOIN json_each(p.closes) c ON i.remote_url LIKE '%/issues/' || c.value WHERE i.id IN (SELECT value FROM json_each(?1))
         ORDER BY 1, 2`,
      )
      .all(JSON.stringify(issueIds)) as { pullRequestId: string; taskId: string | null }[];
  }

  /** The merged pull requests linked to each of the tasks, once for each link: its own, its feature branch's and those it is linked to one by one. */
  mergesLinkedTo(taskIds: readonly string[]): LinkedMerge[] {
    const rows = this.log.db
      .query(
        `WITH mine AS (SELECT id, feature_id, commit_sha FROM tasks WHERE id IN (SELECT value FROM json_each(?1))),
           linked AS (
             SELECT mine.id AS taskId, p.id AS pullRequestId, p.link_source FROM mine JOIN pull_requests p ON p.task_id = mine.id
             UNION SELECT mine.id, p.id, p.link_source FROM mine JOIN pull_requests p ON p.feature_id = mine.feature_id
             UNION SELECT mine.id, l.pull_request_id, l.link_source FROM mine JOIN pull_request_tasks l ON l.task_id = mine.id)
         SELECT linked.taskId, linked.link_source, p.base_branch, f.base_branch AS feature_base, r.path AS repo, p.commits_cut IS 0 AS isListWhole,
           mine.commit_sha IS NOT NULL AND (p.head_commit IS mine.commit_sha OR EXISTS (SELECT 1 FROM pull_request_commits c WHERE c.pull_request_id = p.id AND c.commit_sha = mine.commit_sha)) AS hasCommit,
           coalesce(p.remote_merged_at, (SELECT min(at) FROM events WHERE record_id = p.id AND json_extract(data, '$.state') = '${MERGED}'), p.updated_at) AS mergedAt
         FROM linked JOIN mine ON mine.id = linked.taskId JOIN pull_requests p ON p.id = linked.pullRequestId JOIN repos r ON r.id = p.repo_id LEFT JOIN features f ON f.id = mine.feature_id
         WHERE p.state = '${MERGED}'`,
      )
      .all(JSON.stringify(taskIds)) as (Omit<LinkedMerge, "hasCommit" | "isListWhole"> & Record<"hasCommit" | "isListWhole", number>)[];
    return rows.map((row) => ({ ...row, hasCommit: row.hasCommit === 1, isListWhole: row.isListWhole === 1 }));
  }

  /** The sessions that ran each of the tasks, or wrote an event of it. */
  sessionsOfTasks(taskIds: readonly string[]): TaskSession[] {
    return this.log.db
      .query(
        `WITH worked AS (
           SELECT record_id AS taskId, actor_session AS sessionId FROM events WHERE record_id IN (SELECT value FROM json_each(?1)) AND actor_session IS NOT NULL
           UNION SELECT task_id, session_id FROM runs WHERE task_id IN (SELECT value FROM json_each(?1)) AND session_id IS NOT NULL)
         SELECT worked.taskId, sessions.id, sessions.host, sessions.role FROM worked JOIN sessions ON sessions.id = worked.sessionId ORDER BY worked.taskId, sessions.id`,
      )
      .all(JSON.stringify(taskIds)) as TaskSession[];
  }

  /** The agents that ran each of the tasks, the first to start first. */
  agentsOfTasks(taskIds: readonly string[]): TaskAgent[] {
    return this.log.db
      .query(
        `SELECT task_id AS taskId, host, role, model, requested_model AS requestedModel, count(*) AS runs FROM runs
         WHERE task_id IN (SELECT value FROM json_each(?1)) GROUP BY task_id, host, role, model, requested_model ORDER BY task_id, min(id)`,
      )
      .all(JSON.stringify(taskIds)) as TaskAgent[];
  }

  /** The agents of the runs on the feature branches that belong to no task, the first to start first. */
  agentsOfBranches(featureIds: readonly string[]): BranchAgent[] {
    return this.log.db
      .query(
        `SELECT feature_id AS featureId, host, role, model, requested_model AS requestedModel, count(*) AS runs FROM runs
         WHERE task_id IS NULL AND feature_id IN (SELECT value FROM json_each(?1)) GROUP BY feature_id, host, role, model, requested_model ORDER BY feature_id, min(id)`,
      )
      .all(JSON.stringify(featureIds)) as BranchAgent[];
  }

  /** The tasks tied to a pull request, abandoned ones included, by the links pullRequestsOfIssues follows. */
  tasksOfPullRequest(pullRequestId: string): string[] {
    const rows = this.log.db
      .query(
        `SELECT task_id AS id FROM pull_requests WHERE id = ?1 AND task_id IS NOT NULL
         UNION SELECT t.id FROM pull_requests p JOIN tasks t ON t.feature_id = p.feature_id WHERE p.id = ?1
         UNION SELECT task_id FROM pull_request_tasks WHERE pull_request_id = ?1`,
      )
      .all(pullRequestId) as { id: string }[];
    return rows.map(({ id }) => id);
  }

  /** The names of the feature branches, by id. */
  featureNames(featureIds: readonly string[]): Map<string, string> {
    const rows = this.log.db.query("SELECT id, name FROM features WHERE id IN (SELECT value FROM json_each(?1))").all(JSON.stringify(featureIds)) as { id: string; name: string }[];
    return new Map(rows.map(({ id, name }) => [id, name]));
  }

  /** Every event of these records, oldest first, as EventLog.history gives each record's. */
  eventsOf(recordIds: readonly string[]): StoredEvent[] {
    const rows = this.log.db
      .query("SELECT id FROM events WHERE type <> 'accounts_named' AND record_id IN (SELECT value FROM json_each(?1))")
      .all(JSON.stringify(recordIds)) as { id: string }[];
    return this.log.eventsById(rows.map(({ id }) => id));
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

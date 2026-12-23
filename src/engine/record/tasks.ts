// Tasks: the unit of work a worker or the planner does on its own branch.
import { type Actor, sessionOfActor } from "./actor.ts";
import { type EventLog, actorOf } from "./event-log.ts";
import { assertCurrentDoc } from "./docs.ts";
import { linkedPullRequestUrl, recordOpenedPullRequest } from "./pull-requests.ts";
import { PROJECT_FOLDER_PATH, repoIdOfName, selectWithRepoName } from "./repos.ts";
import { assertOneOf, DONE, NOTED_MOVE_CAUSES, RENAMED_STATES, TASK_MOVE_CAUSES, type TaskMoveCause, ValueError } from "./values.ts";

/** The values a task's review_mode holds: history, as a task started before every task went on a feature branch stored the unit it was reviewed in. */
export const REVIEW_MODES = ["agile", "truest"] as const;

/** The state a task is recorded in when its start names none. */
export const NEW_TASK_STATE = "pending";

export type NewTask = {
  /** An id made beforehand, when something outside the record, such as a branch, is named after the task first. */
  id?: string;
  issueId: string;
  /** Why it starts, when it is rework; a task with none is new work, started on its issue. */
  move?: TaskMove;
  title: string;
  spec?: string;
  state?: string;
  branch?: string | null;
  commitSha?: string | null;
  worktree?: string | null;
  baseCommit?: string | null;
  featureId?: string | null;
  kind?: string | null;
  /** The commit that holds the main folder as it was when the task started. */
  mainSnapshot?: string | null;
  /** The repo the task was cut in, by its name in the workspace; null for the project folder itself. */
  repo?: string | null;
  /** The abandoned task this one replaces. */
  replaces?: string | null;
  /** The current doc the task implements as its design (trustmybot/tmb#302). */
  docId?: string | null;
};
export type Task = {
  id: string;
  issueId: string;
  title: string;
  spec: string;
  state: string;
  branch: string | null;
  worktree: string | null;
  baseCommit: string | null;
  commitSha: string | null;
  featureId: string | null;
  kind: string | null;
  reviewMode: string | null;
  pushResult: string | null;
  pushDetail: string | null;
  /** An old task's own pull request, read from its linked `pull_requests` row; null until then. */
  prUrl: string | null;
  /** The commit that holds the main folder as it was when the task started; null for a task started before tasks kept one. */
  mainSnapshot: string | null;
  /** The repo the task was cut in, by its name in the workspace; null for the project folder itself. */
  repo: string | null;
  /** Why the task was abandoned; null unless it is. */
  abandonReason: string | null;
  /** The abandoned task this one replaces; null when it replaces none. */
  replaces: string | null;
  /** The doc the task implements as its design; null when it names none (trustmybot/tmb#302). */
  docId: string | null;
  createdBy: Actor;
  createdAt: string;
  updatedAt: string;
};
/**
 * Why a task moves to a new state (trustmybot/tmb#438): the cause, the id of the record it rests on
 * (null where the cause rests on none), and the note a move by hand carries.
 */
export type TaskMove = { cause: TaskMoveCause; causeRef: string | null; note?: string | null };

/** A new state comes with its move, saying why; a change that keeps the state names neither. */
export type TaskChanges = ({ state: string; move: TaskMove } | { state?: undefined; move?: undefined }) & TaskFields;

type TaskFields = {
  /** A reopen's amended spec, as task_start stores it, and the title its intent gives; the old ones stay in the task's events. */
  spec?: string;
  title?: string;
  commitSha?: string | null;
  reviewMode?: string | null;
  /** The feature branch's tip a fold was put on: kept in the event only, as `from`, to order the branch's commits. */
  foldedFrom?: string;
  pushResult?: string | null;
  pushDetail?: string | null;
  /** The address of the task's pull request: recorded as its `pull_requests` row (trustmybot/tmb#405); null records none. */
  prUrl?: string | null;
  /** The commit the pull request opened at, when known. */
  prHeadCommit?: string | null;
  /** On a fork, the repository its branch is in, origin, as host/owner/name: the pull request's head_remote. */
  prHeadRemote?: string | null;
  baseCommit?: string | null;
  /** The feature branch an old task with a branch of its own is put on at its close. */
  featureId?: string | null;
  /** The worktree a worker's host made and tmb adopted as the task's. */
  worktree?: string | null;
  /** Why the planner or the Human abandoned the task. */
  abandonReason?: string | null;
  /** The workspace repo of a task made before its project became a workspace (trustmybot/tmb#257). */
  repo?: string | null;
};

/** A done task's commit and the issue it worked on, as the code graph's symbol lookup joins them (trustmybot/tmb#470). */
export type ClosedTaskCommit = {
  taskId: string;
  commitSha: string;
  issue: { id: string; title: string; state: string };
};

type TaskRow = {
  id: string;
  issue_id: string;
  title: string;
  spec: string;
  state: string;
  branch: string | null;
  worktree: string | null;
  base_commit: string | null;
  commit_sha: string | null;
  feature_id: string | null;
  kind: string | null;
  review_mode: string | null;
  push_result: string | null;
  push_detail: string | null;
  pr_url?: string | null;
  main_snapshot?: string | null;
  repo?: string | null;
  abandon_reason?: string | null;
  replaces?: string | null;
  doc_id?: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
};

function toTask(row: TaskRow): Task {
  return {
    id: row.id,
    issueId: row.issue_id,
    title: row.title,
    spec: row.spec,
    state: row.state,
    branch: row.branch,
    worktree: row.worktree,
    baseCommit: row.base_commit,
    commitSha: row.commit_sha,
    featureId: row.feature_id,
    kind: row.kind,
    reviewMode: row.review_mode,
    pushResult: row.push_result,
    pushDetail: row.push_detail,
    prUrl: row.pr_url ?? null,
    mainSnapshot: row.main_snapshot ?? null,
    repo: row.repo ?? null,
    abandonReason: row.abandon_reason ?? null,
    replaces: row.replaces ?? null,
    docId: row.doc_id ?? null,
    createdBy: actorOf(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The event data a state change carries: its cause, the record it rests on and its note; refuses a move that names none. */
function moveData(changes: TaskChanges): Record<string, unknown> {
  const { state, move } = changes;
  if (state === undefined) {
    if (move !== undefined) throw new ValueError("a task move's cause goes with the new state it moves to");
    return {};
  }
  if (move === undefined) throw new ValueError(`a task's move to ${state} must name its cause, one of ${TASK_MOVE_CAUSES.join(", ")}`);
  assertOneOf("a task move's cause", TASK_MOVE_CAUSES, move.cause);
  if (move.causeRef !== null && (typeof move.causeRef !== "string" || move.causeRef.trim() === "")) {
    throw new ValueError(`a task move's cause_ref must be the id of the record it rests on, or null, got ${JSON.stringify(move.causeRef)}`);
  }
  const note = move.note?.trim() ?? "";
  if (NOTED_MOVE_CAUSES.includes(move.cause) && note === "") throw new ValueError(`a task move with cause ${move.cause} must carry a note saying why`);
  return { cause: move.cause, cause_ref: move.causeRef, ...(note === "" ? {} : { note }) };
}

/** A task state's name today and the old names an event before schema version 31 wrote for it. */
function namesOf(state: string): string[] {
  return [state, ...Object.entries(RENAMED_STATES.task).filter(([, now]) => now === state).map(([old]) => old)];
}

const TASK_SELECT = selectWithRepoName("tasks", `${linkedPullRequestUrl("tasks")} AS pr_url`);

export class TaskRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Makes a task; it names the session its maker acted in, when there is one (trustmybot/tmb#63), and
   * the doc it implements, when given, which must be a current doc (trustmybot/tmb#302).
   */
  appendTask(actor: Actor, task: NewTask): string {
    const session = sessionOfActor(actor);
    const docId = task.docId ?? null;
    return this.log.transaction(() => {
      if (docId !== null) assertCurrentDoc(this.log, docId);
      const repoId = repoIdOfName(this.log, actor, task.repo ?? null);
      // The first task on an issue that names no repo gives it the task's (trustmybot/tmb#466).
      const issue = this.log.db.query("SELECT repo_id FROM issues WHERE id = ?").get(task.issueId) as { repo_id: string | null } | null;
      if (issue !== null && issue.repo_id === null) this.log.update(actor, "issue", task.issueId, { repo_id: repoId });
      return this.log.create(actor, "task", {
        ...(session === null ? {} : { session_id: session }),
        ...(docId === null ? {} : { doc_id: docId }),
        issue_id: task.issueId,
        title: task.title,
        spec: task.spec ?? "",
        state: task.state ?? NEW_TASK_STATE,
        // A task that is no rework starts on its issue (trustmybot/tmb#438).
        ...moveData({ state: task.state ?? NEW_TASK_STATE, move: task.move ?? { cause: "started", causeRef: task.issueId } }),
        branch: task.branch ?? null,
        commit_sha: task.commitSha ?? null,
        worktree: task.worktree ?? null,
        base_commit: task.baseCommit ?? null,
        feature_id: task.featureId ?? null,
        kind: task.kind ?? null,
        main_snapshot: task.mainSnapshot ?? null,
        repo_id: repoId,
        replaces: task.replaces ?? null,
      }, task.id);
    });
  }

  /**
   * Changes a task; a change of state is refused unless its move names a cause on the list (trustmybot/tmb#438).
   * A pull request it records is written first, so a move that names no record rests on that pull request.
   */
  updateTask(actor: Actor, id: string, changes: TaskChanges): void {
    const move = moveData(changes);
    this.log.transaction(() => {
      const prUrl = changes.prUrl ?? null;
      if (prUrl !== null) {
        const row = this.log.db.query("SELECT repo_id FROM tasks WHERE id = ?").get(id) as { repo_id: string | null } | null;
        if (row === null) throw new Error(`no task ${id}`);
        const repoId = row.repo_id ?? repoIdOfName(this.log, actor, null);
        const pullRequestId = recordOpenedPullRequest(this.log, actor, { taskId: id, repoId }, prUrl, changes.prHeadCommit ?? null, changes.prHeadRemote ?? null);
        if (move.cause_ref === null) move.cause_ref = pullRequestId;
      }
      const columns = {
        ...move,
        from: changes.foldedFrom,
        state: changes.state,
        title: changes.title,
        spec: changes.spec,
        commit_sha: changes.commitSha,
        review_mode: changes.reviewMode,
        push_result: changes.pushResult,
        push_detail: changes.pushDetail,
        base_commit: changes.baseCommit,
        feature_id: changes.featureId,
        worktree: changes.worktree,
        abandon_reason: changes.abandonReason,
        repo_id: changes.repo === undefined ? undefined : repoIdOfName(this.log, actor, changes.repo),
      };
      if (prUrl === null || Object.values(columns).some((value) => value !== undefined)) this.log.update(actor, "task", id, columns);
    });
  }

  /** The moves of tasks made for this cause, oldest first: each task with the id of the record its move rests on. */
  movesFor(cause: TaskMoveCause): { taskId: string; causeRef: string }[] {
    return this.log.db
      .query(
        `SELECT record_id AS taskId, json_extract(data, '$.cause_ref') AS causeRef FROM events
         WHERE record_kind = 'task' AND json_extract(data, '$.cause') = ? AND json_extract(data, '$.cause_ref') IS NOT NULL ORDER BY id`,
      )
      .all(cause) as { taskId: string; causeRef: string }[];
  }

  getTask(id: string): Task | null {
    const row = this.log.db.query(`${TASK_SELECT} WHERE tasks.id = ?`).get(id) as TaskRow | null;
    return row ? toTask(row) : null;
  }

  /** Tasks in one state, or in any state when none is given, oldest first. */
  listTasks(state?: string): Task[] {
    const rows = (
      state === undefined
        ? this.log.db.query(`${TASK_SELECT} ORDER BY tasks.id`).all()
        : this.log.db.query(`${TASK_SELECT} WHERE tasks.state = ? ORDER BY tasks.id`).all(state)
    ) as TaskRow[];
    return rows.map(toTask);
  }

  /**
   * The newest done tasks of one repo that name a commit, newest done first, at most `limit`.
   * A task's done time is its newest event that set it done, by today's name or the one an event
   * before schema version 31 used; `repo` null is the project folder.
   */
  listClosedTaskCommits(repo: string | null, limit: number): ClosedTaskCommit[] {
    const rows = this.log.db
      .query(
        `SELECT t.id, t.commit_sha, i.id AS issue_id, i.title AS issue_title, i.state AS issue_state,
                (SELECT max(e.id) FROM events e
                  WHERE e.record_kind = 'task' AND e.record_id = t.id AND json_extract(e.data, '$.state') IN (SELECT value FROM json_each(?))) AS closed_by
           FROM tasks t
           JOIN issues i ON i.id = t.issue_id
           LEFT JOIN repos r ON r.id = t.repo_id
          WHERE t.state = ? AND t.commit_sha IS NOT NULL AND nullif(r.path, ?) IS ?
          ORDER BY closed_by DESC, t.id DESC
          LIMIT ?`,
      )
      .all(JSON.stringify(namesOf(DONE)), DONE, PROJECT_FOLDER_PATH, repo, limit) as { id: string; commit_sha: string; issue_id: string; issue_title: string; issue_state: string }[];
    return rows.map((row) => ({ taskId: row.id, commitSha: row.commit_sha, issue: { id: row.issue_id, title: row.issue_title, state: row.issue_state } }));
  }

  /** A feature branch's tasks, oldest first. */
  listFeatureTasks(featureId: string): Task[] {
    const rows = this.log.db.query(`${TASK_SELECT} WHERE tasks.feature_id = ? ORDER BY tasks.id`).all(featureId) as TaskRow[];
    return rows.map(toTask);
  }
}

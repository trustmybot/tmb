// The Overview's and the Live page's reads: what needs the user's attention, what runs now, and the summary's counts.
import {
  type ActivitySource,
  type Connections,
  runLastEventAt,
  runSigns,
  sessionLiveness,
  type ExceptionCause,
  memoisedTipOf,
  pendingExceptions,
  PLANNER_ROLE,
  ABANDONED,
  IN_PROGRESS,
  IN_REVIEW,
} from "../../engine/index.ts";
import type { ActivityRun, AttentionEntry, AttentionWork, AttentionWorkKind, LiveConversation, LiveRun, LiveSession, LiveTask, LiveWork, Row, Summary } from "../answers/index.ts";
import type { NamedSessions } from "./named-sessions.ts";
import { ranOn, type RanOnRow, runRanOn } from "./ran-on.ts";
import { deliveryOf } from "./deliveries.ts";
import { CHOSEN_REPO, FEATURE_IN_REPO, ISSUE_IN_REPO, PROJECT_FOLDER, type RecordReader, TASK_IN_REPO } from "./record-reader.ts";
import { plannerSessionOfRun, RUN_FROM, RUN_IN_REPO, RUN_ISSUE_COLUMNS, RUN_SQL, runRow, withPullRequests, type WorkReader } from "./work-reader.ts";

const RECENT_RUNS = 10;
/** The most runs the Overview's Live activity card lists: the running ones first, then the newest ended. */
export const LIVE_ACTIVITY_ROWS = 8;

/** A run's host: its own, else its session's, else that of the agent that recorded it. */
const RUN_HOST = "COALESCE(r.host, (SELECT s.host FROM sessions s WHERE s.id = r.session_id), json_extract(r.created_by, '$.host'))";
const LIVE_RUN_SQL = `
SELECT r.id, r.session_id, f.id AS feature_id, r.role, ${RUN_HOST} AS host, r.model, r.requested_model, r.billing, r.provider, r.effort, r.task_id, t.title AS task_title,
  ${RUN_ISSUE_COLUMNS}, r.started_at,
  ${runLastEventAt("r")} AS last_event_at${RUN_FROM}`;
const LIVE_TASK_SQL = `
SELECT t.id, t.title, t.state, t.issue_id, i.title AS issue_title, t.feature_id, t.commit_sha, nullif(p.path, '.') AS repo,
  r.id AS run_id, r.role AS run_role, ${RUN_HOST} AS run_host, r.session_id AS run_session_id, r.model, r.requested_model, r.billing, r.provider, r.outcome AS run_outcome, r.ended_at AS run_ended_at
FROM tasks t JOIN issues i ON i.id = t.issue_id LEFT JOIN repos p ON p.id = t.repo_id
LEFT JOIN runs r ON r.id = (SELECT id FROM runs WHERE task_id = t.id ORDER BY started_at DESC, id DESC LIMIT 1)`;
/** Every session of a conversation that has one open or in ?1, the current one of each first, and the sessions of no conversation that are open or in ?1. */
const LIVE_SESSION_SQL = `
WITH shown AS (SELECT id, conversation_id FROM sessions WHERE ended_at IS NULL OR id IN (SELECT value FROM json_each(?1)))
SELECT id, conversation_id, host, role, launch_folder, started_at, ended_at FROM sessions
WHERE id IN (SELECT id FROM shown) OR conversation_id IN (SELECT conversation_id FROM shown)
ORDER BY ended_at IS NULL DESC, started_at DESC, id DESC`;
/** Each repo a session worked in, by the tasks it made and the work of the runs it started. */
const SESSION_REPOS_SQL = `
SELECT w.session_id, p.path FROM (
  SELECT session_id, repo_id FROM tasks WHERE session_id IS NOT NULL
  UNION SELECT r.session_id, COALESCE(t.repo_id, vt.repo_id, f.repo_id)${RUN_FROM} WHERE r.session_id IS NOT NULL
) w JOIN repos p ON p.id = w.repo_id WHERE w.session_id IN (SELECT value FROM json_each(?)) ORDER BY p.path`;

/** The label of an issue where the planner decided on the user's behalf and the user has not reviewed it; an integration test holds it to the engine's default label list. */
export const NEEDS_HUMAN_LABEL = "decision/needs-human";

/** Why an open issue with NEEDS_HUMAN_LABEL is in Needs attention; no exception of the engine's. */
export const DECISION_WAITS = "decision_waits";

const WORK_TABLES: Record<AttentionWorkKind, string> = { task: "tasks", feature: "features", issue: "issues" };

/** The work each cause is on, as the engine derives it: a failed task, a feature branch's review, an open issue. */
const WORK_OF_CAUSE: Record<ExceptionCause, AttentionWorkKind> = { task_failed: "task", review_failed: "feature", review_stale: "feature", outcomes_unmet: "issue", outcomes_missing: "issue", close_missed: "issue", text_edited: "issue", ticks_unconfirmed: "issue" };

/** Whether a piece of work, by its id, is in the chosen repo. */
const WORK_IN_REPO: Record<AttentionWorkKind, string> = {
  task: `${CHOSEN_REPO}SELECT 1 FROM tasks t WHERE t.id = ? AND ${TASK_IN_REPO}`,
  feature: `${CHOSEN_REPO}SELECT 1 FROM features f WHERE f.id = ? AND ${FEATURE_IN_REPO}`,
  issue: `${CHOSEN_REPO}SELECT 1 FROM issues i WHERE i.id = ? AND ${ISSUE_IN_REPO}`,
};

/** What needs attention and what is at work now. */
export class AttentionQueries {
  constructor(
    private readonly reader: RecordReader,
    private readonly work: WorkReader,
  ) {}

  /** How many tasks the Tasks list keeps under the delivery `none`, in a fixed number of reads. */
  private tasksInNoPullRequest(repo?: string): number {
    const tasks = this.reader.allIn(repo, "SELECT t.id, t.feature_id, t.commit_sha, t.state FROM tasks t", TASK_IN_REPO, [], "");
    const boundTo = this.work.bindings(tasks, this.work.closings(repo));
    return tasks.filter((task) => deliveryOf(String(task.state), boundTo.get(String(task.id)) ?? null) === "none").length;
  }

  /** The Overview's Needs attention: the engine's exceptions, then the open issues whose decision waits for the user. */
  needsAttention(projectDir: string, repo?: string): AttentionEntry[] {
    return [...this.pendingExceptions(projectDir, repo), ...this.waitingDecisions(repo)];
  }

  /** The open issues labelled NEEDS_HUMAN_LABEL, newest first, whichever account is selected. */
  private waitingDecisions(repo?: string): AttentionEntry[] {
    const labelled = "i.state = 'open' AND EXISTS (SELECT 1 FROM json_each(i.labels) l WHERE l.value = ?)";
    const rows = this.reader.allIn(
      repo,
      "SELECT i.id, i.title, i.updated_at FROM issues i",
      ISSUE_IN_REPO,
      [labelled],
      "ORDER BY COALESCE(i.remote_created_at, i.created_at) DESC, i.id DESC",
      NEEDS_HUMAN_LABEL,
    );
    return rows.map((issue) => ({
      work_id: String(issue.id),
      work_name: String(issue.title),
      work_kind: "issue",
      delivery: null,
      cause: DECISION_WAITS,
      revision: NEEDS_HUMAN_LABEL,
      resolved_by: "the user's decision",
      at: (issue.updated_at as string | null) ?? null,
    }));
  }

  /**
   * The exceptions the planner must see, exactly as the engine's needs-attention derivation returns
   * them, in its order; each feature branch's tip read from git in the project at `projectDir`.
   * Narrowed to a repo, those whose work is in it.
   */
  private pendingExceptions(projectDir: string, repo?: string): AttentionEntry[] {
    const tips = memoisedTipOf(this.reader.store, this.reader.cachedTipOf(projectDir));
    const inRepo = (kind: AttentionWorkKind, id: string) => repo === undefined || this.reader.db.query(WORK_IN_REPO[kind]).get(repo, id) !== null;
    const entries = pendingExceptions(this.reader.store, tips).filter((entry) => inRepo(WORK_OF_CAUSE[entry.cause], entry.workId));
    const onBranch = entries.filter((entry) => WORK_OF_CAUSE[entry.cause] === "feature");
    const deliveries = this.work.deliveriesOf(onBranch.map(({ workId }) => ({ id: workId, feature: workId, covers: (task) => task.state !== ABANDONED })));
    return entries.map((entry) => {
      const work_kind = WORK_OF_CAUSE[entry.cause];
      return {
        work_id: entry.workId,
        work_name: entry.workName,
        ...({ work_kind, delivery: deliveries.get(entry.workId) ?? null } as AttentionWork),
        cause: entry.cause,
        revision: entry.revision,
        resolved_by: entry.resolvedBy,
        at: this.eventTime(entry.revision) ?? this.updatedAt(work_kind, entry.workId),
      } satisfies AttentionEntry;
    });
  }

  private eventTime(id: string): string | null {
    return (this.reader.db.query("SELECT at FROM events WHERE id = ?").get(id) as { at: string } | null)?.at ?? null;
  }

  private updatedAt(kind: AttentionWorkKind, id: string): string | null {
    return (this.reader.db.query(`SELECT updated_at FROM ${WORK_TABLES[kind]} WHERE id = ?`).get(id) as { updated_at: string | null } | null)?.updated_at ?? null;
  }

  /**
   * The Overview's Live activity: every run still running (no end in the record), newest start first,
   * then the runs that ended most recently, `limit` rows in all; each marked `running`.
   */
  liveActivity(repo?: string, limit: number = LIVE_ACTIVITY_ROWS): ActivityRun[] {
    const running = this.reader.allIn(repo, RUN_SQL, RUN_IN_REPO, ["r.ended_at IS NULL"], "ORDER BY r.started_at DESC, r.id DESC LIMIT ?", limit);
    const ended = running.length < limit ? this.reader.allIn(repo, RUN_SQL, RUN_IN_REPO, ["r.ended_at IS NOT NULL"], "ORDER BY r.ended_at DESC, r.id DESC LIMIT ?", limit - running.length) : [];
    const shaped = runRow(this.reader.namedSessions());
    return this.work.withDeliveries(this.work.withAmounts([...running.map((r) => ({ ...shaped(r), running: true })), ...ended.map((r) => ({ ...shaped(r), running: false }))]));
  }

  /**
   * The Live page: every conversation with an open session, and every open session of no conversation, each judged live or without
   * a recent event, every run with no end judged by the engine's stale rule, and the tasks in progress or in review. Narrowed to a
   * repo, a conversation or a session is kept for the work it did there.
   */
  liveWork(project: string, repo?: string, source?: ActivitySource, connections?: Connections | null): LiveWork {
    const now = new Date(this.reader.now());
    const signsOf = runSigns(this.reader.store, now, source);
    const names = this.reader.namedSessions({ activity: source, connections: () => connections ?? null });
    const runs = this.work.withDeliveries(this.reader.allIn(repo, LIVE_RUN_SQL, RUN_IN_REPO, ["r.ended_at IS NULL"], "ORDER BY r.started_at DESC, r.id DESC")).map(
      ({ feature_id, billing, provider, ...r }) => ({ ...r, ...runRanOn({ ...r, billing, provider } as RanOnRow), author_session: plannerSessionOfRun(names, r.role, r.session_id), ...signsOf(String(r.id), String(r.last_event_at)) }) as LiveRun,
    );
    const freeze = this.reader.store.activeFreeze();
    return {
      project,
      frozen: freeze && { reason: freeze.reason, at: freeze.createdAt },
      tasks_in_no_pull_request: this.tasksInNoPullRequest(repo),
      ...this.liveSessions(new Set(runs.flatMap((run) => run.session_id ?? [])), sessionLiveness(this.reader.store, runs, now, source, connections), names, repo),
      runs,
      tasks: this.liveTasks(names, repo),
      last_run_at: (this.reader.allIn(repo, `SELECT max(COALESCE(r.ended_at, r.started_at)) AS at${RUN_FROM}`, RUN_IN_REPO, [], "")[0]?.at ?? null) as string | null,
    };
  }

  /** The tasks in progress or in review, last changed first. */
  private liveTasks(names: NamedSessions, repo?: string): LiveTask[] {
    const open = this.reader.allIn(repo, LIVE_TASK_SQL, TASK_IN_REPO, [`t.state IN ('${IN_PROGRESS}', '${IN_REVIEW}')`], "ORDER BY t.updated_at DESC, t.id DESC");
    return withPullRequests(open, this.work.bindings(open, [])).map(({ feature_id, commit_sha, run_session_id, model, requested_model, billing, provider, ...task }) => ({ ...task, run_session: plannerSessionOfRun(names, task.run_role, run_session_id), run_ran_on: task.run_id === null ? null : ranOn({ model, requested_model, billing, provider } as RanOnRow) }) as LiveTask);
  }

  /**
   * The conversations with an open session or one `named` by a run without an end, each once with what all its sessions did, and the
   * sessions of no conversation that are open or named, both newest activity first.
   */
  private liveSessions(named: ReadonlySet<string>, liveBy: ReturnType<typeof sessionLiveness>, names: NamedSessions, repo?: string): Pick<LiveWork, "conversations" | "sessions"> {
    const rows = this.reader.all(LIVE_SESSION_SQL, JSON.stringify([...named]));
    const ids = rows.map((s) => String(s.id));
    const lastEvents = this.reader.store.sessions.lastEventsAt(ids);
    const repos = Map.groupBy(this.reader.all(SESSION_REPOS_SQL, JSON.stringify(ids)), (r) => r.session_id);
    const lastEventOf = (s: Row) => lastEvents.get(String(s.id)) ?? String(s.started_at);
    /** What the sessions of one card say together, the current one first: the first of them with a sign of life gives the card's. */
    const signsOf = (sessions: readonly Row[]) => {
      let live_by: LiveSession["live_by"] = null;
      for (const s of sessions) live_by ??= liveBy({ id: String(s.id), host: String(s.host), last_event_at: lastEventOf(s) });
      return {
        repos: [...new Set(sessions.flatMap((s) => (repos.get(s.id) ?? []).map((r) => String(r.path))))].filter((path) => path !== PROJECT_FOLDER).sort(),
        launch_folder: sessions[0]!.launch_folder as string | null,
        ended_at: sessions[0]!.ended_at as string | null,
        last_event_at: sessions.map(lastEventOf).reduce((a, b) => (a > b ? a : b)),
        live: live_by !== null,
        live_by,
      };
    };
    const isKept = (sessions: readonly Row[], worked: readonly string[]) => repo === undefined || worked.includes(repo) || sessions.some((s) => named.has(String(s.id)));
    const cardsOf = <T extends LiveConversation | LiveSession>(groups: Iterable<Row[]>, cardOf: (sessions: Row[]) => T): T[] =>
      [...groups]
        .map((sessions) => ({ sessions, card: cardOf(sessions) }))
        .filter(({ sessions, card }) => isKept(sessions, card.repos))
        .map(({ card }) => card)
        .sort((a, b) => b.last_event_at.localeCompare(a.last_event_at));
    const { conversation = [], own = [] } = Object.groupBy(rows, (s) => (s.conversation_id === null ? "own" : "conversation"));
    return {
      conversations: cardsOf(Map.groupBy(conversation, (s) => s.conversation_id).values(), (sessions) => {
        const id = String(sessions[0]!.conversation_id);
        return { ...names.ofConversation(id)!, ...signsOf(sessions), id, session_ids: sessions.map((s) => String(s.id)) };
      }),
      sessions: cardsOf(own.map((s) => [s]), ([s]): LiveSession => {
        const [id, role] = [String(s!.id), String(s!.role)];
        return { ...names.now(id), ...signsOf([s!]), id, role, ran_on: role === PLANNER_ROLE ? null : names.ranOnOfClaimed(id) };
      }),
    };
  }

  summary(repo?: string): Summary {
    return {
      issues: {
        open: this.reader.countIn(repo, "FROM issues i", ISSUE_IN_REPO, ["i.state = 'open'"]),
        closed: this.reader.countIn(repo, "FROM issues i", ISSUE_IN_REPO, ["i.state = 'closed'"]),
      },
      tasks_by_state: this.reader.allIn(repo, "SELECT t.state, count(*) AS count FROM tasks t", TASK_IN_REPO, [], "GROUP BY t.state ORDER BY t.state") as Summary["tasks_by_state"],
      tasks_in_no_pull_request: this.tasksInNoPullRequest(repo),
      open_runs: this.reader.countIn(repo, RUN_FROM, RUN_IN_REPO, ["r.ended_at IS NULL"]),
      recent_runs: this.work.withDeliveries(this.work.newestRuns(RECENT_RUNS, repo)),
    };
  }
}

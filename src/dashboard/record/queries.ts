// The dashboard's reads: plain SELECTs over the record's projections, on a read-only
// connection. Each returns rows in the shape the web pages show, snake_case as stored, with
// `created_by` parsed back into its actor and an `author` name for display.
import {
  type Actor,
  type SessionSigns,
  PANEL_REPORT,
  PIN_LISTS,
  type PinKind,
  pinsByRepo,
  pinsIn,
  PINS_PER_LIST,
  type ModelUsage,
  Store,
  ABANDONED,
  decisionStatusOf,
  OPEN,
  statusLinks,
  WORKER,
  listRemoteEdits,
  remoteEditsOfIssue,
  shownPending,
  ticksToConfirm,
} from "../../engine/index.ts";
import type { BoundPullRequest, CheckRun, ConversationMeasures, EditedTitle, FailedRemoteCheck, GateDecisionPage, Intent, IssueCount, IssueDetail, IssueOfPullRequest, IssueOptions, IssuePullRequest, LinkedIssue, ListPins, Milestone, MilestoneDetail, PendingChange, PinList, PinnedRow, PullRequestDetail, PullRequestIssue, PullRequestRow, PullRequestTask, ReviewFinding, Row, RunListPage, RunTotals, SummedRuns, TaskAmountTotal, TaskDetail, TaskGroup, TasksUsage, TaskTokenTotal, TraceDetail, WorkPlanner } from "../answers/index.ts";
import { type WorkIntents, workIntents } from "./intents.ts";
import { failedRemoteCheckCount, failedRemoteChecks, failedRemoteChecksOfTask, shownEnding } from "./failed-checks.ts";
import { type AmountUse, type DimensionValues, NO_MODEL_LEVELS, usageAmountOf, useOfRun } from "./insights.ts";
import type { NamedSessions } from "./named-sessions.ts";
import { NOT_RECORDED, type RanOnRow, runRanOn } from "./ran-on.ts";
import { workBillings } from "./work-billings.ts";
import { closedIssuesByPullRequest, closingPullRequests, type OpenerReader, PULL_REQUEST_ISSUE_COLUMNS, PULL_REQUEST_STATE_SQL, pullRequestDetail, pullRequestRows } from "./pull-request-reads.ts";
import { type Delivery, deliveryOf } from "./deliveries.ts";
import { hasRunFilters, type ListedRun, NO_RUN_FILTERS, pageOfRuns, passesRunFilters, type RunFilters, type RunSort } from "./run-filters.ts";
import { CHOSEN_ID, dayAt, dimensionColumns, durationMs, ISSUE_IN_REPO, LISTED, parseJson, PROJECT_FOLDER, RecordReader, TASK_IN_REPO } from "./record-reader.ts";
import {
  byOpening,
  GATE_ACTOR_RUN,
  INTENT_ISSUE,
  makerOf,
  plannerSessionOf,
  plannersOfRun,
  plannersThatMade,
  RUN_CONVERSATION_SESSION,
  RUN_FROM,
  RUN_IN_REPO,
  RUN_SQL,
  RUN_TASK_MAKER,
  runAmount,
  RUNS_IN_REPO,
  shape,
  TokensPerModel,
  usageOf,
  usageOfRuns,
  withPullRequests,
  WorkReader,
} from "./work-reader.ts";
import { listedMilestones, MILESTONE_PRESENT, MILESTONE_SQL, milestoneRow } from "./milestones.ts";
import { traceDetail } from "./trace.ts";
import { AttentionQueries } from "./attention-queries.ts";
import { LiveProjectQueries } from "./live-projects.ts";
import { InsightQueries } from "./insight-queries.ts";
import { typeSpelling } from "./issue-types.ts";

export const LIST_LIMIT_MAX = 1000;
const LIST_LIMIT_DEFAULT = 300;

/**
 * A task's spec as the pages show it: the record stores it as text, which holds a JSON object for
 * a spec written as fields and plain Markdown for an older one. Anything but an object stays text.
 */
function specOf(text: unknown): unknown {
  const parsed = parseJson(text, null);
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : text;
}

/** The session a check ran in, as whoever recorded it names it. */
function sessionOfCheck(check: Row): string | undefined {
  const actor = makerOf(check);
  return actor?.kind === "agent" ? actor.session : undefined;
}

/** The planners' sessions that made a pull request's tasks; with none of those, the one that made its feature branch. */
function plannersOfPullRequest(names: NamedSessions, tasks: readonly Row[], feature: Row | null): WorkPlanner[] {
  const ofTasks = plannersThatMade(names, tasks);
  return ofTasks.length > 0 || feature === null ? ofTasks : plannersThatMade(names, [feature]);
}

/** What a list of runs sorts its planners by; null for none. */
const plannerNameIn = ([planner]: readonly WorkPlanner[]): string | null => (planner === undefined ? null : (planner.name ?? planner.address?.replaceAll("-", " ") ?? planner.host));

export function clampLimit(raw: string | null): number {
  const n = Number(raw ?? LIST_LIMIT_DEFAULT);
  return Number.isInteger(n) ? Math.min(Math.max(n, 1), LIST_LIMIT_MAX) : LIST_LIMIT_DEFAULT;
}

/** The Issues list's rows: each issue with its repo's name, null for the project folder, its tasks, and its sub-issues from the live parent links that name it, in one grouped read. */
const ISSUE_LIST_SQL = `
SELECT i.id, i.title, i.state, i.status, i.status_category, m.title AS milestone, i.type, i.priority, i.labels, i.assignees, i.decided_by, i.created_by, i.created_at, i.updated_at, r.url AS remote, i.remote_url, i.remote_created_at, nullif(p.path, '${PROJECT_FOLDER}') AS repo,
  COALESCE(i.remote_created_at, i.created_at) AS opened_at,
  (SELECT count(*) FROM tasks t WHERE t.issue_id = i.id) AS task_count,
  (SELECT count(*) FROM tasks t WHERE t.issue_id = i.id AND t.state = 'done') AS tasks_done,
  (SELECT count(*) FROM comments d WHERE d.issue_id = i.id) AS comment_count,
  COALESCE(s.total, 0) AS sub_issue_count, COALESCE(s.closed, 0) AS sub_issues_closed
FROM issues i LEFT JOIN remotes r ON r.id = i.remote LEFT JOIN milestones m ON m.id = i.milestone_id LEFT JOIN repos p ON p.id = i.repo_id
LEFT JOIN (SELECT l.target_id, count(*) AS total, count(*) FILTER (WHERE c.state = 'closed') AS closed
  FROM issue_links l JOIN issues c ON c.id = l.issue_id
  WHERE l.kind = 'parent' AND l.removed_at IS NULL GROUP BY l.target_id) s ON s.target_id = i.id`;

// A mirrored row's `remote` holds its remotes id (trustmybot/tmb#467); readers show the remote's
// host/owner/name instead. The joined `remote` comes after `*`, so it replaces the stored id.
const ISSUE_SQL = "SELECT i.*, r.url AS remote, m.title AS milestone FROM issues i LEFT JOIN remotes r ON r.id = i.remote LEFT JOIN milestones m ON m.id = i.milestone_id";
const COMMENT_SQL = "SELECT d.*, r.url AS remote FROM comments d LEFT JOIN remotes r ON r.id = d.remote";

/**
 * The pull requests of an issue: those of its tasks and their feature branches, and those that close
 * it by its number on the same remote.
 */
const ISSUE_PULL_REQUEST_SQL = `
SELECT p.id, p.url, p.title, p.draft, p.checks,
  ${PULL_REQUEST_STATE_SQL} AS state
FROM pull_requests p
JOIN issues i ON i.id = ?
LEFT JOIN features f ON f.id = p.feature_id
WHERE p.task_id IN (SELECT t.id FROM tasks t WHERE t.issue_id = i.id)
  OR p.feature_id IN (SELECT t.feature_id FROM tasks t WHERE t.issue_id = i.id)
  OR (p.remote = i.remote AND EXISTS (SELECT 1 FROM json_each(p.closes) c WHERE i.remote_url LIKE '%/issues/' || c.value))
ORDER BY p.id`;

/** What every read of a task holds: what a row of a list, its filters, its sorts and its search use, and what its pull request is found by. */
const TASK_COLUMNS = `
SELECT t.id, t.issue_id, i.title AS issue_title, t.title, t.state, t.kind, t.branch, t.commit_sha, t.feature_id,
  t.created_by, t.created_at, t.updated_at,
  (SELECT c.result FROM check_runs c WHERE c.task_id = t.id ORDER BY c.id DESC LIMIT 1) AS last_check`;
const TASK_FROM = `
FROM tasks t
JOIN issues i ON i.id = t.issue_id
LEFT JOIN features f ON f.id = t.feature_id`;
/** A task's own page: the spec and where its work went besides, which a list of every task would hold for nothing. */
const TASK_SQL = `${TASK_COLUMNS}, t.spec, t.worktree, t.base_commit, f.name AS feature_name, f.state AS feature_state,
  (SELECT p.url FROM pull_requests p WHERE p.feature_id = f.id AND p.link_source = 'tmb' ORDER BY p.id DESC LIMIT 1) AS feature_pr_url,
  t.review_mode, t.push_result, t.push_detail${TASK_FROM}`;
/** Tasks with their number of agent runs, every role counted, from one grouped read. */
const taskListSql = (columns: string) => `${columns}, COALESCE(n.agent_runs, 0) AS agent_runs${TASK_FROM}
LEFT JOIN (SELECT task_id, count(*) AS agent_runs FROM runs WHERE task_id IS NOT NULL GROUP BY task_id) n ON n.task_id = t.id`;
/** The Tasks list's rows. */
const TASK_LIST_SQL = taskListSql(TASK_COLUMNS);
/** The rows of the few tasks behind one pull request or issue, whose page shows each spec's intent. */
const TASK_LIST_WITH_SPEC_SQL = taskListSql(`${TASK_COLUMNS}, t.spec`);

const GATE_IN_REPO = `g.run_id IN ${RUNS_IN_REPO}`;
/** Who asked for gate decision `g`, as authorOf names them. */
const GATE_AUTHOR = "CASE json_extract(g.created_by, '$.kind') WHEN 'agent' THEN json_extract(g.created_by, '$.role') WHEN 'tmb' THEN COALESCE(json_extract(g.created_by, '$.remote'), 'tmb') ELSE json_extract(g.created_by, '$.kind') END";
/** The type of gate decision `g`'s event, or the event's own text when it names none. */
const GATE_EVENT_TYPE = "COALESCE(CASE WHEN json_valid(g.event) THEN json_extract(g.event, '$.type') END, g.event)";
/** Each column the gate decisions sort by, under its key in the page's table. */
const GATE_SORTS = { created_at: "g.created_at", author: GATE_AUTHOR, event: GATE_EVENT_TYPE, decision: "g.decision", reason: "g.reason" };
/** What a search of the gate decisions looks in: every column, the event's type in the words the page shows too. */
const GATE_SEARCHED = [...Object.values(GATE_SORTS), "g.event", `replace(${GATE_EVENT_TYPE}, '-', ' ')`].map((column) => `COALESCE(${column}, '')`).join(" || char(10) || ");
/** How many gate decisions one read answers. */
const GATE_PAGE_SIZE = 100;
/** `sort` is a column's key; newest first for one the table does not have. */
type GateDecisionsAsk = { search: string; sort: string; desc: boolean; offset: number };

/** The runs of one role on the tasks given, oldest first. */
const WORKER_RUNS_SQL = `
SELECT r.task_id, r.model, r.requested_model, r.billing, r.provider, r.started_at, r.ended_at FROM runs r
WHERE r.role = ?1 AND r.task_id IN (SELECT value FROM json_each(?2)) ORDER BY r.started_at, r.id`;

/** The run that made check run `c`: the one of its maker's role on its task that was open when it started. */
const CHECK_MAKER_RUN = "(SELECT own.id FROM runs own WHERE own.task_id = c.task_id AND own.role = json_extract(c.created_by, '$.role') AND own.started_at <= c.started_at AND (own.ended_at IS NULL OR own.ended_at >= c.started_at) ORDER BY own.id DESC LIMIT 1)";
// A check run's row names no feature branch, so it is its task's.
const CHECK_RUN_SQL = `
SELECT c.id, ${CHECK_MAKER_RUN} AS own_run_id, c.task_id, t.title AS task_title, t.feature_id, f.name AS feature_name, c.commit_sha, c.started_at, c.ended_at, c.result, c.commands, c.created_by, c.created_at, t.created_by AS task_created_by
FROM check_runs c JOIN tasks t ON t.id = c.task_id LEFT JOIN features f ON f.id = t.feature_id`;

/** The reviews of a task, the branch reviews of ?2, the ids of those that covered it, and every panel report of its feature branch, each report with how many tasks the branch has. */
const TASK_REVIEW_SQL = `
SELECT v.*, CASE WHEN v.verdict = '${PANEL_REPORT}' THEN (SELECT nullif(count(*), 0) FROM tasks n WHERE n.feature_id = v.feature_id) END AS shared_with FROM reviews v
WHERE v.task_id = ?1 OR v.id IN (SELECT value FROM json_each(?2))
  OR (v.verdict = '${PANEL_REPORT}' AND v.feature_id = (SELECT feature_id FROM tasks WHERE id = ?1))
ORDER BY v.id`;

const checkRow = (names: NamedSessions) => ({ task_created_by, ...r }: Row): CheckRun =>
  ({ ...(shape(names, r, { commands: [] }) as CheckRun), planners: plannersOfRun(names, sessionOfCheck(r), task_created_by) });
const issueRow = (names: NamedSessions) => (r: Row) => shape(names, r, { labels: [], assignees: [] });

/** A task as every read answers it: its spec, where the read holds it, through `specOf`. */
const taskRow = (names: NamedSessions) => (r: Row): Row => {
  const out = shape(names, r);
  out.planners = plannersThatMade(names, [r]);
  if ("spec" in out) out.spec = specOf(out.spec);
  return out;
};

/** Whether nothing narrows the runs, so that a session's own cost, which is no run's, counts too. */
const isEveryRun = (repo: string | undefined, filters: RunFilters): boolean => repo === undefined && !hasRunFilters(filters);

const RUN_FILTER_SQL = `
SELECT r.id, ${dimensionColumns("r")}, r.requested_model, r.runner, r.stop_cause, r.started_at, r.ended_at, r.outcome, r.usage_source, r.billing, t.title AS task_title, r.session_id, ${RUN_TASK_MAKER}, ${INTENT_ISSUE}${RUN_FROM}`;
/** A run as the Runs & Gates list shows it: running until it ends, on its own host or else its creator's, its id after its kind; `withUsage` gives it what it used, asked for only by a list sorted by it. */
const listedRunOf = (run: Row, dimensions: DimensionValues, intents: WorkIntents, names: NamedSessions, withUsage: (run: Row) => Row): ListedRun => ({
  kind: "run",
  id: String(run.id),
  title: run.task_title as string | null,
  dimensions,
  outcome: run.ended_at ? String(run.outcome ?? "ended") : "running",
  ending: null,
  host: run.run_host as string | null,
  stopCause: run.stop_cause as string | null,
  startedAt: run.started_at as string,
  planner: () => plannerNameIn(plannersOfRun(names, run.session_id, run.task_created_by)),
  intents: intents.of({ issue: run.intent_issue_id }),
  durationMs: durationMs(run.started_at, run.ended_at),
  tokens: () => usageOf(withUsage(run))?.total ?? null,
  amount: () => runAmount(withUsage(run)).totals,
  texts: [`run:${String(run.id)}`, run.task_title, run.run_model, run.requested_model, run.run_role, run.run_host, run.runner, run.stop_cause],
});

const NO_MODEL = { vendor: null, ...NO_MODEL_LEVELS, effort: null, billing: null };
const NO_USAGE = { tokens: () => null, amount: () => [] };

const LISTED_CHECK_SQL = `
SELECT c.id, t.title AS task_title, t.issue_id, c.commit_sha, c.started_at, c.ended_at, c.result, c.created_by, t.created_by AS task_created_by
FROM check_runs c JOIN tasks t ON t.id = c.task_id`;
/** A check run as the list shows it, under the role and the host of whoever ran it. */
function listedCheckOf(check: Row, intents: WorkIntents, names: NamedSessions): ListedRun {
  const actor = parseJson(check.created_by, null) as Actor | null;
  const role = actor === null ? null : actor.kind === "agent" ? actor.role : actor.kind;
  const host = actor?.kind === "agent" ? actor.host : null;
  return {
    kind: "check",
    id: String(check.id),
    title: check.task_title as string,
    dimensions: { role, ...NO_MODEL },
    outcome: check.ended_at ? String(check.result ?? "ended") : "running",
    ending: null,
    host,
    stopCause: null,
    startedAt: check.started_at as string,
    planner: () => plannerNameIn(plannersOfRun(names, sessionOfCheck(check), check.task_created_by)),
    intents: intents.of({ issue: check.issue_id }),
    durationMs: durationMs(check.started_at, check.ended_at),
    ...NO_USAGE,
    texts: [`check:${String(check.id)}`, check.task_title, role, actor?.kind === "human" ? "user" : null, host, check.commit_sha],
  };
}

/** A failed remote check as the list shows it: placed by its end, with nothing of a run. */
const listedRemoteCheckOf = (check: FailedRemoteCheck, intents: WorkIntents): ListedRun => ({
  kind: "remote_check",
  id: check.id,
  title: check.name,
  dimensions: { role: null, ...NO_MODEL },
  outcome: `check_${shownEnding(check) ?? "not_known"}`,
  ending: shownEnding(check),
  host: null,
  stopCause: null,
  startedAt: check.ended_at,
  intents: [...new Set(check.pull_requests.flatMap(({ id }) => intents.of({ pullRequest: id })))],
  durationMs: null,
  ...NO_USAGE,
  texts: [`remote_check:${check.id}`, check.name, check.branch, ...check.pull_requests.map(({ url }) => url)],
});

/**
 * The lists the dashboard shows pins on. The engine also knows the list
 * `audit`, whose page is gone: a pin stored for it stays in the record, unread.
 */
export const PAGE_PIN_LISTS: readonly PinList[] = PIN_LISTS.filter((list) => list !== "audit");

type PagePinKind = PinnedRow["kind"];
const isPagePinKind = (kind: PinKind): kind is PagePinKind => kind !== "audit";

/** Each kind of pinned row's repo_id, by the row's id; no row when the record holds none. */
const PIN_REPO_SQL: Record<PagePinKind, string> = {
  issue: "SELECT repo_id FROM issues WHERE id = ?",
  task: "SELECT repo_id FROM tasks WHERE id = ?",
  check: "SELECT t.repo_id FROM check_runs c JOIN tasks t ON t.id = c.task_id WHERE c.id = ?",
  run: `SELECT COALESCE(t.repo_id, vt.repo_id, f.repo_id) AS repo_id${RUN_FROM} WHERE r.id = ?`,
};

/** Each kind of pinned row as its list's own read gives it, by the JSON list of the rows' ids. */
const PINNED_ROW: Record<PagePinKind, { sql: string; row: (names: NamedSessions) => (r: Row) => Row }> = {
  issue: { sql: `${ISSUE_LIST_SQL} WHERE i.id IN ${LISTED}`, row: issueRow },
  task: { sql: `${TASK_LIST_SQL} WHERE t.id IN ${LISTED}`, row: taskRow },
  // shownRuns shapes it, with what it used.
  run: { sql: `${RUN_SQL} WHERE r.id IN ${LISTED}`, row: () => (run) => run },
  check: { sql: `${CHECK_RUN_SQL} WHERE c.id IN ${LISTED}`, row: checkRow },
};

const ISSUE_COUNT_COLUMNS = "count(DISTINCT i.id) FILTER (WHERE i.state = 'open') AS open, count(DISTINCT i.id) FILTER (WHERE i.state <> 'open') AS closed";

const issueCounts = (rows: Row[]): Record<string, IssueCount> => Object.fromEntries(rows.map((r) => [String(r.name), { open: Number(r.open), closed: Number(r.closed) }]));

/** The dashboard's reads of the record, on the read-only connection it is given: the lists and details here, the other pages' under their subject. */
export class RecordQueries {
  readonly insights: InsightQueries;
  readonly attention: AttentionQueries;
  readonly projects: LiveProjectQueries;
  private readonly reader: RecordReader;
  private readonly work: WorkReader;

  constructor(...connection: ConstructorParameters<typeof RecordReader>) {
    this.reader = new RecordReader(...connection);
    this.work = new WorkReader(this.reader);
    this.insights = new InsightQueries(this.reader, this.work);
    this.attention = new AttentionQueries(this.reader, this.work);
    this.projects = new LiveProjectQueries(this.reader, this.work);
  }

  /** What tells which sessions are open now, for the names of the conversations on every page. */
  set sessionSigns(signs: SessionSigns) {
    this.reader.sessionSigns = signs;
  }

  /** Changes whenever another connection commits to the database, so the page knows to refetch. */
  dataVersion(): number {
    return (this.reader.db.query("PRAGMA data_version").get() as { data_version: number }).data_version;
  }

  issues(repo?: string): Row[] {
    return this.listedIssues(this.reader.allIn(repo, ISSUE_LIST_SQL, ISSUE_IN_REPO, [], "ORDER BY i.id")).map(this.withPendingChange()).map(this.work.withIntents((issue) => ({ issue: issue.id }))).map(this.work.withBillings("issue"));
  }

  /** Each issue's row, with `type_spelled` the one spelling its type is filtered and counted by. */
  private listedIssues(issues: Row[]): Row[] {
    const names = this.reader.namedSessions();
    return this.work.withPlanners(issues.map(issueRow(names)), names).map(this.withSpelledType());
  }

  private withSpelledType(): (issue: Row) => Row {
    const spelled = typeSpelling(this.reader);
    return (issue) => ({ ...issue, type_spelled: issue.type ? spelled(String(issue.type)) : null });
  }

  /** Gives an issue's row its `pending_change`: `conflict` when one of its changes waits for the user, else `waiting` when one waits for GitHub, else null. One read, however many rows. */
  private withPendingChange(): (row: Row) => Row {
    const states = new Map<string, string>();
    for (const { issueId, state } of this.reader.store.pendingChanges.outstanding(null)) {
      if (state === "conflict" || !states.has(issueId)) states.set(issueId, state);
    }
    return (row) => ({ ...row, pending_change: states.get(String(row.id)) ?? null });
  }

  /** What an issue can name in `repo`: its milestones, each with whether it is open, closed or gone from the remote, and the types and assignees its issues use. */
  issueChoices(repo?: string): Pick<IssueOptions, "milestones" | "types" | "assignees"> {
    const state = "CASE WHEN m.remote_gone_at IS NULL THEN m.state ELSE 'gone' END AS state";
    return {
      milestones: this.reader.allIn(repo, `SELECT m.title, ${state}, m.remote_id IS NOT NULL AND m.remote_gone_at IS NULL AS on_remote FROM milestones m`, `m.repo_id = ${CHOSEN_ID}`, [], "ORDER BY m.title").map((m) => ({ ...(m as { title: string; state: string }), on_remote: m.on_remote === 1 })),
      types: Object.keys(this.issuesByType(repo)),
      assignees: this.reader.allIn(repo, "SELECT DISTINCT a.value AS name FROM issues i, json_each(i.assignees) a", ISSUE_IN_REPO, [], "ORDER BY lower(a.value), a.value").map((r) => String(r.name)),
    };
  }

  /** How many open issues carry each label, over every repo; a label none carries is left out. */
  openIssuesByLabel(): Record<string, number> {
    const rows = this.reader.all("SELECT l.value AS label, count(DISTINCT i.id) AS n FROM issues i, json_each(i.labels) l WHERE i.state = 'open' GROUP BY l.value");
    return Object.fromEntries(rows.map((r) => [String(r.label), Number(r.n)]));
  }

  /** How many open issues have each type, over every repo; a type none has is left out. */
  openIssuesByType(): Record<string, number> {
    return Object.fromEntries(Object.entries(this.issuesByType()).flatMap(([type, { open }]) => (open === 0 ? [] : [[type, open]])));
  }

  /** The issues of `repo`, or of every repo, that carry each label, by name; a label none carries is left out. */
  issuesByLabel(repo?: string): Record<string, IssueCount> {
    return issueCounts(this.reader.allIn(repo, `SELECT l.value AS name, ${ISSUE_COUNT_COLUMNS} FROM issues i, json_each(i.labels) l`, ISSUE_IN_REPO, [], "GROUP BY l.value ORDER BY lower(l.value), l.value"));
  }

  /** The issues of `repo`, or of every repo, that have each type, by name; a type none has is left out. */
  issuesByType(repo?: string): Record<string, IssueCount> {
    const spelled = typeSpelling(this.reader);
    const stored = issueCounts(this.reader.allIn(repo, `SELECT i.type AS name, ${ISSUE_COUNT_COLUMNS} FROM issues i`, ISSUE_IN_REPO, ["i.type <> ''"], "GROUP BY i.type ORDER BY lower(i.type), i.type"));
    const counts: Record<string, IssueCount> = {};
    for (const [type, { open, closed }] of Object.entries(stored)) {
      const name = spelled(type);
      const held = counts[name] ?? { open: 0, closed: 0 };
      counts[name] = { open: held.open + open, closed: held.closed + closed };
    }
    return counts;
  }

  /** Asks the engine what it would answer to a change, over the connection that can write nothing. */
  onReadOnlyStore<T>(ask: (store: Store) => T): T {
    return ask(this.reader.store);
  }

  milestones(repo?: string): Milestone[] {
    return listedMilestones(this.reader, repo);
  }

  milestoneDetail(id: string): MilestoneDetail | null {
    const milestone = this.reader.db.query(`${MILESTONE_SQL} WHERE m.id = ? AND ${MILESTONE_PRESENT}`).get(id) as Row | null;
    if (!milestone) return null;
    const issues = this.reader.all(`${ISSUE_LIST_SQL} WHERE i.milestone_id = ? ORDER BY i.state = 'open' DESC, opened_at DESC, i.id DESC`, id);
    return { milestone: milestoneRow(milestone), issues: this.listedIssues(issues).map(this.withPendingChange()) };
  }

  /** GET /api/trace/:kind/:id: one change followed from a record of it, or null when there is no such record. */
  trace(kind: string, id: string): TraceDetail | null {
    return traceDetail(this.reader, kind, id);
  }

  /** GET /api/remote-edits: somebody else's edits of issue titles that wait for the user, the oldest first, each with its issue. */
  editedTitles(repo?: string): EditedTitle[] {
    return listRemoteEdits(this.reader.store, "open", { withhold: false }).filter(({ on, edit }) => on.kind === "issue" && edit.field === "title" && (repo === undefined || on.repo === repo)) as EditedTitle[];
  }

  /** What the record holds for an issue's page. */
  issueDetail(id: string): Omit<IssueDetail, "changed_on_remote"> | null {
    const issue = this.reader.db.query(`${ISSUE_SQL} WHERE i.id = ?`).get(id) as Row | null;
    if (!issue) return null;
    const names = this.reader.namedSessions();
    const comments = this.reader.all(`${COMMENT_SQL} WHERE d.issue_id = ? ORDER BY d.id`, id).map((r) => shape(names, r));
    const counting = this.reader.store.decisionLinks.counting(comments.map((comment) => String(comment.id)));
    const linkStatusOf = (id: string) => {
      const because = statusLinks(id, counting, (issueId) => this.reader.store.getIssue(issueId)!.state === OPEN);
      return because.length === 0 ? null : decisionStatusOf(because);
    };
    const decision = [...comments].reverse().find((d) => d.kind === "decision") ?? null;
    return {
      issue: this.withPendingChange()(this.work.withPlanners([shape(names, issue, { labels: [], assignees: [], linked_branches: [] })], names)[0]!),
      pending: shownPending(this.reader.store, id) as PendingChange[],
      remote_edits: remoteEditsOfIssue(this.reader.store, id),
      ticks_to_confirm: ticksToConfirm(this.reader.store, id),
      repo: (this.reader.db.query("SELECT path FROM repos WHERE id = ?").get(issue.repo_id as string | null) as { path: string } | null)?.path ?? null,
      relationships: this.relationships(id),
      intent: this.intentOf(id),
      pull_requests: this.reader.all(ISSUE_PULL_REQUEST_SQL, id).map((r) => ({ ...(r as Omit<IssuePullRequest, "draft">), draft: r.draft === 1 })),
      comments: comments.map((comment) => (comment.kind === "decision" ? { ...comment, link_status: linkStatusOf(String(comment.id)) } : comment)),
      decision_in_force: (decision?.id ?? null) as string | null,
      ...this.taskGroups(id, names),
      milestones: this.reader.all("SELECT DISTINCT m.title AS milestone FROM issues i JOIN milestones m ON m.id = i.milestone_id ORDER BY m.title").map((r) => r.milestone as string),
    };
  }

  /** The top-level parent issue of an issue, with what its status circle draws; null for an issue that has none or is itself one. */
  private intentOf(id: string): IssueDetail["intent"] {
    const intent = workIntents(this.reader.db).of({ issue: id }).find((found) => found.id !== id);
    return intent ? (this.reader.db.query(`SELECT ${PULL_REQUEST_ISSUE_COLUMNS} FROM issues i WHERE i.id = ?`).get(intent.id) as PullRequestIssue) : null;
  }

  /** The issues linked to this one by live links, each group oldest link first; `links` are its own, `linked` those other issues hold to it. */
  private relationships(id: string): IssueDetail["relationships"] {
    const read = (own: string, other: string) =>
      this.reader.all(
        `SELECT l.kind, l.stage, i.id, i.title, i.state, i.status, i.status_category, i.priority, i.updated_at FROM issue_links l JOIN issues i ON i.id = l.${other}
          WHERE l.${own} = ? AND l.removed_at IS NULL ORDER BY l.id`,
        id,
      ) as LinkedIssue[];
    return { links: read("issue_id", "target_id"), linked: read("target_id", "issue_id") };
  }

  /** The Tasks list, narrowed to the tasks in one of `deliveries` when it names any. */
  tasks(repo?: string, deliveries: readonly Delivery[] = []): Row[] {
    const tasks = this.reader.allIn(repo, TASK_LIST_SQL, TASK_IN_REPO, [], "ORDER BY t.id").map(taskRow(this.reader.namedSessions()));
    const closings = this.work.closings(repo);
    const boundTo = this.work.bindings(tasks, closings);
    const kept = tasks.filter((task) => {
      const delivery = deliveryOf(String(task.state), boundTo.get(String(task.id)) ?? null);
      return deliveries.length === 0 || (delivery !== null && deliveries.includes(delivery));
    });
    return this.work.listedTasks(kept, () => failedRemoteChecks(this.reader.store), closings, boundTo).map(this.work.withIntents((task) => ({ issue: task.issue_id }))).map(this.work.withBillings("task"));
  }

  taskDetail(id: string): TaskDetail | null {
    const task = this.reader.db.query(`${TASK_SQL} WHERE t.id = ?`).get(id) as Row | null;
    if (!task) return null;
    const names = this.reader.namedSessions();
    const branchReviews = this.work.branchReviewsOfTasks();
    const sharedWith = new Map((branchReviews.get(id) ?? []).map((review) => [review.id, review.sharedWith]));
    return {
      task: this.work.withTotals(withPullRequests([taskRow(names)(task)], this.work.bindings([task], this.work.closingsOf([task]))), branchReviews)[0]!,
      check_runs: this.reader.all(`${CHECK_RUN_SQL} WHERE c.task_id = ? ORDER BY c.id DESC`, id).map(checkRow(names)),
      runs: this.work.shownRuns(this.reader.all(`${RUN_SQL} WHERE r.task_id = ? ORDER BY r.id DESC`, id), names),
      reviews: this.reader.all(TASK_REVIEW_SQL, id, JSON.stringify([...sharedWith.keys()])).map((r) => ({ ...(shape(names, r, { findings: [] }) as Row & { findings: ReviewFinding[] }), shared_with: sharedWith.get(String(r.id)) ?? (r.shared_with as number | null), run: this.runById(r.run_id, names) })),
      ...failedRemoteChecksOfTask(this.reader.store, id),
    };
  }

  private runById(id: unknown, names: NamedSessions): Row | null {
    const run = this.reader.db.query(`${RUN_SQL} WHERE r.id = ?`).get(id as string | null) as Row | null;
    return run && this.work.shownRuns([run], names)[0]!;
  }

  /** The Pull Requests list, each with the issues it is linked to, once each: those it closes, then those of the tasks bound to it. */
  pullRequests(repo?: string): Array<PullRequestRow & { intents: Intent[]; billings: string[]; linked_issues: IssueOfPullRequest[]; planners: WorkPlanner[] }> {
    const tasks = this.reader.all("SELECT t.id, t.issue_id, t.feature_id, t.commit_sha, t.created_by, i.title AS issue_title FROM tasks t JOIN issues i ON i.id = t.issue_id ORDER BY t.id");
    const boundTo = this.work.bindings(tasks, this.work.closings(undefined));
    const served = Map.groupBy(tasks, (task) => boundTo.get(String(task.id))?.id ?? null);
    const closed = closedIssuesByPullRequest(this.reader.db);
    const linkedIssues = (id: string): IssueOfPullRequest[] => {
      const issues = [...(closed.get(id) ?? []), ...(served.get(id) ?? []).map((task) => ({ id: String(task.issue_id), title: String(task.issue_title) }))];
      return [...new Map(issues.map((issue) => [issue.id ?? issue.number, issue])).values()];
    };
    const names = this.reader.namedSessions();
    const features = new Map(this.reader.all("SELECT f.id, f.created_by FROM features f").map((feature) => [feature.id, feature]));
    const taskOf = new Map(tasks.map((task) => [task.id, task]));
    const tasksOf = ({ id, task_id }: PullRequestRow) => [served.get(id) ?? [], taskOf.get(task_id) ?? []].flat();
    const billingsOf = workBillings(this.reader.db, "task");
    return pullRequestRows(this.reader.db, repo ?? null, this.openerReader(names))
      .map(this.work.withIntents((pullRequest) => ({ pullRequest: pullRequest.id })))
      .map((pullRequest) => ({ ...pullRequest, linked_issues: linkedIssues(pullRequest.id), billings: billingsOf(tasksOf(pullRequest).map((task) => task.id)), planners: plannersOfPullRequest(names, tasksOf(pullRequest), features.get(pullRequest.feature_id) ?? null) }));
  }

  /** Reads who a pull request's row says made it, in which session when that was a planner, and what any other agent ran on. */
  private openerReader(names: NamedSessions): OpenerReader {
    return (createdBy) => {
      const actor = parseJson(createdBy, null) as Actor | null;
      return { created_by: actor, author_session: plannerSessionOf(names, actor), author_ran_on: names.ranOnOf(actor, null) };
    };
  }

  pullRequestDetail(id: string): PullRequestDetail | null {
    const names = this.reader.namedSessions();
    const detail = pullRequestDetail(this.reader.db, this.reader.store, id, this.openerReader(names), (pullRequest, closedIssues) => this.pullRequestTasks(pullRequest, closedIssues));
    if (detail === null) return null;
    const { task_id, feature_id } = detail.pull_request;
    const tasks = this.reader.all(`SELECT t.id, t.created_by FROM tasks t WHERE t.id IN ${LISTED}`, JSON.stringify([task_id, ...detail.tasks.map((task) => task.id)]));
    const [feature = null] = this.reader.all("SELECT f.id, f.created_by FROM features f WHERE f.id = ?", feature_id ?? "");
    return { ...detail, pull_request: { ...detail.pull_request, planners: plannersOfPullRequest(names, tasks, feature) } };
  }

  /** The tasks bound to a pull request, and how each issue it closes or serves shares its tasks out between this pull request and others. */
  private pullRequestTasks(pullRequest: { id: string; task_id: string | null; feature_id: string | null }, closedIssues: string[]): Pick<PullRequestDetail, "tasks" | "tasks_usage" | "issue_tasks"> {
    const ofIssues = this.reader.all(
      "SELECT t.id, t.issue_id, t.feature_id, t.commit_sha, t.state FROM tasks t WHERE t.issue_id IN (SELECT issue_id FROM tasks WHERE id = ?1 OR feature_id = ?2 UNION SELECT value FROM json_each(?3)) ORDER BY t.id",
      pullRequest.task_id as string,
      pullRequest.feature_id as string,
      JSON.stringify(closedIssues),
    );
    const closings = this.work.closingsOf(ofIssues);
    const boundTo = this.work.bindings(ofIssues, closings);
    const here = (task: Row) => boundTo.get(String(task.id))?.id === pullRequest.id;
    const issueIds = [...new Set([...closedIssues, ...ofIssues.filter(here).map((task) => String(task.issue_id))])].sort();
    const counted = Map.groupBy(ofIssues.filter((task) => task.state !== ABANDONED), (task) => String(task.issue_id));
    const issues = new Map(this.reader.all(`SELECT ${PULL_REQUEST_ISSUE_COLUMNS} FROM issues i WHERE i.id IN (SELECT value FROM json_each(?))`, JSON.stringify(issueIds)).map((issue) => [String(issue.id), issue as PullRequestIssue]));
    return {
      ...this.asPullRequestTasks(this.reader.all(`${TASK_LIST_WITH_SPEC_SQL} WHERE t.id IN (SELECT value FROM json_each(?)) ORDER BY t.id`, JSON.stringify(ofIssues.filter(here).map((task) => task.id))).map(taskRow(this.reader.namedSessions())), closings),
      issue_tasks: issueIds.map((id) => {
        const tasks = counted.get(id) ?? [];
        const elsewhere = new Map<string, BoundPullRequest & { tasks: number }>();
        for (const task of tasks) {
          const other = boundTo.get(String(task.id)) ?? null;
          if (other !== null && other.id !== pullRequest.id) elsewhere.set(other.id, { ...other, tasks: (elsewhere.get(other.id)?.tasks ?? 0) + 1 });
        }
        return {
          issue: issues.get(id)!,
          here: tasks.filter(here).length,
          total: tasks.length,
          elsewhere: [...elsewhere.values()].sort(byOpening),
          in_no_pull_request: tasks.filter((task) => (boundTo.get(String(task.id)) ?? null) === null).length,
        };
      }),
    };
  }

  /** One group for each pull request that cites the issue, as it closes it or holds a task of it, oldest first, with the tasks bound to it; those bound to none last. */
  private taskGroups(issueId: string, names: NamedSessions): { task_groups: TaskGroup[]; tasks_usage: TasksUsage } {
    const listed = this.reader.all(`${TASK_LIST_WITH_SPEC_SQL} WHERE t.issue_id = ? ORDER BY t.id`, issueId).map(taskRow(names));
    const closings = this.work.closingsOf(listed);
    const boundTo = this.work.bindings(listed, closings);
    const closing = closingPullRequests(this.reader.db, issueId);
    const { tasks, tasks_usage } = this.asPullRequestTasks(listed, closings);
    const tasksIn = Map.groupBy(tasks, (task) => boundTo.get(task.id)?.id ?? null);
    const citing = new Map([...closing.values(), ...boundTo.values()].flatMap((pullRequest) => (pullRequest === null ? [] : [[pullRequest.id, pullRequest] as const])));
    const unbound = tasksIn.get(null);
    const task_groups = [
      ...[...citing.values()].sort(byOpening).map((pull_request) => ({ pull_request, closes_issue: closing.has(pull_request.id), tasks: tasksIn.get(pull_request.id) ?? [] })),
      ...(unbound === undefined ? [] : [{ pull_request: null, closes_issue: false, tasks: unbound }]),
    ];
    return { task_groups, tasks_usage };
  }

  /** The tasks given as a pull request's page draws them, from the rows the Tasks page lists: each with its issue, its newest worker run's model and how long its ended worker runs took; and what they used together. */
  private asPullRequestTasks(listed: Row[], closings: Row[]): { tasks: PullRequestTask[]; tasks_usage: TasksUsage } {
    const branchReviews = this.work.branchReviewsOfTasks();
    const runs = new Map(this.work.runsBehind(listed, branchReviews).map((run) => [run.id, run]));
    const ids = JSON.stringify(listed.map((task) => task.id));
    const workOf = Map.groupBy(this.reader.all(WORKER_RUNS_SQL, WORKER, ids), (run) => run.task_id);
    const issueStates = new Map(this.reader.all("SELECT i.id, i.state FROM issues i WHERE i.id IN (SELECT t.issue_id FROM tasks t WHERE t.id IN (SELECT value FROM json_each(?)))", ids).map((issue) => [issue.id, String(issue.state)]));
    const tasks = this.work.listedTasks(listed, () => [], closings, undefined, branchReviews).map((task): PullRequestTask => {
      const work = workOf.get(task.id) ?? [];
      const newest = work.at(-1);
      const ended = work.filter((run) => run.ended_at !== null);
      const intent = (task.spec as { intent?: unknown } | null)?.intent;
      return {
        id: String(task.id),
        title: String(task.title),
        state: String(task.state),
        kind: task.kind as string | null,
        intent: typeof intent === "string" && intent !== "" ? intent : null,
        commit_sha: task.commit_sha as string | null,
        agent_runs: Number(task.agent_runs),
        tokens: task.tokens as TaskTokenTotal,
        amount: task.amount as TaskAmountTotal,
        closed_at: task.closed_at as string | null,
        ...(newest === undefined ? { ...NOT_RECORDED, ran_another_model: false } : runRanOn(newest as RanOnRow)),
        model: (newest?.model ?? null) as string | null,
        requested_model: (newest?.requested_model ?? null) as string | null,
        work_ms: ended.length === 0 ? null : ended.reduce((sum, run) => sum + Date.parse(String(run.ended_at)) - Date.parse(String(run.started_at)), 0),
        issue: { id: String(task.issue_id), title: String(task.issue_title), state: issueStates.get(task.issue_id)! },
      };
    });
    return { tasks, tasks_usage: usageOfRuns([...runs.values()]) };
  }

  /** The newest `limit` of the runs the filters keep. */
  runs(limit: number, repo?: string, filters: RunFilters = NO_RUN_FILTERS): Row[] {
    return this.work.newestRuns(limit, repo, this.keptRuns(filters));
  }

  /** The page of Runs & Gates' list from row `offset` on: its rows are filtered, searched and sorted over the whole record before the page is cut. */
  runList(ask: { filters: RunFilters; sort: RunSort; offset: number }, repo?: string): RunListPage {
    const remoteChecks = this.failedChecks(Number.MAX_SAFE_INTEGER, repo);
    const names = this.reader.namedSessions();
    const intents = workIntents(this.reader.db);
    const models = this.reader.modelList();
    const found = this.reader.allIn(repo, RUN_FILTER_SQL, RUN_IN_REPO, [], "");
    const withUsage = this.reader.usageReader(found);
    const listed = [
      ...found.map((run) => listedRunOf(run, this.reader.dimensionsOf(run, models), intents, names, withUsage)),
      ...this.reader.allIn(repo, LISTED_CHECK_SQL, TASK_IN_REPO, [], "").map((check) => listedCheckOf(check, intents, names)),
      ...remoteChecks.map((check) => listedRemoteCheckOf(check, intents)),
    ];
    const { page, ...counts } = pageOfRuns(listed, ask);
    const idsOf = (kind: ListedRun["kind"]) => JSON.stringify(page.filter((row) => row.kind === kind).map((row) => row.id));
    const byId = <T extends Row | FailedRemoteCheck>(rows: T[]) => new Map(rows.map((row) => [row.id, row]));
    const runs = byId(this.work.withDeliveries(this.work.shownRuns(this.reader.all(`${RUN_SQL} WHERE r.id IN ${LISTED}`, idsOf("run")), names)));
    const checks = byId(this.reader.all(`${CHECK_RUN_SQL} WHERE c.id IN ${LISTED}`, idsOf("check")).map(checkRow(names)));
    const remote = byId(remoteChecks);
    const rows = page.map(({ kind, id }) => (kind === "remote_check" ? { kind, row: remote.get(id)! } : { kind, row: (kind === "run" ? runs : checks).get(id)! }));
    return { rows, ...counts, intents: intents.all };
  }

  /**
   * The condition on a run `r`, and its parameters, that keeps what the filters keep; none without a
   * filter. The Runs & Gates list, Per Conversation and Per Day all read through it, so they count the same runs.
   */
  private keptRuns(filters: RunFilters): { conditions: string[]; params: string[] } {
    if (!hasRunFilters(filters)) return { conditions: [], params: [] };
    const intents = workIntents(this.reader.db);
    const names = this.reader.namedSessions();
    const models = this.reader.modelList();
    const runs = this.reader.all(RUN_FILTER_SQL);
    const withUsage = this.reader.usageReader(runs);
    const kept = runs.filter((run) => passesRunFilters(listedRunOf(run, this.reader.dimensionsOf(run, models), intents, names, withUsage), filters));
    return { conditions: [`r.id IN ${LISTED}`], params: [JSON.stringify(kept.map((run) => run.id))] };
  }

  /** How many rows each list of Runs & Gates has before its limit cuts it: the runs the filters keep, their conversations and their days at `tzOffset` minutes east of UTC, and every check, failed remote check and gate decision. */
  runTotals(tzOffset: number, repo?: string, filters: RunFilters = NO_RUN_FILTERS): RunTotals {
    const kept = this.keptRuns(filters);
    const runs = this.reader.allIn(repo, `SELECT (SELECT conversation_id FROM sessions WHERE id = ${RUN_CONVERSATION_SESSION}) AS conversation_id${RUN_FROM}`, RUN_IN_REPO, kept.conditions, "", ...kept.params);
    const inOne = runs.flatMap((run) => run.conversation_id ?? []);
    return {
      runs: runs.length,
      conversations: isEveryRun(repo, filters) ? (this.reader.db.query("SELECT count(DISTINCT conversation_id) AS n FROM sessions").get() as { n: number }).n : new Set(inOne).size,
      runsInNoConversation: runs.length - inOne.length,
      days: this.runDays(tzOffset, repo, kept).size,
      checks: this.reader.countIn(repo, "FROM check_runs c JOIN tasks t ON t.id = c.task_id", TASK_IN_REPO, []),
      failedChecks: failedRemoteCheckCount(this.reader.store, this.reader.repoIdOf(repo)),
      gateDecisions: this.reader.countIn(repo, "FROM gate_decisions g", GATE_IN_REPO, []),
    };
  }

  /** The days the kept runs started on, as Per Day lists them. */
  private runDays(tzOffset: number, repo: string | undefined, kept: { conditions: string[]; params: string[] }): Set<string> {
    const runs = this.reader.allIn(repo, `SELECT DISTINCT r.started_at${RUN_FROM}`, RUN_IN_REPO, kept.conditions, "", ...kept.params);
    return new Set(runs.map((run) => dayAt(String(run.started_at), tzOffset)).filter((day) => day !== null));
  }

  /**
   * One row per conversation, the last used first: its name, when its first session started, when any of them last wrote to the record, or started when none did, its runs, those
   * with no cost, its tokens per model, its sessions' own cost and its runs' summed, and the amount of those tokens; and the same of each of its
   * `sessions`, newest first. A run counts for the session of the conversation it was started in. Narrowed to a repo or
   * filtered: only the conversations with a run kept, each with only those runs, their tokens and their amount, as a session's own cost is no run's.
   */
  conversationMeasures(limit: number, repo?: string, filters: RunFilters = NO_RUN_FILTERS): ConversationMeasures[] {
    const every = isEveryRun(repo, filters);
    const kept = this.keptRuns(filters);
    const runsOf = Map.groupBy(this.reader.withUsage(this.reader.allIn(repo, `SELECT r.id, ${RUN_CONVERSATION_SESSION} AS session_id, r.usage_source, r.billing${RUN_FROM}`, RUN_IN_REPO, kept.conditions, "", ...kept.params)), (run) => run.session_id);
    const among = every ? "conversation_id IS NOT NULL" : `conversation_id IN (SELECT conversation_id FROM sessions WHERE id IN ${LISTED})`;
    const members = this.reader.all(
      `SELECT id, conversation_id, host_session_id, started_at, ended_at, billing FROM sessions WHERE ${among} ORDER BY started_at DESC, id DESC`,
      ...(every ? [] : [JSON.stringify([...runsOf.keys()])]),
    );
    const lastEvents = this.reader.store.sessions.lastEventsAt(members.map((session) => String(session.id)));
    const lastUsed = [...Map.groupBy(members, (session) => String(session.conversation_id))]
      .map(([id, sessions]) => ({ id, sessions, last_event_at: sessions.map((session) => lastEvents.get(String(session.id)) ?? String(session.started_at)).reduce((a, b) => (a > b ? a : b)) }))
      .sort((a, b) => b.last_event_at.localeCompare(a.last_event_at) || b.id.localeCompare(a.id))
      .slice(0, limit);
    const ownMeasures = this.reader.store.modelRequests.measuresOf(every ? lastUsed.flatMap(({ sessions }) => sessions.map((session) => ({ of: "session" as const, id: String(session.id) }))) : []);
    const measuresOf = (sessions: readonly Row[]): SummedRuns => {
      const runs = sessions.flatMap((session) => runsOf.get(session.id) ?? []);
      const costs = runs.map((run) => run.cost as ModelUsage[] | null);
      const ownUsage = sessions.flatMap((session) => {
        const measure = ownMeasures.get(String(session.id));
        return measure === undefined ? [] : [{ cost: measure.cost, use: { conversation: String(session.conversation_id), amount: runAmount({ amount: measure.amount, billing: session.billing }) } }];
      });
      const tokens = new TokensPerModel();
      for (const { cost } of ownUsage) tokens.add(cost);
      for (const cost of costs) tokens.add(cost);
      const uses: AmountUse[] = [...ownUsage.map(({ use }) => use), ...runs.map((run) => useOfRun(runAmount(run)))];
      return { runs: runs.length, unmeasured: costs.filter((cost) => cost === null).length, tokens: tokens.rows(), amount: usageAmountOf(uses) };
    };
    const names = this.reader.namedSessions();
    return lastUsed.map(({ id, sessions, last_event_at }) => ({
      ...names.ofConversation(id)!,
      id,
      last_event_at,
      ...measuresOf(sessions),
      sessions: sessions.map((session) => ({ id: String(session.id), host_session_id: String(session.host_session_id), started_at: String(session.started_at), ended_at: session.ended_at as string | null, ...measuresOf([session]) })),
    }));
  }

  /**
   * One row per day a run started on, newest first, the day read at `tzOffset` minutes east of UTC:
   * its runs, those with no cost, its tokens per model, and the summed duration of those that ended.
   * Filtered: only the runs the filters keep.
   */
  dayMeasures(tzOffset: number, limit: number, repo?: string, filters: RunFilters = NO_RUN_FILTERS): Row[] {
    type Day = { day: string; runs: number; unmeasured: number; tokens: TokensPerModel; duration_ms: number };
    const days = new Map<string, Day>();
    const kept = this.keptRuns(filters);
    for (const run of this.reader.withCost(this.reader.allIn(repo, `SELECT r.id, r.started_at, r.ended_at, r.usage_source${RUN_FROM}`, RUN_IN_REPO, kept.conditions, "", ...kept.params))) {
      const day = dayAt(String(run.started_at), tzOffset);
      if (day === null) continue;
      let held = days.get(day);
      if (held === undefined) days.set(day, (held = { day, runs: 0, unmeasured: 0, tokens: new TokensPerModel(), duration_ms: 0 }));
      held.runs += 1;
      const cost = run.cost as ModelUsage[] | null;
      if (cost === null) held.unmeasured += 1;
      held.tokens.add(cost);
      held.duration_ms += durationMs(run.started_at, run.ended_at) ?? 0;
    }
    return [...days.values()]
      .sort((a, b) => b.day.localeCompare(a.day))
      .slice(0, limit)
      .map((d) => ({ day: d.day, runs: d.runs, unmeasured: d.unmeasured, tokens: d.tokens.rows(), duration_ms: d.duration_ms }));
  }

  checkRuns(limit: number, repo?: string): Row[] {
    return this.reader.allIn(repo, CHECK_RUN_SQL, TASK_IN_REPO, [], "ORDER BY c.id DESC LIMIT ?", limit).map(checkRow(this.reader.namedSessions()));
  }

  /** The failed remote checks, newest failure first; narrowed to a repo, those of its pull requests, base branches and merge queues. */
  failedChecks(limit: number, repo?: string): FailedRemoteCheck[] {
    return failedRemoteChecks(this.reader.store, { repoId: this.reader.repoIdOf(repo), limit });
  }

  /** The page of the gate's decisions, its refusals, the calls it allowed without judging them, the start lines it turned down and what a tmb before schema version 82 allowed, from row `offset` on, searched and sorted over the whole record before it is cut; narrowed to a repo, those made in one of its runs. */
  gateDecisions({ search, sort, desc, offset }: GateDecisionsAsk, repo?: string): GateDecisionPage {
    const names = this.reader.namedSessions();
    const found = search === "" ? { conditions: [], params: [] } : { conditions: [`instr(lower(${GATE_SEARCHED}), lower(?)) > 0`], params: [search] };
    const [counted] = this.reader.allIn(repo, "SELECT count(*) AS matching FROM gate_decisions g", GATE_IN_REPO, found.conditions, "", ...found.params) as [{ matching: number }];
    const order = Object.hasOwn(GATE_SORTS, sort) ? `${GATE_SORTS[sort as keyof typeof GATE_SORTS]} COLLATE NOCASE ${desc ? "DESC" : "ASC"}, g.id DESC` : "g.id DESC";
    const rows = this.reader.allIn(repo, `SELECT g.*, ${GATE_ACTOR_RUN} AS own_run_id FROM gate_decisions g`, GATE_IN_REPO, found.conditions, `ORDER BY ${order} LIMIT ? OFFSET ?`, ...found.params, GATE_PAGE_SIZE, offset);
    return { rows: rows.map((row) => shape(names, row)), matching: counted.matching };
  }

  /** The repo a row belongs to as tools name it, null for none or the project folder; undefined when the record holds no such row. */
  pinRepo(kind: PinKind, id: string): string | null | undefined {
    if (!isPagePinKind(kind)) return undefined;
    const found = this.reader.db.query(PIN_REPO_SQL[kind]).get(id) as { repo_id: string | null } | null;
    if (found === null) return undefined;
    if (found.repo_id === null) return null;
    const repo = this.reader.db.query("SELECT nullif(path, ?) AS path FROM repos WHERE id = ?").get(PROJECT_FOLDER, found.repo_id) as { path: string | null } | null;
    return repo?.path ?? null;
  }

  /** A list's pinned rows, newest pin first: `repo`'s, or every repo's when it names none; a pin whose row is gone is left out. */
  pins(list: PinList, repo?: string): ListPins {
    const held = repo === undefined ? pinsByRepo(this.reader.store, list) : [{ repo, pins: pinsIn(this.reader.store, list, repo) }];
    const pins = held.flatMap((entry) => entry.pins.map((pin) => ({ ...pin, repo: entry.repo }))).sort((a, b) => b.at.localeCompare(a.at));
    const rowsOf = new Map(
      [...Map.groupBy(pins, (pin) => pin.kind)].flatMap(([kind, held]) => (isPagePinKind(kind) ? [[kind, this.pinnedRows(kind, held.map((pin) => pin.id))] as const] : [])),
    );
    return {
      cap: PINS_PER_LIST,
      pins: pins.flatMap(({ kind, ...pin }) => {
        if (!isPagePinKind(kind)) return [];
        const row = rowsOf.get(kind)?.get(pin.id);
        return row === undefined ? [] : [{ kind, ...pin, row }];
      }),
    };
  }

  /** The pinned rows of one kind as their list shows them, by id, in as many reads for many as for one. */
  private pinnedRows(kind: PagePinKind, ids: string[]): Map<string, Row> {
    const { sql, row } = PINNED_ROW[kind];
    const names = this.reader.namedSessions();
    const found = this.reader.all(sql, JSON.stringify(ids)).map(row(names));
    const completed: Record<PagePinKind, () => Row[]> = {
      task: () => this.work.listedTasks(found, () => failedRemoteChecks(this.reader.store), this.work.closingsOf(found)).map(this.work.withIntents((task) => ({ issue: task.issue_id }))).map(this.work.withBillings("task")),
      issue: () => this.work.withPlanners(found, names).map(this.withSpelledType()).map(this.withPendingChange()).map(this.work.withIntents((issue) => ({ issue: issue.id }))).map(this.work.withBillings("issue")),
      run: () => this.work.withDeliveries(this.work.shownRuns(found, names)),
      check: () => found,
    };
    return new Map(completed[kind]().map((complete) => [String(complete.id), complete]));
  }
}

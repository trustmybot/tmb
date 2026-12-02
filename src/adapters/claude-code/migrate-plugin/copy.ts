// Copies one plugin repo's records into a tmb record and records the import: the work of a
// migration once its source and target are chosen.
import type { Database } from "bun:sqlite";
import { PLUGIN_IMPORT, type Store } from "../../../engine/index.ts";
import { hasTable, PLUGIN_SCHEMA_VERSION, SYSTEM_ISSUE_ID } from "./plugin-db.ts";
import {
  actorOf,
  type AgentRunRow,
  type AttemptRow,
  backdatedIds,
  checkResult,
  type CommandRow,
  commandStatus,
  DISCUSSION_KINDS,
  type DiscussionRow,
  type FindingRow,
  firstLine,
  HUMAN,
  type IssueRow,
  isoTime,
  probesOf,
  roleOf,
  runCost,
  TASK_CLOSED_STATES,
  taskKind,
  type TaskRow,
  taskSpec,
  type VerificationRow,
} from "./rows.ts";

/** `openTasks` counts the copied tasks left open: a running session stays on its tmb build until they close. */
export type MigrationCounts = { issues: number; discussions: number; tasks: number; openTasks: number; reviews: number; checkRuns: number; runs: number };

export type MigrationResult = {
  from: string;
  pluginVersion: string | null;
  repo: string | null;
  /** The workspace repo the rows went to; null in a single-repo project. */
  into: string | null;
  counts: MigrationCounts;
  /** Records of the carried issues left behind because tmb has no such kind, per plugin kind. */
  leftBehind: Record<string, number>;
  /** Plugin ids to tmb ids, per kind. */
  ids: { issues: Record<string, string>; tasks: Record<string, string> };
};

/**
 * `into` is the workspace repo the rows go to, null in a single-repo project. `withRepoless`
 * copies the plugin's issues of no repo too. A task the plugin cut in another repo that `targets`
 * maps goes to that repo's workspace repo; any other goes to `into`.
 */
export function copyRecords(
  db: Database,
  store: Store,
  source: { from: string; pluginVersion: string | null; repo: string | null; into: string | null; withRepoless: boolean; targets: ReadonlyMap<string, string> },
): MigrationResult {
  const now = new Date().toISOString();
  const counts: MigrationCounts = { issues: 0, discussions: 0, tasks: 0, openTasks: 0, reviews: 0, checkRuns: 0, runs: 0 };
  const issueIds = new Map<number, string>();
  const taskIds = new Map<number, string>();
  const tasks = new Map<number, TaskRow>();
  const leftBehind: Record<string, number> = {};

  const issues = db
    .query(
      `SELECT id, objective, description, status, created_at, updated_at, closed_at, gh_iid, gl_iid, repo, milestone
         FROM issues WHERE id <> ? AND (${source.withRepoless ? "repo IS NULL OR " : ""}repo = ?) ORDER BY created_at, id`,
    )
    .all(SYSTEM_ISSUE_ID, source.repo) as IssueRow[];
  const issueId = backdatedIds();
  for (const issue of issues) {
    const at = isoTime(issue.created_at) ?? now;
    const title = issue.objective.trim() !== "" ? issue.objective : `Plugin issue ${issue.id}`;
    const id = store.backdated(at, () =>
      store.createIssue(actorOf("bro"), { id: issueId(at), title, body: issue.description, milestone: issue.milestone }),
    );
    issueIds.set(issue.id, id);
    counts.issues++;
  }

  const discussionId = backdatedIds();
  for (const row of db.query("SELECT id, issue_id, author, kind, body, created_at FROM discussions ORDER BY created_at, id").all() as DiscussionRow[]) {
    const issue = issueIds.get(row.issue_id);
    if (issue === undefined || row.body.trim() === "") continue;
    if (!DISCUSSION_KINDS.has(row.kind)) {
      leftBehind[row.kind] = (leftBehind[row.kind] ?? 0) + 1;
      continue;
    }
    const at = isoTime(row.created_at) ?? now;
    store.backdated(at, () =>
      store.appendDiscussion(actorOf(row.author), {
        id: discussionId(at),
        issueId: issue,
        kind: row.kind === "decision" ? "decision" : "note",
        body: row.body,
      }),
    );
    counts.discussions++;
  }

  const taskId = backdatedIds();
  const taskRows = db
    .query(
      `SELECT id, issue_id, branch_id, title, description, status, spec_body, commit_sha, created_at, updated_at, completed_at,
              worktree_path, workflow_mode, base_sha, no_code_class, repo
         FROM tasks ORDER BY created_at, id`,
    )
    .all() as TaskRow[];
  for (const task of taskRows) {
    const issue = issueIds.get(task.issue_id);
    if (issue === undefined) continue;
    const at = isoTime(task.created_at) ?? now;
    const closed = TASK_CLOSED_STATES.has(task.status);
    if (!closed) counts.openTasks++;
    const id = store.backdated(at, () =>
      store.appendTask(actorOf("bro"), {
        id: taskId(at),
        issueId: issue,
        title: task.title.trim() !== "" ? task.title : firstLine(task.description) || `Plugin task ${task.id}`,
        spec: taskSpec(task),
        state: closed ? "done" : "in_progress",
        branch: task.branch_id,
        commitSha: task.commit_sha,
        worktree: task.worktree_path,
        baseCommit: task.base_sha,
        kind: taskKind(task),
        repo: source.into === null ? null : ((task.repo === null ? undefined : source.targets.get(task.repo)) ?? source.into),
      }),
    );
    if (closed && (task.workflow_mode === "agile" || task.workflow_mode === "truest")) {
      const closedAt = isoTime(task.completed_at) ?? isoTime(task.updated_at) ?? at;
      store.backdated(closedAt, () => store.updateTask(actorOf("bro"), id, { reviewMode: task.workflow_mode }));
    }
    taskIds.set(task.id, id);
    tasks.set(task.id, task);
    counts.tasks++;
  }

  const findings = hasTable(db, "review_findings")
    ? (db
        .query("SELECT task_id, attempt_n, criterion_id, probe_cmd, expected, observed, status, severity, class FROM review_findings ORDER BY created_at, id")
        .all() as FindingRow[])
    : [];
  const reviewId = backdatedIds();
  for (const attempt of db
    .query("SELECT id, task_id, attempt_n, agent, verdict, feedback, created_at, reviewed_sha, probes_json FROM validation_attempts ORDER BY created_at, id")
    .all() as AttemptRow[]) {
    const task = tasks.get(attempt.task_id);
    if (task === undefined) continue;
    const at = isoTime(attempt.created_at) ?? now;
    const sha = attempt.reviewed_sha ?? task.commit_sha;
    // A review names the commit it judged (trustmybot/tmb#406): an attempt that names none, of a task that held none, is not one tmb can keep.
    const copied = taskIds.get(attempt.task_id);
    if (!sha || copied === undefined) continue;
    const ownFindings = findings
      .filter((finding) => finding.task_id === attempt.task_id && finding.attempt_n === attempt.attempt_n)
      .map((finding) => ({
        criterion: finding.criterion_id,
        probe: finding.probe_cmd,
        expected: finding.expected,
        observed: finding.observed,
        status: finding.status,
        severity: finding.severity,
        class: finding.class,
      }));
    const probes = probesOf(attempt.probes_json);
    store.backdated(at, () =>
      store.appendReview(actorOf(attempt.agent || "code-reviewer"), {
        id: reviewId(at),
        taskId: copied,
        commitSha: sha,
        verdict: attempt.verdict,
        findings: [{ task: copied, attempt: attempt.attempt_n, feedback: attempt.feedback }, ...ownFindings, ...probes.map((probe) => ({ probe }))],
      }),
    );
    counts.reviews++;
  }

  const commands = db.query("SELECT run_id, ordinal, command, exit_code, elapsed_s, output_tail FROM verification_run_commands ORDER BY run_id, ordinal").all() as CommandRow[];
  const checkId = backdatedIds();
  for (const run of db
    .query("SELECT id, task_id, commit_sha, source, started_at, finished_at, exit_code, timed_out FROM verification_runs ORDER BY started_at, id")
    .all() as VerificationRow[]) {
    const task = taskIds.get(run.task_id);
    if (task === undefined) continue;
    const at = isoTime(run.started_at) ?? now;
    store.backdated(at, () =>
      store.appendCheckRun(actorOf(run.source === "gate" ? "swe" : "bro"), {
        id: checkId(at),
        taskId: task,
        commitSha: run.commit_sha,
        startedAt: at,
        endedAt: isoTime(run.finished_at),
        result: checkResult(run),
        commands: commands
          .filter((command) => command.run_id === run.id)
          .map((command) => ({
            command: command.command,
            status: commandStatus(command),
            exitCode: command.exit_code,
            elapsedSeconds: command.elapsed_s,
            outputTail: command.output_tail ?? "",
          })),
      }),
    );
    counts.checkRuns++;
  }

  const runId = backdatedIds();
  for (const run of db
    .query(
      `SELECT id, task_id, issue_id, agent_type, tokens_in, tokens_out, cache_read_tokens, cache_creation_tokens, tool_uses, duration_ms,
              started_at, completed_at, model, host, exit_reason, effort
         FROM agent_runs ORDER BY coalesce(started_at, completed_at), id`,
    )
    .all() as AgentRunRow[]) {
    const task = run.task_id === null ? null : (taskIds.get(run.task_id) ?? undefined);
    if (task === undefined) continue;
    if (task === null && (run.issue_id === null || !issueIds.has(run.issue_id))) continue;
    const at = isoTime(run.started_at) ?? isoTime(run.completed_at) ?? now;
    store.backdated(at, () =>
      store.appendRun(actorOf(run.agent_type, run.host), {
        id: runId(at),
        taskId: task,
        role: roleOf(run.agent_type),
        startedAt: at,
        endedAt: isoTime(run.completed_at),
        outcome: run.exit_reason,
        cost: runCost(run),
        effort: run.effort,
        // The plugin kept no resume, and tmb infers none from its history (trustmybot/tmb#256).
        resumedFrom: null,
      }),
    );
    counts.runs++;
  }

  for (const issue of issues) {
    const id = issueIds.get(issue.id)!;
    const numbers = [issue.gh_iid === null ? null : `GitHub #${issue.gh_iid}`, issue.gl_iid === null ? null : `GitLab #${issue.gl_iid}`].filter(Boolean);
    const where = [numbers.length > 0 ? numbers.join(", ") : null, issue.repo === null ? null : `repo ${issue.repo}`].filter(Boolean).join(", ");
    store.appendDiscussion(HUMAN, { issueId: id, kind: "note", body: `Carried over from the plugin's issue ${issue.id}${where ? ` (${where})` : ""}.` });
    if (issue.status === "closed") {
      const closedAt = isoTime(issue.closed_at) ?? isoTime(issue.updated_at) ?? now;
      store.backdated(closedAt, () => store.updateIssue(actorOf("bro"), id, { state: "closed" }));
    }
  }

  const result: MigrationResult = {
    from: source.from,
    pluginVersion: source.pluginVersion,
    repo: source.repo,
    into: source.into,
    counts,
    leftBehind,
    ids: {
      issues: Object.fromEntries([...issueIds].map(([plugin, tmb]) => [String(plugin), tmb])),
      tasks: Object.fromEntries([...taskIds].map(([plugin, tmb]) => [String(plugin), tmb])),
    },
  };
  const detail = { ...result, schemaVersion: PLUGIN_SCHEMA_VERSION };
  store.recordImport(HUMAN, { source: PLUGIN_IMPORT, repo: typeof detail.repo === "string" ? detail.repo : null, detail });
  return result;
}

// The Pull Requests pages' reads, and the pull request each task shows. They mirror the record's
// `pull_requests` rows, which only the syncer writes: every row is listed, tied to local work or not.
import type { Database } from "bun:sqlite";
import type { Store } from "../../engine/index.ts";
import type { TaskAmountTotal } from "./amounts.ts";
import { type FailedRemoteCheck, failedRemoteChecks } from "./failed-checks.ts";

/**
 * With sync off, a merge tmb finds itself is written on the feature branch alone, so its newest pull
 * request then reads as merged too. `p` is the pull request and `f` its feature branch.
 */
export const MERGED_ON_FEATURE_SQL = "p.state = 'open' AND f.state = 'merged' AND p.id = (SELECT max(n.id) FROM pull_requests n WHERE n.feature_id = f.id AND n.link_source = 'tmb')";
export const PULL_REQUEST_STATE_SQL = `CASE WHEN ${MERGED_ON_FEATURE_SQL} THEN 'merged' ELSE p.state END`;

/** What a pull request is tied to: its task or feature branch, else only the issues it closes, `unread` while those have not been read, else nothing. */
export type PullRequestLink = "task" | "feature" | "unread" | "issue" | "nothing";

type Mirrored = {
  id: string;
  url: string;
  /** Null until the syncer reads it, as are its branches. */
  title: string | null;
  head_branch: string | null;
  base_branch: string | null;
  state: string;
  /** The remote account that opened it; null when the record names none. */
  author: string | null;
  /** The remote's own word for its checks; null when not recorded. */
  checks: string | null;
  /** How many failed checks the record holds on any of its commits, those that passed later included. */
  failed_checks: number;
  linked_to: PullRequestLink;
  /** How it was linked to its task or feature branch, `tmb`, `commit` or `branch_name`; null when it is linked to neither. */
  link_source: string | null;
  task_id: string | null;
  task_title: string | null;
  feature_id: string | null;
  feature_name: string | null;
  milestone: string | null;
  review_decision: string | null;
  /** The merge method it merges by itself with once it may; null when auto-merge is off or not recorded. */
  auto_merge: string | null;
  head_commit: string | null;
  opened_at: string;
  /** When it merged on the remote; null when it did not, or no time is recorded. */
  merged_at: string | null;
  updated_at: string;
  /** When the remote no longer had it; null while it does. */
  remote_gone_at: string | null;
};
/** GET /api/pull-requests: `labels` and `closes`, the numbers of the issues it closes, are null while the syncer has not read them. */
export type PullRequestRow = Mirrored & { draft: boolean; labels: string[] | null; closes: number[] | null };

type Named = { id: string; title: string; state: string };
/** What only a pull request's own page reads; the list leaves it out. Each is null while not stored. */
type DescriptionAndSize = { body: string | null; additions: number | null; deletions: number | null; changed_files: number | null; commit_count: number | null };
/** A task as a pull request's page draws it: what the Tasks page lists of it, its issue, and its worker's host, model and time. */
export type PullRequestTask = Named & {
  /** Null for a task recorded before tasks had a kind. */
  kind: string | null;
  /** Its spec's intent in full; null when the spec holds none. */
  intent: string | null;
  commit_sha: string | null;
  agent_runs: number;
  tokens: { total: number | null; runs: number; notMeasured: number };
  amount: TaskAmountTotal;
  /** When it was last marked done; null when it is not done or no event tells. */
  closed_at: string | null;
  /** Its newest worker run's host and models; each null when it has no worker run or the run names none. */
  host: string | null;
  model: string | null;
  requested_model: string | null;
  /** How long its ended worker runs took together; null when none has ended. */
  work_ms: number | null;
  issue: Named;
};
/** GET /api/pull-requests/:id. */
export type PullRequestDetail = {
  pull_request: PullRequestRow & DescriptionAndSize;
  failed_checks: FailedRemoteCheck[];
  /** The issues it closes, each by its number, with the record's own issue when it holds one. */
  issues: Array<{ number: number; url: string; issue: Named | null }>;
  /** Its task, or the tasks of its feature branch. */
  tasks: PullRequestTask[];
};

const PULL_REQUEST_SQL = `
SELECT p.id, p.url, p.title, p.head_branch, p.base_branch, p.link_source, p.remote_merged_at AS merged_at, ${PULL_REQUEST_STATE_SQL} AS state, p.draft, p.author, p.checks, p.review_decision, p.auto_merge, p.head_commit, p.labels, p.closes, p.closes_read, p.remote_gone_at,
  p.task_id, t.title AS task_title, p.feature_id, f.name AS feature_name, m.title AS milestone,
  COALESCE(p.remote_created_at, p.created_at) AS opened_at, COALESCE(p.remote_updated_at, p.updated_at) AS updated_at,
  (SELECT count(*) FROM failed_checks c WHERE c.pull_request_id = p.id) AS failed_checks,
  CASE WHEN p.task_id IS NOT NULL THEN 'task' WHEN p.feature_id IS NOT NULL THEN 'feature' WHEN p.closes_read IS NOT 1 THEN 'unread' WHEN json_array_length(p.closes) > 0 THEN 'issue' ELSE 'nothing' END AS linked_to
FROM pull_requests p JOIN repos r ON r.id = p.repo_id
LEFT JOIN tasks t ON t.id = p.task_id LEFT JOIN features f ON f.id = p.feature_id LEFT JOIN milestones m ON m.id = p.milestone_id`;

type StoredRow = Mirrored & { draft: number; labels: string | null; closes: string; closes_read: number | null };

function shaped({ closes_read, ...row }: StoredRow): PullRequestRow {
  return { ...row, draft: row.draft === 1, labels: row.labels === null ? null : (JSON.parse(row.labels) as string[]), closes: closes_read === 1 ? (JSON.parse(row.closes) as number[]) : null };
}

/** Every pull request the record holds, of `repo` when it names one, oldest first. */
export const pullRequestRows = (db: Database, repo: string | null): PullRequestRow[] =>
  (db.query(`${PULL_REQUEST_SQL} WHERE ?1 IS NULL OR r.path = ?1 ORDER BY p.id`).all(repo) as StoredRow[]).map(shaped);

const CLOSED_ISSUES_SQL = `
SELECT c.value AS number, i.id, i.title, i.state FROM pull_requests p JOIN json_each(p.closes) c
LEFT JOIN issues i ON i.remote = p.remote AND i.remote_url LIKE '%/issues/' || c.value
WHERE p.id = ? ORDER BY c.value`;

export function pullRequestDetail(db: Database, store: Store, id: string, tasksOf: (taskId: string | null, featureId: string | null) => PullRequestTask[]): PullRequestDetail | null {
  const found = db.query(`${PULL_REQUEST_SQL} WHERE p.id = ?`).get(id) as StoredRow | null;
  if (found === null) return null;
  const closed = db.query(CLOSED_ISSUES_SQL).all(id) as Array<{ number: number } & (Named | Record<keyof Named, null>)>;
  return {
    pull_request: { ...shaped(found), ...(db.query("SELECT body, additions, deletions, changed_files, commit_count FROM pull_requests WHERE id = ?").get(id) as DescriptionAndSize) },
    failed_checks: failedRemoteChecks(store, { pullRequestIds: [id] }),
    issues: closed.map(({ number, ...issue }) => ({ number, url: found.url.replace(/\/pull\/\d+$/, `/issues/${number}`), issue: issue.id === null ? null : issue })),
    tasks: tasksOf(found.task_id, found.feature_id),
  };
}

/** The pull request a task shows: its own, else its feature branch's, the newest tmb linked of each; one linked by evidence only traces to the work. */
export type TaskPullRequest = { id: string; url: string; state: string; draft: boolean; of: "task" | "feature" };

/** The tasks given, each with the pull request it shows; null when neither it nor its feature branch has one. */
export function withPullRequests<T extends { id?: unknown; feature_id?: unknown }>(db: Database, tasks: readonly T[]): Array<T & { pull_request: TaskPullRequest | null }> {
  const linked = db
    .query(`SELECT p.id, p.url, ${PULL_REQUEST_STATE_SQL} AS state, p.draft, p.task_id, p.feature_id FROM pull_requests p LEFT JOIN features f ON f.id = p.feature_id WHERE p.link_source = 'tmb' ORDER BY p.id`)
    .all() as Array<{ id: string; url: string; state: string; draft: number; task_id: string | null; feature_id: string | null }>;
  const newest = new Map(linked.map(({ task_id, feature_id, draft, ...row }): [string, TaskPullRequest] => [(task_id ?? feature_id)!, { ...row, draft: draft === 1, of: task_id === null ? "feature" : "task" }]));
  return tasks.map((task) => ({ ...task, pull_request: newest.get(String(task.id)) ?? newest.get(String(task.feature_id)) ?? null }));
}

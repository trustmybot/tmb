// The Pull Requests pages' reads, and the pull request each task shows. They mirror the record's
// `pull_requests` rows, which only the syncer writes: every row is listed, tied to local work or not.
import type { Database } from "bun:sqlite";
import { type Actor, remoteEditsOfPullRequest, type ShownRemoteEdit, type Store } from "../../engine/index.ts";
import type { TaskAmountTotal } from "./amounts.ts";
import { type FailedRemoteCheck, failedRemoteChecks } from "./failed-checks.ts";
import { NUMBERED_ISSUES_SQL } from "./intents.ts";
import type { NamedSession } from "./named-sessions.ts";
import type { RanOn, RunRanOn } from "./ran-on.ts";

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
  /** How many failed checks the record holds on any of its commits, or on a merge queue's commit it was dropped with, those that passed later included. */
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
export type PullRequestRow = Mirrored & Opener & { draft: boolean; labels: string[] | null; closes: number[] | null };

/** Who made the record's row of a pull request, the session when that was a planner, and what any other agent ran on. */
type Opener = { created_by: Actor | null; author_session: NamedSession | null; author_ran_on: RanOn | null };
/** Reads the stored `created_by`. */
export type OpenerReader = (createdBy: string) => Opener;

type Named = { id: string; title: string; state: string };
/** What only a pull request's own page reads; the list leaves it out. Each is null while not stored. */
type DescriptionAndSize = { body: string | null; additions: number | null; deletions: number | null; changed_files: number | null; commit_count: number | null };
/** A task as a pull request's page draws it: what the Tasks page lists of it, its issue, and its worker's model and time. */
export type PullRequestTask = Named & RunRanOn & {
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
  /** Its newest worker run's models, as are its maker and billing; each null when it has no worker run or the run names none. */
  model: string | null;
  requested_model: string | null;
  /** How long its ended worker runs took together; null when none has ended. */
  work_ms: number | null;
  issue: Named;
};
/** What the runs behind several tasks used together, each run counted once however many of the tasks it served. */
export type TasksUsage = Pick<PullRequestTask, "tokens" | "amount">;
/** A pull request as the tasks bound to it name it; `number` is null when its url ends in none. */
export type BoundPullRequest = { id: string; number: number | null; title: string | null; state: string; url: string; draft: boolean; merged: boolean; opened_at: string; merged_at: string | null };
/** How an issue's tasks, the abandoned left out, are shared out: `here` in this pull request, the rest in `elsewhere`, oldest pull request first, or in none yet. */
export type IssueTaskShare = { issue: Named; here: number; total: number; elsewhere: Array<BoundPullRequest & { tasks: number }>; in_no_pull_request: number };
/** An issue's tasks bound to one pull request that cites it, oldest first, none when it only closes the issue; `pull_request` is null for those bound to none, and `closes_issue` says that it closes the issue. */
export type TaskGroup = { pull_request: BoundPullRequest | null; closes_issue: boolean; tasks: PullRequestTask[] };
/** GET /api/pull-requests/:id. */
export type PullRequestDetail = {
  pull_request: PullRequestRow & DescriptionAndSize;
  failed_checks: FailedRemoteCheck[];
  /** The issues it closes, each by its number, with the record's own issue when it holds one. */
  issues: Array<{ number: number; url: string; issue: Named | null }>;
  /** The tasks bound to it, of its feature branch or its own. */
  tasks: PullRequestTask[];
  tasks_usage: TasksUsage;
  /** One entry for each issue it closes that the record holds and each issue of its tasks, oldest issue first. */
  issue_tasks: IssueTaskShare[];
  /** The edits somebody else made on the remote of the user's comments on it that wait for an answer, or whose answer is not there yet. */
  remote_edits: ShownRemoteEdit[];
};

const PULL_REQUEST_SQL = `
SELECT p.id, p.url, p.title, p.head_branch, p.base_branch, p.link_source, p.remote_merged_at AS merged_at, ${PULL_REQUEST_STATE_SQL} AS state, p.draft, p.author, p.created_by, p.checks, p.review_decision, p.auto_merge, p.head_commit, p.labels, p.closes, p.closes_read, p.remote_gone_at,
  p.task_id, t.title AS task_title, p.feature_id, f.name AS feature_name, m.title AS milestone,
  COALESCE(p.remote_created_at, p.created_at) AS opened_at, COALESCE(p.remote_updated_at, p.updated_at) AS updated_at,
  (SELECT count(*) FROM failed_checks c WHERE c.pull_request_id = p.id)
    + (SELECT count(*) FROM failed_check_pull_requests tie JOIN failed_checks c ON c.id = tie.failed_check_id WHERE tie.pull_request_id = p.id AND c.ran_on = 'merge_queue') AS failed_checks,
  CASE WHEN p.task_id IS NOT NULL THEN 'task' WHEN p.feature_id IS NOT NULL THEN 'feature' WHEN p.closes_read IS NOT 1 THEN 'unread' WHEN json_array_length(p.closes) > 0 THEN 'issue' ELSE 'nothing' END AS linked_to
FROM pull_requests p JOIN repos r ON r.id = p.repo_id
LEFT JOIN tasks t ON t.id = p.task_id LEFT JOIN features f ON f.id = p.feature_id LEFT JOIN milestones m ON m.id = p.milestone_id`;

type StoredRow = Mirrored & { created_by: string; draft: number; labels: string | null; closes: string; closes_read: number | null };

const shaped = (openerOf: OpenerReader) => ({ closes_read, created_by, ...row }: StoredRow): PullRequestRow => ({
  ...row,
  ...openerOf(created_by),
  draft: row.draft === 1,
  labels: row.labels === null ? null : (JSON.parse(row.labels) as string[]),
  closes: closes_read === 1 ? (JSON.parse(row.closes) as number[]) : null,
});

/** Every pull request the record holds, of `repo` when it names one, oldest first. */
export const pullRequestRows = (db: Database, repo: string | null, openerOf: OpenerReader): PullRequestRow[] =>
  (db.query(`${PULL_REQUEST_SQL} WHERE ?1 IS NULL OR r.path = ?1 ORDER BY p.id`).all(repo) as StoredRow[]).map(shaped(openerOf));

/** Whether pull request `p` closes issue `i`, `c` being a number of its `closes`. */
const CLOSES_ISSUE_SQL = "i.remote = p.remote AND i.remote_url LIKE '%/issues/' || c.value";
const CLOSED_ISSUES_SQL = `
SELECT c.value AS number, i.id, i.title, i.state FROM pull_requests p JOIN json_each(p.closes) c
LEFT JOIN issues i ON ${CLOSES_ISSUE_SQL}
WHERE p.id = ? ORDER BY c.value`;

/** The columns of pull request `p`, with its feature branch `f`, that boundPullRequest reads. */
const BOUND_COLUMNS_SQL = `p.id, p.url, p.title, ${PULL_REQUEST_STATE_SQL} AS state, p.draft, p.remote_merged_at AS merged_at, COALESCE(p.remote_created_at, p.created_at) AS opened_at`;
type StoredBoundPullRequest = Omit<BoundPullRequest, "number" | "draft" | "merged"> & { draft: number };

const boundPullRequest = ({ id, url, title, state, draft, merged_at, opened_at }: StoredBoundPullRequest): BoundPullRequest => ({
  id,
  number: Number(/\/pull\/(\d+)$/.exec(url)?.[1] ?? Number.NaN) || null,
  title,
  state,
  url,
  draft: draft === 1,
  merged: state === "merged",
  opened_at,
  merged_at,
});

const CLOSING_PULL_REQUESTS_SQL = `
SELECT DISTINCT ${BOUND_COLUMNS_SQL} FROM issues i JOIN pull_requests p JOIN json_each(p.closes) c LEFT JOIN features f ON f.id = p.feature_id
WHERE i.id = ? AND ${CLOSES_ISSUE_SQL}`;

/** The pull requests that close the issue, by the numbers each one's own page lists, by id. */
export const closingPullRequests = (db: Database, issueId: string): Map<string, BoundPullRequest> =>
  new Map((db.query(CLOSING_PULL_REQUESTS_SQL).all(issueId) as StoredBoundPullRequest[]).map((row) => [row.id, boundPullRequest(row)]));

/** An issue a pull request is linked to; one the record does not hold is known by its number and its page on the remote. */
export type IssueOfPullRequest = { id: string; title: string } | { id: null; number: number; url: string };

const issueUrl = (pullRequestUrl: string, number: number) => pullRequestUrl.replace(/\/pull\/\d+$/, `/issues/${number}`);

const EVERY_CLOSED_ISSUE_SQL = `
WITH ${NUMBERED_ISSUES_SQL}
SELECT p.id AS pull_request_id, p.url, c.value AS number, i.id, i.title FROM pull_requests p JOIN json_each(p.closes) c
LEFT JOIN numbered n ON n.remote = p.remote AND n.number = c.value LEFT JOIN issues i ON i.id = n.id
WHERE p.closes_read = 1 ORDER BY p.id, c.value`;

/** The issues each pull request closes, by its id, of those whose closed issues have been read. */
export function closedIssuesByPullRequest(db: Database): Map<string, IssueOfPullRequest[]> {
  const rows = db.query(EVERY_CLOSED_ISSUE_SQL).all() as Array<{ pull_request_id: string; url: string; number: number; id: string | null; title: string }>;
  const issueOf = ({ id, title, number, url }: (typeof rows)[number]): IssueOfPullRequest => (id === null ? { id, number, url: issueUrl(url, number) } : { id, title });
  return new Map([...Map.groupBy(rows, (row) => row.pull_request_id)].map(([id, closed]) => [id, closed.map(issueOf)]));
}

export function pullRequestDetail(
  db: Database,
  store: Store,
  id: string,
  openerOf: OpenerReader,
  tasksOf: (pullRequest: { id: string; task_id: string | null; feature_id: string | null }, closedIssues: string[]) => Pick<PullRequestDetail, "tasks" | "tasks_usage" | "issue_tasks">,
): PullRequestDetail | null {
  const found = db.query(`${PULL_REQUEST_SQL} WHERE p.id = ?`).get(id) as StoredRow | null;
  if (found === null) return null;
  const closed = db.query(CLOSED_ISSUES_SQL).all(id) as Array<{ number: number } & (Named | Record<keyof Named, null>)>;
  return {
    pull_request: { ...shaped(openerOf)(found), ...(db.query("SELECT body, additions, deletions, changed_files, commit_count FROM pull_requests WHERE id = ?").get(id) as DescriptionAndSize) },
    failed_checks: failedRemoteChecks(store, { pullRequestIds: [id], ranOn: ["pull_request", "merge_queue"] }),
    issues: closed.map(({ number, ...issue }) => ({ number, url: issueUrl(found.url, number), issue: issue.id === null ? null : issue })),
    ...tasksOf(found, closed.flatMap((issue) => (issue.id === null ? [] : [issue.id]))),
    remote_edits: remoteEditsOfPullRequest(store, id),
  };
}

/** What the binding rule reads of a task; `closed_at` is null while it is not done. */
export type BindableTask = { id: string; feature_id: string | null; commit_sha: string | null; closed_at: string | null };
/** A pull request that can deliver a task's work; `ended_at` is null while it is open, and `commits_read` says the record holds its whole commit list. */
type DeliveringPullRequest = BoundPullRequest & { ended_at: string | null; commits_read: boolean; holds: (commit: string) => boolean };

/**
 * The one pull request a task belongs to, of `candidates`, those that can deliver its work, oldest first: one that
 * merged before an open one, and an open one before one closed without merging. Of the merged ones, and likewise of the
 * closed, it is the earliest whose commits hold the task's commit; one before it whose list cannot tell, as it was not
 * read in full, takes the task when it ended at or after the task closed, the earliest such. Of the open ones it is one
 * that holds the commit, else the newest. Null when none takes it.
 */
export function pullRequestOfTask<P extends Pick<DeliveringPullRequest, "state" | "ended_at" | "commits_read" | "holds">>(task: BindableTask, candidates: readonly P[]): P | null {
  const commit = task.commit_sha;
  const closed = task.closed_at === null ? null : Date.parse(task.closed_at);
  const holdsWork = (pullRequest: P) => commit !== null && pullRequest.holds(commit);
  const inState = (state: string) => candidates.filter((pullRequest) => pullRequest.state === state);
  const ofEnded = (ended: readonly P[]): P | undefined => {
    const holder = ended.findIndex(holdsWork);
    const byTime = (holder === -1 ? ended : ended.slice(0, holder)).find(
      ({ ended_at, commits_read }) => ended_at !== null && closed !== null && (commit === null || !commits_read) && Date.parse(ended_at) >= closed,
    );
    return byTime ?? ended[holder];
  };
  const open = inState("open");
  return ofEnded(inState("merged")) ?? open.find(holdsWork) ?? open.at(-1) ?? ofEnded(inState("closed")) ?? null;
}

/** When the feature branch `f` merged, first since the record holds its pull request `p`. */
const FEATURE_MERGED_AT_SQL = "(SELECT min(e.at) FROM events e WHERE e.record_id = f.id AND json_extract(e.data, '$.state') = 'merged' AND e.at >= p.created_at)";
const BRANCH_PULL_REQUESTS_SQL = `
SELECT ${BOUND_COLUMNS_SQL}, p.task_id, p.feature_id, p.head_commit, p.commits_cut, p.link_source, p.base_branch, r.path AS repo,
  COALESCE(f.base_branch, tf.base_branch) AS feature_base,
  COALESCE(p.remote_merged_at, p.remote_closed_at, CASE WHEN ${MERGED_ON_FEATURE_SQL} THEN ${FEATURE_MERGED_AT_SQL} END, p.updated_at) AS last_at
FROM pull_requests p JOIN repos r ON r.id = p.repo_id LEFT JOIN features f ON f.id = p.feature_id
LEFT JOIN tasks t ON t.id = p.task_id LEFT JOIN features tf ON tf.id = t.feature_id
WHERE p.task_id IN (SELECT value FROM json_each(?1)) OR p.feature_id IN (SELECT value FROM json_each(?2))`;
/** The `+` keeps SQLite from looking up each pair of commit and pull request: it reads each pull request's own commits. */
const HELD_COMMITS_SQL = "SELECT pull_request_id, commit_sha FROM pull_request_commits WHERE pull_request_id IN (SELECT value FROM json_each(?1)) AND +commit_sha IN (SELECT value FROM json_each(?2))";

type StoredBranchPullRequest = StoredBoundPullRequest & {
  task_id: string | null;
  feature_id: string | null;
  head_commit: string | null;
  commits_cut: number | null;
  link_source: string | null;
  base_branch: string | null;
  repo: string;
  /** The base of its feature branch, else of its task's; null when neither has one. */
  feature_base: string | null;
  last_at: string;
};

/** Whether a pull request can deliver the work it is linked to: tmb linked it, or it goes into the work's own base branch. Any other link by evidence only traces. */
const canDeliver = ({ link_source, base_branch, feature_base, repo }: StoredBranchPullRequest, baseOfRepo: (repo: string) => string | null): boolean =>
  link_source === "tmb" || (base_branch !== null && base_branch === (feature_base ?? baseOfRepo(repo)));

/**
 * The pull request each task given is bound to, by pullRequestOfTask over those of its feature branch that can deliver
 * it, else its own; null for a task none takes. A review of a whole branch is bound the same way, by the commit it
 * judged and its time as the time it closed. `baseOfRepo` gives a repo's base branch by its path, asked only for work
 * on no feature branch. Two reads, whatever the number of tasks.
 */
export function taskBindings(db: Database, tasks: readonly BindableTask[], baseOfRepo: (repo: string) => string | null): Map<string, BoundPullRequest | null> {
  const json = (values: Array<string | null>) => JSON.stringify([...new Set(values.filter((value) => value !== null))]);
  const linked = db.query(BRANCH_PULL_REQUESTS_SQL).all(json(tasks.map((task) => task.id)), json(tasks.map((task) => task.feature_id))) as StoredBranchPullRequest[];
  const delivering = linked.filter((row) => canDeliver(row, baseOfRepo)).sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at) || (a.id < b.id ? -1 : 1));
  const held = Map.groupBy(db.query(HELD_COMMITS_SQL).all(json(delivering.map((row) => row.id)), json(tasks.map((task) => task.commit_sha))) as Array<{ pull_request_id: string; commit_sha: string }>, (row) => row.pull_request_id);
  const ofWork = new Map<string, DeliveringPullRequest[]>();
  for (const row of delivering) {
    const { task_id, feature_id, head_commit, commits_cut, last_at } = row;
    const commits = new Set((held.get(row.id) ?? []).map((commit) => commit.commit_sha));
    const pullRequest: DeliveringPullRequest = {
      ...boundPullRequest(row),
      ended_at: row.state === "open" ? null : last_at,
      commits_read: commits_cut === 0,
      holds: (commit) => commit === head_commit || commits.has(commit),
    };
    for (const work of [task_id, feature_id]) if (work !== null) ofWork.set(work, [...(ofWork.get(work) ?? []), pullRequest]);
  }
  return new Map(
    tasks.map((task) => {
      const bound = pullRequestOfTask(task, ofWork.get(task.feature_id ?? "") ?? ofWork.get(task.id) ?? []);
      if (bound === null) return [task.id, null];
      const { ended_at, commits_read, holds, ...pullRequest } = bound;
      return [task.id, pullRequest];
    }),
  );
}

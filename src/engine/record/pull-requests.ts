// The pull request of a feature branch or a task is a `pull_requests` row linked to it, not an
// address it keeps (trustmybot/tmb#405). The syncer makes and links the row, and finds one an older
// tmb made when it opened the pull request by its address, which is unique.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";
import { type AttributionRow, authorField } from "./issues.ts";
import { flagOf, type Given, given, jsonOf } from "./remote-fields.ts";
import { PROJECT_FOLDER_PATH } from "./repos.ts";
import { type LinkedTask, PullRequestTaskRepository } from "./pull-request-tasks.ts";
import { type FirstRelease, ReleaseRepository } from "./releases.ts";
import type { PullRequestLinkSource, PullRequestState } from "./values.ts";

/** Who opened the pull request: one feature branch or one task, and the repo it was cut in. */
export type PullRequestOpener = { featureId: string; taskId?: undefined; repoId: string } | { taskId: string; featureId?: undefined; repoId: string };

/** The address of a pull request: host/owner/name, as a `remotes` row names its remote. */
const PULL_REQUEST_URL = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/\d+/;

/**
 * The SQL expression for the address of the pull request linked to the row of `table` under
 * `alias`, NULL when none is: the newest row tmb linked, so a pull request opened after one that closed
 * is the one read. One linked by evidence only traces to the work, and never delivers it.
 */
export function linkedPullRequestUrl(table: "features" | "tasks", alias: string = table): string {
  const column = table === "features" ? "feature_id" : "task_id";
  return `(SELECT pull_requests.url FROM pull_requests WHERE pull_requests.${column} = ${alias}.id AND pull_requests.link_source = 'tmb' ORDER BY pull_requests.id DESC LIMIT 1)`;
}

/**
 * The SQL condition, 1 or 0, that the `pull_requests` row under `alias` is tmb's own work: tmb linked it as the one that
 * delivers its work, and an agent recorded it as it opened it, whoever its author is. The author judges any other that
 * names one; one that tmb linked and that names none is tmb's own. The one place this rule stands: code asks
 * `MirrorRepository.isOwnPullRequest`.
 */
export const ownPullRequest = (alias: string = "pull_requests"): string =>
  `(${alias}.link_source IS 'tmb' AND (${alias}.author IS NULL OR json_extract(${alias}.created_by, '$.kind') IS 'agent'))`;

/** The `remotes` row of the remote repository the pull request is on, when the record holds one. */
function remoteOfUrl(log: EventLog, url: string): string | null {
  const found = PULL_REQUEST_URL.exec(url.trim());
  if (found === null) return null;
  const row = log.db.query("SELECT id FROM remotes WHERE lower(url) = lower(?) ORDER BY id LIMIT 1").get(`${found[1]}/${found[2]}/${found[3]}`) as { id: string } | null;
  return row?.id ?? null;
}

/**
 * Records the pull request of a feature branch or a task at `url`: makes its row, or, when the
 * record holds one at that address, links it to that work and marks it open. Its author is NULL
 * until the syncer reads it, as nothing asks the remote who is signed in. On a fork, `headRemote` names origin, the repository
 * its branch is in, as host/owner/name: the text the syncer keeps in head_remote (trustmybot/tmb#411).
 */
export function recordOpenedPullRequest(log: EventLog, actor: Actor, opener: PullRequestOpener, url: string, headCommit: string | null, headRemote: string | null = null): string {
  const link = { feature_id: opener.featureId ?? null, task_id: opener.taskId ?? null, link_source: "tmb" satisfies PullRequestLinkSource };
  const held = log.db.query("SELECT id, feature_id, task_id, link_source, state, head_commit, head_remote FROM pull_requests WHERE url = ?").get(url) as {
    id: string;
    feature_id: string | null;
    task_id: string | null;
    link_source: PullRequestLinkSource | null;
    state: string;
    head_commit: string | null;
    head_remote: string | null;
  } | null;
  if (held === null) {
    return log.create(actor, "pull_request", {
      url,
      repo_id: opener.repoId,
      ...link,
      author: null,
      state: "open",
      head_commit: headCommit,
      remote: remoteOfUrl(log, url),
      ...(headRemote === null ? {} : { head_remote: headRemote }),
    });
  }
  // Only what changes, so a second record of the same pull request writes no event.
  const changes: Record<string, unknown> = {};
  if (held.feature_id !== link.feature_id || held.task_id !== link.task_id || held.link_source !== link.link_source) Object.assign(changes, link);
  if (held.state !== "open") changes.state = "open";
  if (headCommit !== null && held.head_commit !== headCommit) changes.head_commit = headCommit;
  if (headRemote !== null && held.head_remote?.toLowerCase() !== headRemote.toLowerCase()) changes.head_remote = headRemote;
  if (Object.keys(changes).length > 0) log.update(actor, "pull_request", held.id, changes);
  return held.id;
}

/** A pull request as the record reads it; a field the remote gave nothing for, or the syncer has not read, is left out. */
export type PullRequest = {
  id: string;
  url: string;
  state: PullRequestState;
  draft: boolean;
  /** As a comment's `author`. */
  author?: string;
  /** The remote account that opened it: left out on one of tmb's own work, null on any other whose account the remote did not name. */
  remoteAuthor?: string | null;
  /** How its link to a feature branch or a task was made; left out with no link. */
  linkSource?: PullRequestLinkSource;
  /** Each task it is linked to and how: `tmb` on one it delivers, `commit` on one whose commit it holds; left out with none. */
  linkedTasks?: LinkedTask[];
  /** The first release or tag that holds its merge commit; left out when it is not merged or the record cannot tell. */
  firstRelease?: FirstRelease;
} & Given<{
  title: string | null;
  body: string | null;
  baseBranch: string | null;
  headBranch: string | null;
  /** That account's role there. */
  authorAssociation: string | null;
  requestedReviewers: string[] | null;
  requestedTeams: string[] | null;
  reviewDecision: string | null;
  checks: string | null;
  remoteClosedAt: string | null;
  remoteMergedAt: string | null;
  mergeCommit: string | null;
  /** How it merges by itself once it may, such as squash. */
  autoMerge: string | null;
  locked: boolean | null;
  lockReason: string | null;
  commits: number | null;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  /** Whether it can merge and how it stood when the syncer last asked, which may no longer hold. */
  mergeAsLastRead: Given<{ mergeable: string | null; state: string | null }> | null;
  inMergeQueue: boolean | null;
  mergeQueuePosition: number | null;
  reactions: Record<string, number> | null;
  remoteGoneAt: string | null;
  /** What of it the syncer did not read, in words. */
  notRead: string[] | null;
}>;

/** Said of a pull request with more reviews, or more review threads, than the syncer reads. */
const REVIEWS_CUT = "It has more reviews than the syncer reads: only the newest are in the record, and the older ones are at its url.";
const THREADS_CUT = "It has more review threads or replies than the syncer reads: a review comment with no threadResolved may be in a resolved or outdated thread, which its url shows.";
/** Said of a pull request with more commits than the syncer reads. */
const COMMITS_CUT = "It has more commits than the syncer reads: only the first 100 are in the record, oldest first, and the newer ones are at its url.";

type PullRequestRow = AttributionRow & { ours: number; id: string; url: string; state: PullRequestState; link_source: PullRequestLinkSource | null } & Record<
    "title" | "body" | "base_branch" | "head_branch" | "author" | "author_association" | "requested_reviewers" | "requested_teams" | "review_decision" | "checks" | "remote_closed_at" | "remote_merged_at" | "merge_commit" | "auto_merge" | "lock_reason" | "mergeable" | "merge_state" | "reactions" | "remote_gone_at",
    string | null
  > &
  Record<"draft" | "locked" | "commit_count" | "additions" | "deletions" | "changed_files" | "in_merge_queue" | "merge_queue_position" | "reviews_cut" | "review_threads_cut" | "commits_cut", number | null>;

/**
 * The pull requests of an issue, the newest first: those of its tasks and their feature branches, and
 * those that close it by its number on the same remote. With sync off, a merge tmb finds itself is
 * written on the feature branch alone, so its newest pull request then reads as merged too.
 */
export function pullRequestsOfIssue(log: EventLog, issueId: string): PullRequest[] {
  const rows = log.db
    .query(
      `SELECT p.*, ${ownPullRequest("p")} AS ours,
        CASE WHEN p.state = 'open' AND f.state = 'merged' AND p.id = (SELECT max(n.id) FROM pull_requests n WHERE n.feature_id = f.id AND n.link_source = 'tmb') THEN 'merged' ELSE p.state END AS state
      FROM pull_requests p
      JOIN issues i ON i.id = ?
      LEFT JOIN features f ON f.id = p.feature_id
      WHERE p.task_id IN (SELECT t.id FROM tasks t WHERE t.issue_id = i.id)
        OR p.feature_id IN (SELECT t.feature_id FROM tasks t WHERE t.issue_id = i.id)
        OR (p.remote = i.remote AND EXISTS (SELECT 1 FROM json_each(p.closes) c WHERE i.remote_url LIKE '%/issues/' || c.value))
      ORDER BY coalesce(p.remote_created_at, p.created_at) DESC, p.id DESC`,
    )
    .all(issueId) as PullRequestRow[];
  return rows.map((row) => readPullRequest(log, row));
}

/** One pull request by its id, tied to an issue or not, as `pullRequestsOfIssue` reads each; null when the record holds none. */
export function pullRequestById(log: EventLog, id: string): PullRequest | null {
  const row = log.db
    .query(
      `SELECT p.*, ${ownPullRequest("p")} AS ours,
        CASE WHEN p.state = 'open' AND f.state = 'merged' AND p.id = (SELECT max(n.id) FROM pull_requests n WHERE n.feature_id = f.id AND n.link_source = 'tmb') THEN 'merged' ELSE p.state END AS state
      FROM pull_requests p LEFT JOIN features f ON f.id = p.feature_id WHERE p.id = ?`,
    )
    .get(id) as PullRequestRow | null;
  return row === null ? null : readPullRequest(log, row);
}

/** The reference a person reads for a pull request at this address, owner/repo#N; null for an address of another shape. */
export function pullRequestRefOf(url: string): string | null {
  const found = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull\/(\d+)$/.exec(url.trim());
  return found ? `${found[1]}/${found[2]}#${found[3]}` : null;
}

/** The row as a read gives it, with the tasks it is linked to and the first release that holds its merge. */
function readPullRequest(log: EventLog, row: PullRequestRow): PullRequest {
  const linkedTasks = new PullRequestTaskRepository(log).list(row.id);
  const firstRelease = new ReleaseRepository(log).firstOf(row.id);
  return { ...toPullRequest(row), ...(linkedTasks.length === 0 ? {} : { linkedTasks }), ...(firstRelease === null ? {} : { firstRelease }) };
}

function toPullRequest(row: PullRequestRow): PullRequest {
  // Text the syncer read on a pull request that is not tmb's own work is someone else's, whoever wrote it.
  const isOthers = row.ours !== 1 && (row.author !== null || row.title !== null || row.body !== null);
  return {
    id: row.id,
    url: row.url,
    state: row.state,
    draft: row.draft === 1,
    ...authorField(row),
    ...(isOthers ? { remoteAuthor: row.author } : {}),
    ...(row.link_source === null ? {} : { linkSource: row.link_source }),
    ...given({
      title: row.title,
      body: row.body,
      baseBranch: row.base_branch,
      headBranch: row.head_branch,
      authorAssociation: row.author_association,
      requestedReviewers: jsonOf<string[]>(row.requested_reviewers),
      requestedTeams: jsonOf<string[]>(row.requested_teams),
      reviewDecision: row.review_decision,
      checks: row.checks,
      remoteClosedAt: row.remote_closed_at,
      remoteMergedAt: row.remote_merged_at,
      mergeCommit: row.merge_commit,
      autoMerge: row.auto_merge,
      locked: flagOf(row.locked),
      lockReason: row.lock_reason,
      commits: row.commit_count,
      additions: row.additions,
      deletions: row.deletions,
      changedFiles: row.changed_files,
      mergeAsLastRead: given({ mergeable: row.mergeable, state: row.merge_state }),
      inMergeQueue: flagOf(row.in_merge_queue),
      mergeQueuePosition: row.merge_queue_position,
      reactions: jsonOf<Record<string, number>>(row.reactions),
      remoteGoneAt: row.remote_gone_at,
      notRead: [...(row.reviews_cut === 1 ? [REVIEWS_CUT] : []), ...(row.review_threads_cut === 1 ? [THREADS_CUT] : []), ...(row.commits_cut === 1 ? [COMMITS_CUT] : [])],
    }),
  };
}

/** A merged pull request whose head commit holds no passing review and no waiver in the record. */
export type UngatedPullRequest = {
  id: string;
  url: string;
  headCommit: string;
  /** Its repo as tools name it: the workspace name, or null for the project folder. */
  repo: string | null;
  /**
   * The branch it merged into: what the syncer recorded when it came in, else the base of the
   * feature branch that opened it, directly or through its task. Null when the record holds none,
   * as for a row an older tmb made for a truest task, which always targets the repo's base.
   */
  baseBranch: string | null;
};

/**
 * Every pull request the record holds as merged whose head commit no passing review and no waiver
 * names (trustmybot/tmb#70), oldest first: a review gate that was skipped. Read from the
 * `pull_requests`, `reviews` and `waivers` rows alone; which base it merged into is the caller's to
 * compare. A row with no head commit is left out, as nothing tells whether its head was reviewed.
 */
export function ungatedMergedPullRequests(log: EventLog): UngatedPullRequest[] {
  return log.db
    .query(
      `SELECT pr.id, pr.url, pr.head_commit AS headCommit, nullif(repos.path, '${PROJECT_FOLDER_PATH}') AS repo,
        coalesce(
          (SELECT json_extract(events.data, '$.base_branch') FROM events
            WHERE events.record_id = pr.id AND json_extract(events.data, '$.base_branch') IS NOT NULL ORDER BY events.id DESC LIMIT 1),
          (SELECT features.base_branch FROM features WHERE features.id = pr.feature_id AND pr.link_source = 'tmb'),
          (SELECT features.base_branch FROM tasks JOIN features ON features.id = tasks.feature_id WHERE tasks.id = pr.task_id AND pr.link_source = 'tmb')
        ) AS baseBranch
      FROM pull_requests pr JOIN repos ON repos.id = pr.repo_id
      WHERE pr.state = 'merged' AND pr.head_commit IS NOT NULL AND trim(pr.head_commit) <> ''
        AND NOT EXISTS (SELECT 1 FROM reviews WHERE reviews.commit_sha = pr.head_commit AND reviews.verdict = 'pass')
        AND NOT EXISTS (SELECT 1 FROM waivers WHERE waivers.commit_sha = pr.head_commit)
      ORDER BY pr.id`,
    )
    .all() as UngatedPullRequest[];
}

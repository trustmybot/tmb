// The pull request a feature branch or a task opened is a `pull_requests` row linked to it, not an
// address it keeps (trustmybot/tmb#405). tmb makes the row when it opens the pull request; the
// syncer later finds it by its address, which is unique, and fills in what the remote says.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";
import { PROJECT_FOLDER_PATH } from "./repos.ts";

/** Who opened the pull request: one feature branch or one task, and the repo it was cut in. */
export type PullRequestOpener = { featureId: string; taskId?: undefined; repoId: string } | { taskId: string; featureId?: undefined; repoId: string };

/** The address of a pull request: host/owner/name, as a `remotes` row names its remote. */
const PULL_REQUEST_URL = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/\d+/;

/**
 * The SQL expression for the address of the pull request linked to the row of `table` under
 * `alias`, NULL when none is: the newest linked row, so a pull request opened after one that closed
 * is the one read.
 */
export function linkedPullRequestUrl(table: "features" | "tasks", alias: string = table): string {
  const column = table === "features" ? "feature_id" : "task_id";
  return `(SELECT pull_requests.url FROM pull_requests WHERE pull_requests.${column} = ${alias}.id ORDER BY pull_requests.id DESC LIMIT 1)`;
}

/** The `remotes` row of the remote repository the pull request is on, when the record holds one. */
function remoteOfUrl(log: EventLog, url: string): string | null {
  const found = PULL_REQUEST_URL.exec(url.trim());
  if (found === null) return null;
  const row = log.db.query("SELECT id FROM remotes WHERE lower(url) = lower(?) ORDER BY id LIMIT 1").get(`${found[1]}/${found[2]}/${found[3]}`) as { id: string } | null;
  return row?.id ?? null;
}

/**
 * Records the pull request tmb opened for a feature branch or a task: makes its row, or, when the
 * record holds one at that address, links it to the opener and marks it open. Its author is NULL:
 * the feature branch or task says who opened it. On a fork, `headRemote` names origin, the repository
 * its branch is in, as host/owner/name: the text the syncer keeps in head_remote (trustmybot/tmb#411).
 */
export function recordOpenedPullRequest(log: EventLog, actor: Actor, opener: PullRequestOpener, url: string, headCommit: string | null, headRemote: string | null = null): string {
  const link = { feature_id: opener.featureId ?? null, task_id: opener.taskId ?? null };
  const held = log.db.query("SELECT id, feature_id, task_id, state, head_commit, head_remote FROM pull_requests WHERE url = ?").get(url) as {
    id: string;
    feature_id: string | null;
    task_id: string | null;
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
  if (held.feature_id !== link.feature_id || held.task_id !== link.task_id) Object.assign(changes, link);
  if (held.state !== "open") changes.state = "open";
  if (headCommit !== null && held.head_commit !== headCommit) changes.head_commit = headCommit;
  if (headRemote !== null && held.head_remote?.toLowerCase() !== headRemote.toLowerCase()) changes.head_remote = headRemote;
  if (Object.keys(changes).length > 0) log.update(actor, "pull_request", held.id, changes);
  return held.id;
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
   * as for a pull request tmb opened for a truest task, which always targets the repo's base.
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
          (SELECT features.base_branch FROM features WHERE features.id = pr.feature_id),
          (SELECT features.base_branch FROM tasks JOIN features ON features.id = tasks.feature_id WHERE tasks.id = pr.task_id)
        ) AS baseBranch
      FROM pull_requests pr JOIN repos ON repos.id = pr.repo_id
      WHERE pr.state = 'merged' AND pr.head_commit IS NOT NULL AND trim(pr.head_commit) <> ''
        AND NOT EXISTS (SELECT 1 FROM reviews WHERE reviews.commit_sha = pr.head_commit AND reviews.verdict = 'pass')
        AND NOT EXISTS (SELECT 1 FROM waivers WHERE waivers.commit_sha = pr.head_commit)
      ORDER BY pr.id`,
    )
    .all() as UngatedPullRequest[];
}

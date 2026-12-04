// The pull request a feature branch or a task opened is a `pull_requests` row linked to it, not an
// address it keeps (trustmybot/tmb#405). tmb makes the row when it opens the pull request; the
// syncer later finds it by its address, which is unique, and fills in what the remote says.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";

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
  return found === null ? null : remoteRowOf(log, `${found[1]}/${found[2]}/${found[3]}`);
}

/** The `remotes` row of the repository named host/owner/name, case ignored, when the record holds one. */
function remoteRowOf(log: EventLog, repository: string): string | null {
  const row = log.db.query("SELECT id FROM remotes WHERE lower(url) = lower(?) ORDER BY id LIMIT 1").get(repository) as { id: string } | null;
  return row?.id ?? null;
}

/**
 * Records the pull request tmb opened for a feature branch or a task: makes its row, or, when the
 * record holds one at that address, links it to the opener and marks it open. Its author is NULL:
 * the feature branch or task says who opened it. On a fork, `headRepository` (host/owner/name) is
 * origin's, and its `remotes` row, when the record holds one, is the row's head_remote (trustmybot/tmb#411).
 */
export function recordOpenedPullRequest(log: EventLog, actor: Actor, opener: PullRequestOpener, url: string, headCommit: string | null, headRepository: string | null = null): string {
  const headRemote = headRepository === null ? null : remoteRowOf(log, headRepository);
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
  if (headRemote !== null && held.head_remote !== headRemote) changes.head_remote = headRemote;
  if (Object.keys(changes).length > 0) log.update(actor, "pull_request", held.id, changes);
  return held.id;
}

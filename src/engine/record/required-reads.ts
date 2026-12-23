// What the record holds of what a repo may require of an issue or a pull request, beyond the row itself.
import type { EventLog } from "./event-log.ts";
import { PROJECT_FOLDER_PATH } from "./repos.ts";

/** A repo as the settings name it: its workspace name, null for the project folder or a repo the record does not hold. */
export function repoNameById(log: EventLog, repoId: string): string | null {
  const row = log.db.query("SELECT path FROM repos WHERE id = ?").get(repoId) as { path: string } | null;
  return row === null || row.path === PROJECT_FOLDER_PATH ? null : row.path;
}

/** An open pull request, with the title it came in with; a title is null on one an older tmb opened. */
export type OpenPullRequest = { id: string; title: string | null };

/** Every pull request the record holds as open and not gone from the remote. */
export function openPullRequests(log: EventLog): OpenPullRequest[] {
  return log.db
    .query(
      `SELECT pr.id,
        (SELECT json_extract(events.data, '$.title') FROM events WHERE events.record_id = pr.id AND json_extract(events.data, '$.title') IS NOT NULL ORDER BY events.id DESC LIMIT 1) AS title
      FROM pull_requests pr WHERE pr.state = 'open' AND pr.remote_gone_at IS NULL`,
    )
    .all() as OpenPullRequest[];
}

/** Whether the syncer still owes the batched ask for this item, so its links or closing issues are not read yet. */
export function detailsPending(log: EventLog, remoteId: string): boolean {
  return (
    log.db
      .query(
        `SELECT 1 FROM sync_state, json_each(CASE WHEN json_valid(sync_state.resume) THEN sync_state.resume ELSE '[]' END) AS missed
        WHERE sync_state.list = 'details' AND json_extract(missed.value, '$.remoteId') = ? AND json_extract(missed.value, '$.details') IS NOT 0 LIMIT 1`,
      )
      .get(remoteId) !== null
  );
}

/**
 * Whether an issue has development: a task of it is done, or a pull request of its repo that is not
 * closed unmerged closes its number on the remote. `number` is null for a local issue.
 */
export function hasDevelopment(log: EventLog, issueId: string, repoId: string, number: number | null): boolean {
  if (log.db.query("SELECT 1 FROM tasks WHERE issue_id = ? AND state = 'done' LIMIT 1").get(issueId) !== null) return true;
  if (number === null) return false;
  return (
    log.db
      .query("SELECT 1 FROM pull_requests, json_each(pull_requests.closes) AS closed WHERE pull_requests.repo_id = ? AND pull_requests.state <> 'closed' AND closed.value = ? LIMIT 1")
      .get(repoId, number) !== null
  );
}

// Schema version 60: the word search finds a pull request review by its body. The fold writes a `search`
// row for each review from this version on, and a rebuild from the events does the same; this step writes
// the row of each review the record already holds, from its `pull_request_reviews` row: a local write, with
// no request to the remote. A review names no issue in the index: the search reads which issue its pull
// request is on. No projection row changes, so no event is written. Nothing here reads today's projection
// code or lists, so a later change to either never changes this step.
import type { Database } from "bun:sqlite";

/** Writes a `search` row for each pull request review held, in the order the reviews were made. */
export function upgradeReviewSearch(db: Database): void {
  db.run("INSERT INTO search (record_kind, record_id, issue_id, title, body) SELECT 'pull_request_review', id, NULL, '', coalesce(body, '') FROM pull_request_reviews ORDER BY id;");
}

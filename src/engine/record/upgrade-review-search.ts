// Schema version 62: the word search finds a pull request review by its body. The fold writes a `search`
// row for each review from this version on, and a rebuild from the events does the same; this step writes
// the row of each review the record already holds, from its `pull_request_reviews` row: a local write, with
// no request to the remote. A review names no issue in the index: the search reads which issue its pull
// request is on. No projection row changes, so no event is written. Nothing here reads today's projection
// code or lists, so a later change to either never changes this step. It takes out the rows of reviews first, so
// running it again leaves one row per review, and a review gone from the remote gets none, as in the fold.
import type { Database } from "bun:sqlite";

/** Writes the one `search` row of each pull request review held and not gone from the remote, in the order the reviews were made. */
export function upgradeReviewSearch(db: Database): void {
  db.run("DELETE FROM search WHERE record_kind = 'pull_request_review';");
  db.run("INSERT INTO search (record_kind, record_id, issue_id, title, body) SELECT 'pull_request_review', id, NULL, '', coalesce(body, '') FROM pull_request_reviews WHERE remote_gone_at IS NULL ORDER BY id;");
}

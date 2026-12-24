// The reviews of pull requests on the remote: one row per review, written by the syncer and never removed.
// A review by tmb's own reviewer is a `reviews` row and never one of these.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";

/** One review of a pull request, as the remote gives it. */
export type RemoteReview = {
  /** The remote's own id for it. */
  remoteId: string;
  /** The remote's word for its verdict, in lowercase, such as `approved` or `changes_requested`. */
  state: string;
  body: string;
  /** The remote account that wrote it, and that account's role there; null when the remote names none. */
  author: string | null;
  authorAssociation: string | null;
  /** The commit it was made on. */
  commit: string | null;
  /** When it was submitted; null while it is pending. */
  submittedAt: string | null;
  url: string | null;
};

type ReviewRow = Record<string, string | null> & { id: string; remote_id: string };

export class PullRequestReviewRepository {
  constructor(private readonly log: EventLog) {}

  /**
   * Keeps a pull request's reviews as the remote gives them: a new one is a row, made as `authored` says for
   * its author, and a held one takes only what changed, by one event of `actor`. When `complete`, a held one
   * the remote no longer gives is marked gone. Returns how many rows it made and how many it changed.
   */
  recordReviews(actor: Actor, pullRequestId: string, reviews: readonly RemoteReview[], complete: boolean, authored: (author: string | null) => Actor): { created: number; updated: number } {
    return this.log.transaction(() => {
      const count = { created: 0, updated: 0 };
      for (const review of reviews) {
        const next: Record<string, string | null> = {
          state: review.state,
          body: review.body,
          remote_author: review.author,
          author_association: review.authorAssociation,
          commit_sha: review.commit,
          submitted_at: review.submittedAt,
          url: review.url,
          remote_gone_at: null,
        };
        const held = this.log.db.query("SELECT * FROM pull_request_reviews WHERE remote_id = ?").get(review.remoteId) as ReviewRow | null;
        if (held === null) {
          this.log.create(authored(review.author), "pull_request_review", { pull_request_id: pullRequestId, remote_id: review.remoteId, ...next });
          count.created += 1;
          continue;
        }
        const changed = Object.fromEntries(Object.entries(next).filter(([column, value]) => held[column] !== value));
        if (Object.keys(changed).length === 0) continue;
        this.log.update(actor, "pull_request_review", held.id, changed);
        count.updated += 1;
      }
      if (!complete) return count;
      const given = new Set(reviews.map((review) => review.remoteId));
      const present = this.log.db.query("SELECT id, remote_id FROM pull_request_reviews WHERE pull_request_id = ? AND remote_gone_at IS NULL ORDER BY id").all(pullRequestId) as ReviewRow[];
      for (const row of present.filter((each) => !given.has(each.remote_id))) {
        this.log.update(actor, "pull_request_review", row.id, { remote_gone_at: this.log.now() });
        count.updated += 1;
      }
      return count;
    });
  }
}

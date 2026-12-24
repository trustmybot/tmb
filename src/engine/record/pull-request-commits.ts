// The commits of pull requests on the remote: the ids of each one's commits in the remote's order, oldest first, written by
// the syncer as one list. A pull request's `commits_cut` says whether the remote has more, and is NULL until the list was read.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";

export class PullRequestCommitRepository {
  constructor(private readonly log: EventLog) {}

  /** The ids of a pull request's commits, oldest first; none when the list is empty or was never read. */
  list(pullRequestId: string): string[] {
    const rows = this.log.db.query("SELECT commit_sha FROM pull_request_commits WHERE pull_request_id = ? ORDER BY position").all(pullRequestId) as { commit_sha: string }[];
    return rows.map((row) => row.commit_sha);
  }

  /** Puts `commits` in the place of the list held, by one event; `cut` says the remote has more. Returns false, and writes nothing, when the record holds just that. */
  recordCommits(actor: Actor, pullRequestId: string, commits: readonly string[], cut: boolean): boolean {
    return this.log.transaction(() => {
      const held = this.log.db.query("SELECT commits_cut FROM pull_requests WHERE id = ?").get(pullRequestId) as { commits_cut: number | null } | null;
      if (held?.commits_cut === Number(cut) && JSON.stringify(this.list(pullRequestId)) === JSON.stringify(commits)) return false;
      this.log.update(actor, "pull_request", pullRequestId, { commits, commits_cut: cut });
      return true;
    });
  }
}

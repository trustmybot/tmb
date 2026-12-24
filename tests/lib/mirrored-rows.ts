// Rows as the syncer mirrors them from a remote, written by hand: no remote and no sync.
import type { RemoteReview, Store } from "../../src/engine/record/index.ts";

const SYNCER = { kind: "tmb", source: "syncer" } as const;

/** One mirrored issue, pull request or comment of `remote`, and its record id. An issue and a pull request are of the project's own repo. */
export function mirrorRow(store: Store, remote: string, kind: "issue" | "pull_request" | "comment", remoteId: string, data: Record<string, unknown>): string {
  return store.mirror.createMirrored(SYNCER, kind, { ...(kind === "comment" ? { kind } : { repo_id: store.mirror.repoId(SYNCER, ".") }), remote, remote_id: remoteId, ...data });
}

/** One review of a pull request as the syncer read it: an approval by the member ann with no text, unless `given` says otherwise. */
export function mirrorReview(store: Store, pullRequestId: string, given: Partial<RemoteReview>): void {
  store.pullRequestReviews.recordReviews(SYNCER, pullRequestId, [{ remoteId: "R1", state: "approved", body: "", author: "ann", authorAssociation: "MEMBER", commit: null, submittedAt: null, url: null, ...given }], false, () => SYNCER);
}

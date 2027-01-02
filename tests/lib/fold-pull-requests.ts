// Pull requests brought into a record by the syncer's own fold, so that it links each to its work: no remote and no sync.
import type { Store } from "../../src/engine/record/index.ts";
import { Folder, type RemoteDetails } from "../../src/syncer/index.ts";
import { changes, REMOTE } from "./sync-fixtures.ts";

/** A merged pull request as a fold takes it, with its whole commit list, or `null` for one whose list was not read. */
export type FoldedPull = { number: number; headCommit: string; headBranch?: string; baseBranch: string; mergedAt: string; commits: string[] | null };

/** Folds the pull requests into the record's own repo, as one read of the remote does. */
export function foldPullRequests(store: Store, ...pulls: readonly FoldedPull[]): void {
  const pullRequests = pulls.map(({ number, headCommit, headBranch, baseBranch, mergedAt }) => ({
    ...changes().pullRequests[0]!,
    remoteId: `P${number}`,
    number,
    url: `https://${REMOTE}/pull/${number}`,
    state: "merged" as const,
    mergedAt,
    headCommit,
    headBranch: headBranch ?? `by-hand-${number}`,
    baseBranch,
  }));
  const details = pulls.flatMap(({ number, commits }): [string, RemoteDetails][] => (commits === null ? [] : [[`P${number}`, { remoteId: `P${number}`, closedBy: null, commits: { items: commits, cut: false } }]]));
  new Folder(store, ".").fold({ issues: [], comments: [], milestones: [], pullRequests }, new Map(details));
}

// The failed checks of a merge queue's combined commit, which no pull request and no branch holds: the queue drops the pull requests of a
// commit that fails. The batched ask says when a pull request was dropped and with which commit, and the checks of a red one are read by
// the reads of failed-checks.ts and tied to every pull request dropped with it. Once one of those merges, the commit it merged as says how the failure ended.
import { emptySyncRow, type FailedCheck, type MirroredRow, type NewFailedCheck, type Store, type SyncRow } from "../engine/index.ts";
import { type CommitChecks, type CommitsWanted, commitTurns, endOfAsk, isSameCheck, isWaitedFor, lackedFieldsOf, readCommitChecks, stillBehind, waitLasts } from "./failed-checks.ts";
import { syncerActor } from "./fold.ts";
import { FAILED_CONCLUSIONS, isPendingResult, type Repo, remoteName } from "./github.ts";
import type { Refusal } from "./reader.ts";
import type { Ask } from "./transport.ts";
import type { QueueDrop, RemoteDetails } from "./types.ts";

/** The sync_state row of the merge queue's failed checks: the drops known in `resume`, when a poll first looked for them in `fullPassAt`, and the last error and wait. */
export const QUEUE_FAILURES_ROW = "failed_checks_queue";
/** How many drops the row keeps, those seen last first: more than one batched ask brings. */
export const QUEUE_DROPS_KEPT = 500;
/** The most merge commits one run reads, one request each. */
export const QUEUE_MERGES_MAX = 5;

/** The places of a poll's batched ask kept for the open pull requests that passed, while there are as many: the others read again never take them. */
export const PASSED_PLACES_KEPT = 20;

/** One pull request dropped with one of the queue's commits; `isRead` once that commit was read with no check still running, or was given up. */
type Drop = Omit<QueueDrop, "reason"> & { pullRequest: string; isRead: boolean };
type QueueState = {
  drops: Drop[];
  /** The commits whose read failed, the longest ago first. */
  behind: string[];
  /** The commits that merged and were read to their end, by the record id of the failure they were read for. */
  merges: Record<string, string[]>;
  /** The record id of the last passed pull request read again, where the next poll goes on; a row without it starts from the first. */
  turn?: string;
};

const rowOf = (store: Store, remote: string): SyncRow | undefined => store.mirror.syncRows(remote).find((row) => row.list === QUEUE_FAILURES_ROW);

function heldState(row: SyncRow | undefined): QueueState {
  try {
    const state = JSON.parse(row?.resume ?? "null") as QueueState | null;
    if (state !== null) return state;
  } catch {
    // Read as a queue not read before.
  }
  return { drops: [], behind: [], merges: {} };
}

/**
 * The open pull requests whose checks all passed, in turn. A queue that drops one changes neither its checks nor when it was last updated, so only
 * asking again tells of the drop.
 */
export const passedToReadAgain = (store: Store, remote: string): string[] => store.mirror.openPullRequestsPassed(remote, heldState(rowOf(store, remote)).turn);

const isRed = (checks: string | null): boolean => (FAILED_CONCLUSIONS as readonly string[]).includes(checks ?? "");

/** The drops these details tell of, each pull request held; one the queue merged was not dropped. */
function dropsIn(store: Store, details: ReadonlyMap<string, RemoteDetails>): Drop[] {
  return [...details].flatMap(([pullRequest, { queueDrops = [] }]) =>
    queueDrops.length === 0 || store.mirror.findMirrored("pull_request", pullRequest) === null ? [] : queueDrops.filter(({ reason }) => reason !== "merged").map(({ reason: _, ...drop }) => ({ ...drop, pullRequest, isRead: false })),
  );
}

/** The pull requests dropped with a commit, and those dropped with a commit it was built on, which it tested too. */
function droppedWith(commit: string, drops: readonly Drop[]): string[] {
  const line = [commit];
  for (const each of line) for (const drop of drops) if (drop.commit === each) line.push(...drop.parents.filter((parent) => !line.includes(parent)));
  return [...new Set(drops.filter((drop) => line.includes(drop.commit)).map(({ pullRequest }) => pullRequest))];
}

/**
 * Keeps the drops these details tell of, reads the failures of each red commit among them until none of its checks still runs, for a day at
 * most, and the ends of those whose pull request merged. A poll also reads what an earlier run left; a listener's event only what concerns
 * its own pull request. A failed ask is kept on the row and never thrown. The first poll makes the row, so a failure from before it is
 * recorded as past. `readAgain` is the last pull request of `passedToReadAgain` that this poll's batched ask was made for.
 */
export async function askQueueFailures({ store, repo, ask, details, poll, readAgain, clock }: { store: Store; repo: Repo; ask: Ask; details: ReadonlyMap<string, RemoteDetails>; poll: boolean; readAgain?: string; clock: () => Date }): Promise<void> {
  const remote = remoteName(repo);
  const now = clock();
  const before = rowOf(store, remote);
  const firstReadAt = before?.fullPassAt ?? (poll ? now.toISOString() : null);
  const held = heldState(before);
  const isSame = (a: Drop, b: Drop): boolean => a.commit === b.commit && a.pullRequest === b.pullRequest;
  const seen = dropsIn(store, details);
  const added = seen.filter((drop) => !held.drops.some((each) => isSame(each, drop)));
  const readBefore = new Set(held.drops.filter(({ isRead }) => isRead).map(({ commit }) => commit));
  const turn = readAgain === undefined ? undefined : store.mirror.findMirrored("pull_request", readAgain)?.id;
  const state: QueueState = {
    ...held,
    ...(turn === undefined ? {} : { turn }),
    drops: [...seen.map((drop) => ({ ...drop, isRead: readBefore.has(drop.commit) })), ...held.drops.filter((drop) => !seen.some((each) => isSame(each, drop)))].slice(0, QUEUE_DROPS_KEPT),
  };
  let failure: Refusal | null = null;
  let isStopped = false;
  const keep = (end: Partial<SyncRow>): void => {
    const row = rowOf(store, remote);
    const kept = { ...(row ?? emptySyncRow(remote, QUEUE_FAILURES_ROW)), resume: JSON.stringify(state), fullPassAt: firstReadAt, ...end };
    if (JSON.stringify(kept) !== JSON.stringify(row)) store.mirror.putSyncRow(kept);
  };
  if (before === undefined && !poll && seen.length === 0) return;
  // Before any ask: only the run that sees a pull request change is told of its drops.
  keep({});
  if (waitLasts(store.mirror.syncRows(remote), now)) return;

  const read = async (of: CommitsWanted): Promise<Map<string, CommitChecks> | null> => {
    const answer = await readCommitChecks({ repo, ask, now: clock(), of, ...lackedFieldsOf(store, remote) });
    if (answer.failure === null) return answer.commits;
    failure = answer.failure.waitUntil !== null ? answer.failure : (failure ?? answer.failure);
    isStopped ||= !answer.answered || answer.failure.waitUntil !== null;
    return null;
  };
  /** Ties the failures of one commit to every pull request known to be dropped with it. */
  const record = (commit: string, failures: readonly NewFailedCheck[]): void => {
    const rows = droppedWith(commit, state.drops).flatMap((pullRequest) => store.mirror.findMirrored("pull_request", pullRequest) ?? []);
    const branch = rows.find((row) => row.base_branch !== null)?.base_branch;
    if (failures.length > 0 && typeof branch === "string") store.failedChecks.recordQueueFailures(syncerActor(null), { remote, branch }, failures.map((check) => ({ ...check, pullRequestIds: rows.map((row) => row.id) })));
  };
  const isPast = ({ endedAt }: NewFailedCheck): boolean => firstReadAt !== null && endedAt !== null && Date.parse(endedAt) < Date.parse(firstReadAt);

  // A pull request whose drop is read after the commit's failures joins them.
  for (const commit of readBefore) {
    if (!added.some((drop) => droppedWith(commit, state.drops).includes(drop.pullRequest))) continue;
    const known = droppedWith(commit, state.drops).flatMap((pullRequest) => store.mirror.findMirrored("pull_request", pullRequest)?.id ?? []);
    const { checks } = store.failedChecks.pageFailedChecks({ ranOn: ["merge_queue"], pullRequestIds: known, limit: Number.MAX_SAFE_INTEGER, offset: 0 });
    record(commit, checks.filter(({ headCommit }) => headCommit === commit).map(({ failures: _, ...check }) => check));
  }

  const drops = new Map(state.drops.filter((drop) => !drop.isRead && (isRed(drop.checks) || (isPendingResult(drop.checks) && isWaitedFor(drop.at, now))) && (poll || seen.some((each) => isSame(each, drop)))).map((drop) => [drop.commit, drop]));
  const owed = [...drops.keys()];
  const [done, failed] = [new Set<string>(), new Set<string>()];
  for (const turn of commitTurns(owed, state.behind)) {
    if (isStopped) break;
    const commits = await read({ ids: turn.map((commit) => drops.get(commit)!.id) });
    for (const commit of turn) (commits === null ? failed : done).add(commit);
    if (commits === null) continue;
    store.transaction(() => {
      for (const commit of turn) {
        const found = commits.get(commit);
        record(commit, (found?.failed ?? []).map((check) => (isPast(check) ? { ...check, past: true } : check)));
        // Red as soon as one check failed, so what still runs decides whether it is read again.
        const checks = found?.isRunning === true && !isRed(found.checks) ? "pending" : (found?.checks ?? null);
        state.drops = state.drops.map((drop) => (drop.commit === commit ? { ...drop, checks, isRead: found?.isRunning !== true || !isWaitedFor(drop.at, now) } : drop));
      }
      keep({});
    });
  }
  if (poll) state.behind = stillBehind(state.behind, owed, done, failed);

  await readEnds();
  keep(endOfAsk(failure, "the merge queue's failed checks", now));

  /** Reads the commits that pull requests of the failures with no end merged as: a pass of the check there ends its failure. */
  async function readEnds(): Promise<void> {
    const unended = store.failedChecks.unendedQueueFailures(remote).map((check) => ({ check, rows: store.failedChecks.pullRequestsTiedTo(check.id).flatMap((id) => store.mirror.rowOf("pull_request", id) ?? []) }));
    state.merges = Object.fromEntries(Object.entries(state.merges).filter(([id]) => unended.some(({ check }) => check.id === id)));
    const concerned = unended.filter(({ rows }) => poll || rows.some((row) => details.has(String(row.remote_id))));
    const owes = (check: FailedCheck, row: MirroredRow): boolean => row.state === "merged" && typeof row.merge_commit === "string" && state.merges[check.id]?.includes(row.merge_commit) !== true;
    const merges = new Map(concerned.flatMap(({ check, rows }) => rows.filter((row) => owes(check, row)).map((row) => [String(row.merge_commit), row] as const)));
    for (const [commit, merged] of [...merges].slice(0, QUEUE_MERGES_MAX)) {
      if (isStopped) return;
      const commits = await read({ oid: commit });
      if (commits === null) continue;
      const found = commits.get(commit);
      const isRead = found?.isRunning !== true || !isWaitedFor(String(merged.remote_merged_at ?? merged.updated_at), now);
      for (const { check, rows } of concerned) if (isRead && rows.some((row) => row.merge_commit === commit)) state.merges[check.id] = [...(state.merges[check.id] ?? []), commit];
      store.transaction(() => {
        for (const { check, rows } of concerned) {
          const pass = rows.some((row) => row.merge_commit === commit) ? found?.passes.find((each) => isSameCheck(each, check)) : undefined;
          if (pass !== undefined && store.getFailedCheck(check.id)!.nextPass === null) store.failedChecks.recordPasses(syncerActor(null), check.id, { nextPass: { commit, at: pass.at }, lastPass: null, noPass: false });
        }
        keep({});
      });
    }
    for (const { check, rows } of concerned) {
      const isOver = rows.every((row) => row.state !== "open" && !owes(check, row)) && store.getFailedCheck(check.id)!.nextPass === null;
      if (isOver) store.failedChecks.recordPasses(syncerActor(null), check.id, { nextPass: null, lastPass: null, noPass: true });
    }
  }
}

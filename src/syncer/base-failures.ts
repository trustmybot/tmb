// The failed checks of a repo's base branch, after a merge, a push or on a schedule: what no pull request's own read sees.
// The branch's newest commits come with a poll's batched ask, with how the checks of each stand, and only those whose checks call
// for it are read in detail, by base-reads.ts. A failure is recorded with the passes of its check around it and
// the pull requests merged since the last one.
import { type CheckPass, emptySyncRow, type FailedCheck, type NewBranchFailure, type NewFailedCheck, type RemoteBranch, type Store, type SyncRow } from "../engine/index.ts";
import { CommitReads, type FailedReads } from "./base-reads.ts";
import { type CheckResult, CHECK_FIELDS_ROW, endOfAsk, isSameCheck, keepPending, passesAround, pendingOf, waitLasts } from "./failed-checks.ts";
import { syncerActor } from "./fold.ts";
import { COMMIT_CHECKS_BATCH, isHistoryField, type Repo, remoteName } from "./github.ts";
import { type HistoryAlong, readHistory, type Refusal } from "./reader.ts";
import type { Ask } from "./transport.ts";
import type { BaseCommit } from "./types.ts";

/** The sync_state row of the base branch's failed checks: what is known of its commits in `resume`, when they were first read in `fullPassAt`, and the last error and wait. */
export const BASE_FAILURES_ROW = "failed_checks_base";
/** How many commits before a failing one are looked through for the last pass of its check. */
export const BASE_LOOK_BACK_COMMITS_MAX = 20;

/** What the row keeps between polls. */
type BaseState = FailedReads & {
  branch: string;
  /** Whether a commit of the last history had a check, so a poll with no batched ask asks for the history by itself. */
  checked: boolean;
  /** The checks of each commit, as the history gave them, when it was last dealt with; others now are new. */
  results: Record<string, string>;
  /** The failures whose last pass is not known yet, by record id, each with the oldest commit looked through for it. */
  searches: Record<string, string>;
  /** Set when the remote rejected the batched ask with the history in it: the next poll asks for it apart, or not at all. */
  apart?: true;
};

const rowOf = (store: Store, remote: string): SyncRow | undefined => store.mirror.syncRows(remote).find((row) => row.list === BASE_FAILURES_ROW);

/** What the row holds of a branch; nothing when it is of another branch, missing or unreadable. */
function heldState(row: SyncRow | undefined, branch: string): { state: BaseState; firstReadAt: string | null } {
  try {
    const state = JSON.parse(row?.resume ?? "null") as BaseState | null;
    if (state?.branch === branch) return { state: { ...state, unread: state.unread ?? {}, searches: state.searches ?? {} }, firstReadAt: row!.fullPassAt };
  } catch {
    // Read as a branch not read before.
  }
  return { state: { branch, checked: false, results: {}, unread: {}, searches: {} }, firstReadAt: null };
}

/** The base branch's history as one poll's batched asks bring it along. */
export function historyAlong(store: Store, remote: string, branch: string): HistoryAlong {
  const lacked = pendingOf(store.mirror.syncRows(remote).find((row) => row.list === CHECK_FIELDS_ROW)).filter(isHistoryField);
  const { state } = heldState(rowOf(store, remote), branch);
  return { branch, without: new Set(lacked), state: state.apart === true ? "refused" : "wanted", commits: null, failure: null };
}

/** The history a poll goes by: the one that came along, else one asked for by itself where a check was seen before; null for none, with why when an ask failed. */
async function historyOf(history: HistoryAlong, state: BaseState, repo: Repo, ask: Ask, now: Date): Promise<Pick<HistoryAlong, "commits" | "failure">> {
  const cameAlong = history.state === "asked" || history.state === "answered" || history.failure !== null;
  if (cameAlong || !state.checked || history.without.has("baseHistory")) return history;
  return readHistory({ repo, ask, branch: history.branch, without: history.without, now });
}

/** A failure with where its commit is in the history, 0 the newest; one no longer in it is older than all. */
type Placed = { check: Pick<FailedCheck, "name" | "workflow" | "headCommit" | "endedAt" | "createdAt">; at: number };
/** What is known of a check's last pass before a failure: null when none was found, and `lookedTo` the oldest commit looked through while the search is not finished. */
type LastPass = { lastPass: CheckPass | null; lookedTo: string | null };
/** What is recorded of a failure beside itself. */
type Origin = LastPass & { nextPass: CheckPass | null; pullRequestIds: string[] };

/**
 * Reads the failed checks of the base branch and the passes of those held into the record. Only a commit whose checks changed is read: one
 * not green, and a green one while a held failure of its age or older has no later pass; and the newest one at each poll while it is not
 * green. At most COMMIT_CHECKS_BATCH a poll, the newest first, and one whose last read failed; the others are still new to the next poll.
 * A failure that was read is recorded in the same poll, also when the search for its passes is not finished: the next polls go on with it.
 * Each commit of the history is read once a poll at most, also in that search. A failed ask is kept on the row and never thrown.
 */
export async function askBaseFailures({ store, repo, ask, history, clock }: { store: Store; repo: Repo; ask: Ask; history: HistoryAlong; clock: () => Date }): Promise<void> {
  const remote = remoteName(repo);
  const now = clock();
  if (waitLasts(store.mirror.syncRows(remote), now)) return;
  const { state: { apart, ...state }, firstReadAt: readBefore } = heldState(rowOf(store, remote), history.branch);
  const firstReadAt = readBefore ?? now.toISOString();
  const keep = (next: BaseState, failure: Refusal | null, readFrom = readBefore): void => {
    const row = rowOf(store, remote);
    const kept = { ...(row ?? emptySyncRow(remote, BASE_FAILURES_ROW)), resume: JSON.stringify(next), fullPassAt: readFrom, ...endOfAsk(failure, "the base branch's failed checks", now) };
    if (JSON.stringify(kept) !== JSON.stringify(row)) store.mirror.putSyncRow(kept);
  };
  const { commits, failure } = await historyOf(history, state, repo, ask, now);
  if (history.without.size > 0) {
    const known = pendingOf(store.mirror.syncRows(remote).find((row) => row.list === CHECK_FIELDS_ROW));
    if ([...history.without].some((name) => !known.includes(name))) keepPending(store, remote, CHECK_FIELDS_ROW, (held) => [...held, ...history.without]);
  }
  if (commits === null) {
    if (failure !== null) keep({ ...state, ...(history.state === "refused" && history.failure !== null ? { apart: true } : {}) }, failure);
    else if (apart === true) keep(state, null);
    return;
  }

  const on: RemoteBranch = { remote, branch: history.branch };
  const held = store.failedChecks.unendedBaseFailures(on);
  const places = new Map(commits.map((commit, at) => [commit.commit, at]));
  const placed = (check: Placed["check"]): Placed => ({ check, at: places.get(check.headCommit) ?? commits.length });
  const oldestHeld = Math.max(-1, ...held.map((check) => placed(check).at));
  const isOwed = ({ commit, checks, isGreen }: BaseCommit, at: number): boolean => {
    if (checks === null) return false;
    const isNew = state.results[commit] !== checks;
    return isGreen ? isNew && at <= oldestHeld : isNew || at === 0;
  };
  const owed = commits.filter(isOwed);
  const isStillOwed = new Set(owed.map(({ commit }) => commit));

  const reads = new CommitReads({ store, repo, ask, now }, state);
  const failedBefore = owed.filter((commit) => reads.failedAt(commit.commit) !== null);
  const again = failedBefore.filter((commit) => reads.isDue(commit)).sort((a, b) => Date.parse(reads.failedAt(a.commit)!) - Date.parse(reads.failedAt(b.commit)!));
  const turn = [...owed.filter((commit) => !failedBefore.includes(commit)).slice(0, COMMIT_CHECKS_BATCH), ...again.slice(0, 1)];
  for (const index of turn.keys()) await reads.reach(turn.slice(index));
  const done = new Set(turn.filter((commit) => reads.isRead(commit)).map(({ commit }) => commit));

  const oldestFirst = commits.map(({ commit }) => commit).reverse();
  const passesOf = (check: Placed["check"]): CheckResult[] => reads.all().flatMap(({ passes }) => passes).filter((pass) => isSameCheck(pass, check));
  const around = (check: Placed["check"]): Pick<Origin, "nextPass" | "lastPass"> => passesAround(check, passesOf(check), oldestFirst);
  /** Reads along these commits until one has a pass of the check. `lookedTo` is the last one read, null for none; `isDone` is false when the one after it could not be. */
  const search = async (check: Placed["check"], along: readonly BaseCommit[]): Promise<{ isDone: boolean; isFound: boolean; lookedTo: string | null }> => {
    let lookedTo: string | null = null;
    for (const [index, { commit }] of along.entries()) {
      if (!(await reads.reach(along.slice(index)))) return { isDone: false, isFound: false, lookedTo };
      if (reads.of(commit)?.passes.some((pass) => isSameCheck(pass, check)) === true) return { isDone: true, isFound: true, lookedTo };
      lookedTo = commit;
    }
    return { isDone: true, isFound: false, lookedTo };
  };
  /** Looks for the last pass before a failure at `at`, among the commits older than the one at `from`. */
  const lookBack = async ({ check, at }: Placed, from = at): Promise<LastPass> => {
    const { isDone, isFound, lookedTo } = await search(check, commits.slice(from + 1, at + 1 + BASE_LOOK_BACK_COMMITS_MAX));
    return { lastPass: isFound ? around(check).lastPass : null, lookedTo: isDone ? null : (lookedTo ?? commits[from]!.commit) };
  };

  const mergedWith = pullRequestsOf(store, on, commits);
  const mergedIn = (from: number, to: number): string[] => commits.slice(from, to).flatMap(({ commit }) => mergedWith.get(commit) ?? []);

  /** The searches of earlier polls gone on with, by record id; one whose commits left the history is over. */
  const resumed = new Map<string, LastPass & { pullRequestIds: string[] }>();
  for (const [id, lookedTo] of Object.entries(state.searches)) {
    const check = store.failedChecks.getFailedCheck(id);
    const from = places.get(lookedTo);
    if (check === null || from === undefined || !places.has(check.headCommit)) continue;
    const { at } = placed(check);
    const found = await lookBack({ check, at }, from);
    resumed.set(id, { ...found, pullRequestIds: found.lastPass === null ? [] : mergedIn(at, places.get(found.lastPass.commit)!) });
  }

  const origins = new Map<string, { failure: NewFailedCheck; origin: Origin }>();
  const endedAt = (check: Placed["check"]): number => Date.parse(check.endedAt ?? check.createdAt);
  /** The failure of the same check before this one with no pass between them, which the search for the last pass can go by; null when it may have passed since. */
  const failureBefore = ({ check, at }: Placed): { place: number; origin: Omit<Origin, "nextPass"> } | null => {
    const originOf = (each: FailedCheck): Omit<Origin, "nextPass"> => {
      const found = resumed.get(each.id);
      return { lastPass: found?.lastPass ?? each.lastPass, lookedTo: found?.lookedTo ?? null, pullRequestIds: [...new Set([...store.failedChecks.pullRequestsTiedTo(each.id), ...(found?.pullRequestIds ?? [])])] };
    };
    const earlier = [
      ...held.map((each) => ({ ...placed(each), origin: () => originOf(each), isHeld: true })),
      ...[...origins.values()].map(({ failure: each, origin }) => ({ ...placed(asPlaced(each)), origin: () => origin, isHeld: false })),
    ]
      .filter((each) => isSameCheck(each.check, check) && (each.at > at || (each.at === at && endedAt(each.check) < endedAt(check))))
      .sort((a, b) => a.at - b.at || endedAt(b.check) - endedAt(a.check))[0];
    if (earlier === undefined) return null;
    // Every commit whose checks changed since a held failure was read for its pass; of one found now, only those read by this poll were.
    const between = commits.slice(at, earlier.at + 1);
    if (!between.every((commit) => reads.isRead(commit) || (earlier.isHeld && !isStillOwed.has(commit.commit)))) return null;
    const { lastPass } = around(check);
    const passedSince = lastPass !== null && passesAround(earlier.check, [{ ...lastPass, name: check.name }], oldestFirst).nextPass !== null;
    return passedSince ? null : { place: earlier.at, origin: earlier.origin() };
  };

  const fresh = [...done]
    .flatMap((commit) => reads.of(commit)!.failed.filter((check) => !store.failedChecks.isHeld(check)))
    .map((failure) => ({ failure, ...placed(asPlaced(failure)) }))
    .sort((a, b) => b.at - a.at || endedAt(a.check) - endedAt(b.check));
  /** The commits a search for a next pass did not read: still new to the next poll, which looks for that pass there. */
  const missed = new Set<string>();
  for (const { failure: check, ...place } of fresh) {
    const { at } = place;
    const own = around(place.check);
    if (own.nextPass?.commit !== check.headCommit && !(await search(place.check, commits.slice(0, at).reverse())).isDone) {
      for (const commit of commits.slice(0, at)) if (!reads.isRead(commit)) missed.add(commit.commit);
    }
    const before = failureBefore(place);
    const { lastPass, lookedTo } = before?.origin ?? (own.lastPass?.commit === check.headCommit ? { lastPass: own.lastPass, lookedTo: null } : await lookBack(place));
    // With no last pass known, only the commit's own pull request surely merged since.
    const pullRequestIds = lastPass === null ? mergedIn(at, at + 1) : before === null ? mergedIn(at, places.get(lastPass.commit)!) : [...before.origin.pullRequestIds, ...mergedIn(at, before.place)];
    origins.set(check.remoteId, { failure: check, origin: { nextPass: around(place.check).nextPass, lastPass, lookedTo, pullRequestIds } });
  }

  const isPast = ({ endedAt: ended, headCommit }: NewFailedCheck, { nextPass }: Origin): boolean =>
    (nextPass !== null && nextPass.commit !== headCommit) || (ended !== null && Date.parse(ended) < Date.parse(firstReadAt) && (nextPass !== null || headCommit !== commits[0]!.commit));
  const results = Object.fromEntries(
    commits.flatMap(({ commit, checks, isWhole }): [string, string][] => {
      // What still runs on a commit with more suites than the history gives may end without a change there.
      const isUnseen = missed.has(commit) || (!isWhole && reads.of(commit)?.isRunning === true);
      const kept = isUnseen ? undefined : isStillOwed.has(commit) && !done.has(commit) ? state.results[commit] : checks;
      return kept === null || kept === undefined ? [] : [[commit, kept]];
    }),
  );
  store.transaction(() => {
    const actor = syncerActor(null);
    const recorded = [...origins.values()];
    const searches: Record<string, string> = {};
    for (const check of held) store.failedChecks.recordPasses(actor, check.id, { nextPass: around(check).nextPass, lastPass: null, noPass: false });
    for (const [id, { lastPass, lookedTo, pullRequestIds }] of resumed) {
      if (lookedTo !== null) searches[id] = lookedTo;
      if (lastPass === null) continue;
      store.failedChecks.recordPasses(actor, id, { nextPass: null, lastPass, noPass: false });
      store.failedChecks.tiePullRequests(actor, id, pullRequestIds);
    }
    store.failedChecks.recordBaseFailures(
      actor,
      on,
      recorded.map(({ failure: check, origin }): NewBranchFailure => ({ ...check, pullRequestIds: origin.pullRequestIds, ...(isPast(check, origin) ? { past: true } : {}) })),
    );
    const ids = new Map(recorded.length === 0 ? [] : store.failedChecks.unendedBaseFailures(on).map((check) => [check.remoteId, check.id]));
    for (const { failure: check, origin } of recorded) {
      const id = ids.get(check.remoteId);
      if (id === undefined) continue;
      store.failedChecks.recordPasses(actor, id, { nextPass: origin.nextPass, lastPass: origin.lastPass, noPass: false });
      if (origin.lookedTo !== null) searches[id] = origin.lookedTo;
    }
    keep({ branch: history.branch, checked: commits.some(({ checks }) => checks !== null), results, searches, ...reads.kept(commits) }, reads.failure, firstReadAt);
  });
}

/** A failure as the search for its passes takes it; one with no end is as old as any. */
const asPlaced = (check: NewFailedCheck): Placed["check"] => ({ name: check.name, workflow: check.workflow ?? null, headCommit: check.headCommit, endedAt: check.endedAt, createdAt: new Date(0).toISOString() });

/** The record ids of the pull requests whose merge put each commit on the base branch, of those the record holds. */
function pullRequestsOf(store: Store, on: RemoteBranch, commits: readonly BaseCommit[]): Map<string, string[]> {
  const merged = store.failedChecks.mergedInto(on, { remoteIds: commits.flatMap(({ pullRequest }) => pullRequest ?? []), commits: commits.map(({ commit }) => commit) });
  return new Map(commits.map(({ commit, pullRequest }) => [commit, merged.filter((each) => each.mergeCommit === commit || (pullRequest !== null && each.remoteId === pullRequest)).map(({ id }) => id)]));
}

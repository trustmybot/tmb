// The failed checks of a repo's base branch, after a merge, a push or on a schedule: what no pull request's own read sees.
// The branch's newest commits come with a poll's batched ask, with how the checks of each stand, and only those whose checks call
// for it are read in detail, by base-reads.ts. A failure is recorded with the passes of its check around it and
// the pull requests merged since the last one.
import { emptySyncRow, type FailedCheck, type NewBranchFailure, type NewFailedCheck, type RemoteBranch, type Store, type SyncRow } from "../engine/index.ts";
import { CommitReads, type FailedReads, isRetryDue, type Retry } from "./base-reads.ts";
import { type CheckResult, CHECK_FIELDS_ROW, endOfAsk, isSameCheck, keepPending, pendingOf, waitLasts } from "./failed-checks.ts";
import { syncerActor } from "./fold.ts";
import { COMMIT_CHECKS_BATCH, isHistoryField, type Repo, remoteName } from "./github.ts";
import { type HistoryAlong, readHistory, type Refusal } from "./reader.ts";
import type { Ask } from "./transport.ts";
import { placesOf } from "./base-places.ts";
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
  /** The place of each commit of the last history on the branch. */
  places: Record<string, number>;
  /** The checks of each commit, as the history gave them, when it was last dealt with; others now are new. */
  results: Record<string, string>;
  /** The commits with more suites than the history gives of which one still runs, so that its end may not show there. */
  running: Record<string, Retry>;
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
    if (state?.branch === branch) return { state: { ...state, places: state.places ?? {}, running: state.running ?? {}, unread: state.unread ?? {}, searches: state.searches ?? {} }, firstReadAt: row!.fullPassAt };
  } catch {
    // Read as a branch not read before.
  }
  return { state: { branch, checked: false, places: {}, results: {}, running: {}, unread: {}, searches: {} }, firstReadAt: null };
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

/** A pass of a check with the place of its commit. */
type PlacedPass = { commit: string; at: string; place: number | null };
/** A failure with where it stands on the branch, and `index`, how many commits of the history are newer than its own. */
type Placed = { check: Pick<FailedCheck, "name" | "workflow" | "headCommit" | "endedAt">; place: number; index: number };
/** What is known of a check's last pass before a failure: null when none was found, and `lookedTo` the oldest commit looked through while the search is not finished. */
type LastPass = { lastPass: PlacedPass | null; lookedTo: string | null };
/** What is recorded of a failure beside itself. */
type Origin = LastPass & { nextPass: PlacedPass | null; pullRequestIds: string[] };

/**
 * Reads the failed checks of the base branch and the passes of those held into the record. Only a commit whose checks changed is read: one
 * not green, and a green one where a held failure waits for a pass, or that is no newer than the newest failure, as its pass may part two
 * of them; and the newest one at each poll while it is not green. At most COMMIT_CHECKS_BATCH a poll, the newest first, and one whose last
 * read failed; the others are still new to the next poll.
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
  const { compare: compareOnBranch, passesAround, passesHeldBy } = store.failedChecks.onBranch;
  const recorded = store.failedChecks.baseFailures(on);
  const places = placesOf(commits, state.places, recorded);
  const placeOf = (commit: string): number => places.get(commit)!;
  const newerThan = (place: number): number => commits.filter(({ commit }) => placeOf(commit) > place).length;
  const placed = (check: Placed["check"], place: number): Placed => ({ check, place, index: newerThan(place) });
  const position = ({ check, place }: Placed) => ({ place, at: check.endedAt });
  const held = recorded.map((check) => ({ ...placed(check, check.commitPlace ?? 0), id: check.id, row: check })).sort((a, b) => compareOnBranch(position(a), position(b)));
  const oldestOpen = held.find(({ row }) => row.nextPass === null)?.place ?? Infinity;
  const newestFailed = held.at(-1)?.place ?? -Infinity;
  const isOwed = ({ commit, checks, isGreen }: BaseCommit, index: number): boolean => {
    if (checks === null) return false;
    const isNew = state.results[commit] !== checks;
    if (isGreen) return isNew && (placeOf(commit) >= oldestOpen || placeOf(commit) <= newestFailed);
    return isNew || index === 0 || (state.running[commit] !== undefined && isRetryDue(state.running[commit], now));
  };
  const owed = commits.filter(isOwed);
  const isStillOwed = new Set(owed.map(({ commit }) => commit));

  const reads = new CommitReads({ store, repo, ask, now }, state);
  const failedBefore = owed.filter((commit) => reads.failedAt(commit.commit) !== null);
  const again = failedBefore.filter((commit) => reads.isDue(commit)).sort((a, b) => Date.parse(reads.failedAt(a.commit)!) - Date.parse(reads.failedAt(b.commit)!));
  const turn = [...owed.filter((commit) => !failedBefore.includes(commit)).slice(0, COMMIT_CHECKS_BATCH), ...again.slice(0, 1)];
  for (const index of turn.keys()) await reads.reach(turn.slice(index));
  const done = new Set(turn.filter((commit) => reads.isRead(commit)).map(({ commit }) => commit));

  const passesOf = (check: Placed["check"]): PlacedPass[] => [
    ...reads.all().flatMap(({ passes }) => passes).filter((pass) => isSameCheck(pass, check)).map(({ commit, at }) => ({ commit, at, place: placeOf(commit) })),
    ...held.filter(({ row }) => isSameCheck(row, check)).flatMap(({ row }) => passesHeldBy(row)),
  ];
  const around = (failure: Placed): Pick<Origin, "nextPass" | "lastPass"> => passesAround(position(failure), passesOf(failure.check));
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
  /** Looks for the last pass before a failure, among the commits older than the one at `from`. */
  const lookBack = async (failure: Placed, from = failure.index): Promise<LastPass> => {
    const { isDone, isFound, lookedTo } = await search(failure.check, commits.slice(from + 1, failure.index + 1 + BASE_LOOK_BACK_COMMITS_MAX));
    return { lastPass: isFound ? around(failure).lastPass : null, lookedTo: isDone ? null : (lookedTo ?? commits[from]!.commit) };
  };

  const mergedWith = pullRequestsOf(store, on, commits);
  const indexOf = new Map(commits.map(({ commit }, index) => [commit, index]));
  /** The pull requests of the commits from one place in the history up to another, the older, left out. */
  const mergedIn = (from: number, to: number): string[] => commits.slice(from, to).flatMap(({ commit }) => mergedWith.get(commit) ?? []);

  /** How far back the searches of earlier polls that are not finished came, by record id; one whose commits left the history is over. */
  const searching = new Map<string, string>();
  for (const failure of held) {
    const from = indexOf.get(state.searches[failure.id] ?? "");
    if (from === undefined || !indexOf.has(failure.check.headCommit)) continue;
    const { lookedTo } = await lookBack(failure, from);
    if (lookedTo !== null) searching.set(failure.id, lookedTo);
  }
  /** The origin of a held failure by what is known now. While a search for its last pass goes on, a pass older than where it came to may not be the last. */
  const originOf = (failure: (typeof held)[number]): Origin => {
    const { nextPass, lastPass: found } = around(failure);
    const lookedTo = searching.get(failure.id) ?? null;
    const lastPass = lookedTo !== null && found !== null && (found.place ?? 0) < placeOf(lookedTo) ? null : found;
    const isSame = lastPass === null || (failure.row.lastPass?.commit === lastPass.commit && failure.row.lastPass.at === lastPass.at);
    const pullRequestIds = isSame || !indexOf.has(failure.check.headCommit) ? store.failedChecks.pullRequestsTiedTo(failure.id) : mergedIn(failure.index, newerThan(lastPass.place ?? 0));
    return { nextPass, lastPass, lookedTo: lastPass === null ? lookedTo : null, pullRequestIds };
  };

  const origins = new Map<string, { failure: NewFailedCheck; placed: Placed; origin: Origin }>();
  /** The failure of the same check before this one with no pass between them, which the search for the last pass can go by; null when it may have passed since. */
  const failureBefore = (failure: Placed): { index: number; origin: Origin } | null => {
    const earlier = [
      ...held.filter(({ row }) => row.nextPass === null).map((each) => ({ placed: each as Placed, origin: () => originOf(each), isHeld: true })),
      ...[...origins.values()].map((each) => ({ placed: each.placed, origin: () => each.origin, isHeld: false })),
    ]
      .filter((each) => isSameCheck(each.placed.check, failure.check) && compareOnBranch(position(each.placed), position(failure)) < 0)
      .sort((a, b) => compareOnBranch(position(b.placed), position(a.placed)))[0];
    if (earlier === undefined) return null;
    // Every commit whose checks changed since a held failure was read for its pass; of one found now, only those read by this poll were.
    const between = commits.slice(failure.index, earlier.placed.index + 1);
    if (!between.every((commit) => reads.isRead(commit) || (earlier.isHeld && !isStillOwed.has(commit.commit)))) return null;
    const { lastPass } = around(failure);
    const passedSince = lastPass !== null && compareOnBranch(lastPass, position(earlier.placed)) > 0;
    return passedSince ? null : { index: earlier.placed.index, origin: earlier.origin() };
  };

  const fresh = [...done]
    .flatMap((commit) => reads.of(commit)!.failed.filter((check) => !store.failedChecks.isHeld(check)))
    .map((failure) => ({ failure, placed: placed({ ...failure, workflow: failure.workflow ?? null }, placeOf(failure.headCommit)) }))
    .sort((a, b) => compareOnBranch(position(a.placed), position(b.placed)));
  /** The commits a search for a next pass did not read: still new to the next poll, which looks for that pass there. */
  const missed = new Set<string>();
  for (const { failure, placed: at } of fresh) {
    const own = around(at);
    const newer = commits.slice(0, at.index);
    if (own.nextPass?.commit !== failure.headCommit && !(await search(at.check, newer.toReversed())).isDone) {
      for (const commit of newer) if (!reads.isRead(commit)) missed.add(commit.commit);
    }
    const before = failureBefore(at);
    const { lastPass, lookedTo } = before?.origin ?? (own.lastPass?.commit === failure.headCommit ? { lastPass: own.lastPass, lookedTo: null } : await lookBack(at));
    // With no last pass known, only the commit's own pull request surely merged since.
    const pullRequestIds = lastPass === null ? mergedIn(at.index, at.index + 1) : before === null ? mergedIn(at.index, newerThan(lastPass.place ?? 0)) : [...before.origin.pullRequestIds, ...mergedIn(at.index, before.index)];
    origins.set(failure.remoteId, { failure, placed: at, origin: { nextPass: around(at).nextPass, lastPass, lookedTo, pullRequestIds } });
  }

  const isPast = ({ endedAt, headCommit }: NewFailedCheck, { nextPass }: Origin): boolean =>
    nextPass !== null || (endedAt !== null && Date.parse(endedAt) < Date.parse(firstReadAt) && headCommit !== commits[0]!.commit);
  const running = Object.fromEntries(
    commits.flatMap(({ commit, isWhole }): [string, Retry][] => {
      const before = state.running[commit];
      const read = reads.of(commit);
      if (read === undefined) return before === undefined ? [] : [[commit, before]];
      return isWhole || !read.isRunning ? [] : [[commit, { since: before?.since ?? now.toISOString(), last: now.toISOString() }]];
    }),
  );
  const results = Object.fromEntries(
    commits.flatMap(({ commit, checks }): [string, string][] => {
      const kept = missed.has(commit) ? undefined : isStillOwed.has(commit) && !done.has(commit) ? state.results[commit] : checks;
      return kept === null || kept === undefined ? [] : [[commit, kept]];
    }),
  );
  store.transaction(() => {
    const actor = syncerActor(null);
    const searches: Record<string, string> = {};
    const keepOrigin = (id: string, { nextPass, lastPass, lookedTo }: Origin): void => {
      store.failedChecks.recordPasses(actor, id, { nextPass, lastPass, noPass: false });
      if (lookedTo !== null) searches[id] = lookedTo;
    };
    const passed = reads.all().flatMap(({ passes }) => passes);
    for (const failure of held) {
      if (!searching.has(failure.id) && !passed.some((pass) => isSameCheck(pass, failure.check))) continue;
      const origin = originOf(failure);
      keepOrigin(failure.id, origin);
      store.failedChecks.setPullRequests(actor, failure.id, origin.pullRequestIds);
    }
    const found = [...origins.values()];
    store.failedChecks.recordBaseFailures(
      actor,
      on,
      found.map(({ failure, placed: { place }, origin }): NewBranchFailure => ({ ...failure, commitPlace: place, pullRequestIds: origin.pullRequestIds, ...(isPast(failure, origin) ? { past: true } : {}) })),
    );
    const ids = new Map(found.length === 0 ? [] : store.failedChecks.unendedBaseFailures(on).map((check) => [check.remoteId, check.id]));
    for (const { failure, origin } of found) {
      const id = ids.get(failure.remoteId);
      if (id !== undefined) keepOrigin(id, origin);
    }
    keep({ branch: history.branch, checked: commits.some(({ checks }) => checks !== null), places: Object.fromEntries(places), results, running, searches, ...reads.kept(commits) }, reads.failure, firstReadAt);
  });
}

/** The record ids of the pull requests whose merge put each commit on the base branch, of those the record holds. */
function pullRequestsOf(store: Store, on: RemoteBranch, commits: readonly BaseCommit[]): Map<string, string[]> {
  const merged = store.failedChecks.mergedInto(on, { remoteIds: commits.flatMap(({ pullRequest }) => pullRequest ?? []), commits: commits.map(({ commit }) => commit) });
  return new Map(commits.map(({ commit, pullRequest }) => [commit, merged.filter((each) => each.mergeCommit === commit || (pullRequest !== null && each.remoteId === pullRequest)).map(({ id }) => id)]));
}

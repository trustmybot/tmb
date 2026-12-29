// The failed checks of a repo's base branch, after a merge, a push or on a schedule: what no pull request's own read sees.
// The branch's newest commits come with a poll's batched ask, with how the checks of each stand, and only those whose checks call
// for it are read in detail, by base-reads.ts. A failure is recorded with the passes of its check around it and
// the pull requests merged since the last one.
import { emptySyncRow, type FailedCheck, type NewBranchFailure, type NewFailedCheck, type RemoteBranch, type Store, type SyncRow } from "../engine/index.ts";
import { CommitReads, type FailedReads, isRetryDue, type Retry } from "./base-reads.ts";
import { type CheckResult, CHECK_FIELDS_ROW, endOfAsk, isSameCheck, isWaitedFor, keepPending, pendingOf, waitLasts } from "./failed-checks.ts";
import { syncerActor } from "./fold.ts";
import { COMMIT_CHECKS_BATCH, isHistoryField, type Repo, remoteName } from "./github.ts";
import { type HistoryAlong, readHistory, type Refusal } from "./reader.ts";
import type { Ask } from "./transport.ts";
import { newestUnordered, placesOf } from "./base-places.ts";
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
  /** The commits on which a check still ran when they were last read. Of one with more suites than the history gives the end may not show there, so it is read again. */
  running: Record<string, Retry>;
  /** The failures whose last pass is not known yet, by record id, each with the oldest commit looked through for it. */
  searches: Record<string, string>;
  /** The commits on which the check of a failure that stands ran without ending it, by the failure's record id: while the history holds one, the check is not gone. */
  ran: Record<string, string[]>;
  /** The commits that an older build dealt with, whose row does not say what ran there: while the history holds one, no check is gone. */
  unproven: string[];
  /** The failures whose commit was not in the history when the row was lost, by record id, each with the newest commit whose order to it is not known (newestUnordered): that one and the older ones say nothing about it. */
  unordered: Record<string, string>;
  /** Set when the remote rejected the batched ask with the history in it: the next poll asks for it apart, or not at all. */
  apart?: true;
};

const rowOf = (store: Store, remote: string): SyncRow | undefined => store.mirror.syncRows(remote).find((row) => row.list === BASE_FAILURES_ROW);

/** What the row holds of a branch; nothing, and `isKept` false, when it is of another branch, missing or unreadable. */
function heldState(row: SyncRow | undefined, branch: string): { state: BaseState; firstReadAt: string | null; isKept: boolean } {
  try {
    const state = JSON.parse(row?.resume ?? "null") as BaseState | null;
    if (state?.branch === branch) {
      const unproven = state.unproven ?? (state.ran === undefined ? Object.keys(state.results) : []);
      return { state: { ...state, places: state.places ?? {}, running: state.running ?? {}, unread: state.unread ?? {}, searches: state.searches ?? {}, ran: state.ran ?? {}, unproven, unordered: state.unordered ?? {} }, firstReadAt: row!.fullPassAt, isKept: Object.keys(state.places ?? {}).length > 0 };
    }
  } catch {
    // Read as a branch not read before.
  }
  return { state: { branch, checked: false, places: {}, results: {}, running: {}, unread: {}, searches: {}, ran: {}, unproven: [], unordered: {} }, firstReadAt: null, isKept: false };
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
/** A failure with where it stands on the branch, `index`, how many commits of the history are newer than its own, and `id`, its record id once it has one. */
type Placed = { id?: string; check: Pick<FailedCheck, "name" | "workflow" | "headCommit" | "endedAt">; place: number; index: number };
/** When a branch whose row was lost was first read, as far as its failures say: when the first of them ended, as the first read records what failed before it too. */
const firstReadBy = (recorded: readonly FailedCheck[]): string | null =>
  recorded.flatMap(({ endedAt }) => endedAt ?? []).reduce<string | null>((first, at) => (first === null || Date.parse(at) < Date.parse(first) ? at : first), null);
/** Whether a failure still waits for a pass of its check. */
const isStanding = ({ row }: { row: FailedCheck }): boolean => row.nextPass === null && !row.noPass;

/** What is known of a check's last pass before a failure: null when none was found, and `lookedTo` the oldest commit looked through while the search is not finished. */
type LastPass = { lastPass: PlacedPass | null; lookedTo: string | null };
/** What is recorded of a failure beside itself. */
type Origin = LastPass & { nextPass: PlacedPass | null; pullRequestIds: string[] };

/**
 * Reads the failed checks of the base branch and the passes of those held into the record. Only a commit whose checks changed is read: one
 * not green, and a green one where a held failure waits for a pass, or that is no newer than the newest failure, as its pass may part two
 * of them; and the newest one at each poll while it is not green. At most COMMIT_CHECKS_BATCH a poll, those not green before the green ones and
 * the newest first, and one whose last read failed; the others are still new to the next poll.
 * A pass ends a failure only once every commit between the two is known to hold none: where one was not read, the poll goes on from the
 * failure, and a pass it cannot take yet is read again. A failure whose check no commit of the history ran since, as it was renamed or
 * removed, ends without a pass once its commit left the history and enough others came after it.
 * A failure that was read is recorded in the same poll, also when the search for its passes is not finished: the next polls go on with it.
 * Each commit of the history is read once a poll at most, also in that search. A failed ask is kept on the row and never thrown.
 */
export async function askBaseFailures({ store, repo, ask, history, clock }: { store: Store; repo: Repo; ask: Ask; history: HistoryAlong; clock: () => Date }): Promise<void> {
  const remote = remoteName(repo);
  const now = clock();
  if (waitLasts(store.mirror.syncRows(remote), now)) return;
  const on: RemoteBranch = { remote, branch: history.branch };
  const recorded = store.failedChecks.baseFailures(on);
  const { state: { apart, ...state }, firstReadAt: keptReadAt, isKept } = heldState(rowOf(store, remote), history.branch);
  const readBefore = keptReadAt ?? firstReadBy(recorded);
  const firstReadAt = readBefore ?? now.toISOString();
  if (!isKept && recorded.length > 0) state.checked = true;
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

  const { compare: compareOnBranch, passesAround, passesHeldBy, goneAfterCommits } = store.failedChecks.onBranch;
  const places = placesOf(commits, state.places, recorded);
  const placeOf = (commit: string): number => places.get(commit)!;
  const newerThan = (place: number): number => commits.filter(({ commit }) => placeOf(commit) > place).length;
  const placed = (check: Placed["check"], place: number): Placed => ({ check, place, index: newerThan(place) });
  const position = ({ check, place }: Placed) => ({ place, at: check.endedAt });
  const held = recorded.map((check) => ({ ...placed(check, check.commitPlace ?? 0), id: check.id, row: check })).sort((a, b) => compareOnBranch(position(a), position(b)));
  const oldestOpen = held.find(isStanding)?.place ?? Infinity;
  const newestFailed = held.at(-1)?.place ?? -Infinity;
  const isOwed = ({ commit, checks, isGreen, isWhole }: BaseCommit, index: number): boolean => {
    if (checks === null) return false;
    const isNew = state.results[commit] !== checks;
    if (isGreen) return isNew && (placeOf(commit) >= oldestOpen || placeOf(commit) <= newestFailed);
    return isNew || index === 0 || (!isWhole && state.running[commit] !== undefined && isRetryDue(state.running[commit], now));
  };
  const owed = commits.filter(isOwed);
  const isStillOwed = new Set(owed.map(({ commit }) => commit));

  const reads = new CommitReads({ store, repo, ask, now }, state);
  const failedBefore = owed.filter((commit) => reads.failedAt(commit.commit) !== null);
  const again = failedBefore.filter((commit) => reads.isDue(commit)).sort((a, b) => Date.parse(reads.failedAt(a.commit)!) - Date.parse(reads.failedAt(b.commit)!));
  // A failure on a newer commit is read before the passes that would end an older one.
  const neverFailed = owed.filter((commit) => !failedBefore.includes(commit)).sort((a, b) => Number(a.isGreen) - Number(b.isGreen));
  const turn = [...neverFailed.slice(0, COMMIT_CHECKS_BATCH), ...again.slice(0, 1)];
  for (const index of turn.keys()) await reads.reach(turn.slice(index));
  const done = new Set(turn.filter((commit) => reads.isRead(commit)).map(({ commit }) => commit));

  const indexOf = new Map(commits.map(({ commit }, index) => [commit, index]));
  /** The failures whose order to some commits of the history is not known, each with the newest of those commits. */
  const unordered = new Map<string, string>();
  for (const { id, row } of held.filter((failure) => !failure.row.noPass)) {
    const newest = isKept ? state.unordered[id] : newestUnordered(row, commits, recorded);
    if (typeof newest === "string" && indexOf.has(newest)) unordered.set(id, newest);
  }
  const heldById = new Map(recorded.map((check) => [check.id, check]));
  /** Up to which place the record keeps that the order of the commits to a failure that stands is not known. */
  const unorderedTo = (id: string | undefined): number => {
    const row = heldById.get(id ?? "");
    return row === undefined || row.nextPass !== null ? -Infinity : (row.nextPassPlace ?? -Infinity);
  };
  /** Whether the order of a failure to a commit of the history is not known. */
  const isUnordered = ({ id }: Placed, commit: string): boolean => {
    const from = indexOf.get(unordered.get(id ?? "") ?? "") ?? Infinity;
    return indexOf.has(commit) && (indexOf.get(commit)! >= from || placeOf(commit) <= unorderedTo(id));
  };
  /** The passes of a failure's check that this poll read, but for those on commits whose order to it is not known. */
  const passesRead = (failure: Placed): CheckResult[] => reads.all().flatMap(({ passes }) => passes).filter((pass) => isSameCheck(pass, failure.check) && !isUnordered(failure, pass.commit));
  /** The passes that the failures of a check hold, as far as they say something about this one: of one that ended, a pass held for another is not its end, or it was not known to come after it. */
  const passesHeld = (failure: Placed): PlacedPass[] =>
    held.filter(({ row }) => isSameCheck(row, failure.check)).flatMap(({ id, row }) => {
      const passes = passesHeldBy(row);
      if (failure.id === undefined || id === failure.id) return passes;
      const hasEnded = heldById.get(failure.id)!.nextPass !== null;
      return passes.filter((pass) => compareOnBranch(pass, position(failure)) <= 0 || (!hasEnded && (pass.place ?? 0) > unorderedTo(failure.id) && !isUnordered(failure, pass.commit)));
    });
  const around = (failure: Placed): Pick<Origin, "nextPass" | "lastPass"> =>
    passesAround(position(failure), [...passesRead(failure).map(({ commit, at }) => ({ commit, at, place: placeOf(commit) })), ...passesHeld(failure)]);
  /** Whether what ran on a commit is known since the failures held came: it was read, by this poll or, as its checks did not change, an earlier one. */
  const isKnown = (commit: BaseCommit): boolean => reads.isRead(commit) || !isStillOwed.has(commit.commit);
  /** Whether a pass is the first after a failure: every commit between the two is known. */
  const isFirstPass = (failure: Placed, pass: PlacedPass, isKnownOf: (commit: BaseCommit) => boolean): boolean => commits.slice(newerThan(pass.place ?? 0) + 1, failure.index).every(isKnownOf);
  /** The commits that a next pass was not looked for on, or whose pass may not be the first: still new to the next poll. */
  const missed = new Set<string>();
  /** The first pass after a failure; null while it may not be the first, and its commit is then read again. */
  const nextPassOf = (failure: Placed, isKnownOf = isKnown): PlacedPass | null => {
    const { nextPass } = around(failure);
    if (nextPass === null || isFirstPass(failure, nextPass, isKnownOf)) return nextPass;
    if (reads.of(nextPass.commit) !== undefined) missed.add(nextPass.commit);
    return null;
  };
  /** Reads along these commits until one has a pass of the failure's check. `lookedTo` is the last one read, null for none; `isDone` is false when the one after it could not be. */
  const search = async (failure: Placed, along: readonly BaseCommit[]): Promise<{ isDone: boolean; isFound: boolean; lookedTo: string | null }> => {
    let lookedTo: string | null = null;
    for (const [index, { commit }] of along.entries()) {
      if (!(await reads.reach(along.slice(index)))) return { isDone: false, isFound: false, lookedTo };
      if (passesRead(failure).some((pass) => pass.commit === commit)) return { isDone: true, isFound: true, lookedTo };
      lookedTo = commit;
    }
    return { isDone: true, isFound: false, lookedTo };
  };
  /** Looks for the last pass before a failure, among the commits older than the one at `from`. */
  const lookBack = async (failure: Placed, from = failure.index): Promise<LastPass> => {
    const { isDone, isFound, lookedTo } = await search(failure, commits.slice(from + 1, failure.index + 1 + BASE_LOOK_BACK_COMMITS_MAX));
    return { lastPass: isFound ? around(failure).lastPass : null, lookedTo: isDone ? null : (lookedTo ?? commits[from]!.commit) };
  };

  for (const failure of held.filter(isStanding)) {
    const { nextPass } = around(failure);
    if (nextPass !== null && !isFirstPass(failure, nextPass, isKnown)) await search(failure, commits.slice(0, failure.index).toReversed().filter((commit) => !isKnown(commit)));
  }

  const mergedWith = pullRequestsOf(store, on, commits);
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
    const { nextPass: nearest, lastPass: nearestLast } = around(failure);
    const nextPass = isStanding(failure) ? nextPassOf(failure) : nearest;
    const { lastPass: heldLast, lastPassPlace } = failure.row;
    // Of a commit that is not in the history, no commit there is known to come before it.
    const found = indexOf.has(failure.check.headCommit) ? nearestLast : heldLast && { ...heldLast, place: lastPassPlace };
    const lookedTo = searching.get(failure.id) ?? null;
    const lastPass = lookedTo !== null && found !== null && (found.place ?? 0) < placeOf(lookedTo) ? null : found;
    const isSame = lastPass === null || (failure.row.lastPass?.commit === lastPass.commit && failure.row.lastPass.at === lastPass.at);
    const pullRequestIds = isSame || !indexOf.has(failure.check.headCommit) ? store.failedChecks.pullRequestsTiedTo(failure.id) : mergedIn(failure.index, newerThan(lastPass.place ?? 0));
    return { nextPass, lastPass, lookedTo: lastPass === null ? lookedTo : null, pullRequestIds };
  };

  const origins = new Map<string, { failure: NewFailedCheck; placed: Placed; origin: Origin; hasPassed: boolean }>();
  /** The failure of the same check before this one with no pass between them, which the search for the last pass can go by; null when it may have passed since. */
  const failureBefore = (failure: Placed): { index: number; origin: Origin } | null => {
    const earlier = [
      ...held.filter(isStanding).map((each) => ({ placed: each as Placed, origin: () => originOf(each), isHeld: true })),
      ...[...origins.values()].map((each) => ({ placed: each.placed, origin: () => each.origin, isHeld: false })),
    ]
      .filter((each) => isSameCheck(each.placed.check, failure.check) && !isUnordered(each.placed, failure.check.headCommit) && compareOnBranch(position(each.placed), position(failure)) < 0)
      .sort((a, b) => compareOnBranch(position(b.placed), position(a.placed)))[0];
    if (earlier === undefined) return null;
    // Every commit whose checks changed since a held failure was read for its pass; of one found now, only those read by this poll were.
    const between = commits.slice(failure.index, earlier.placed.index + 1);
    if (!between.every((commit) => reads.isRead(commit) || (earlier.isHeld && !isStillOwed.has(commit.commit)))) return null;
    const { lastPass } = around(failure);
    const passedSince = lastPass !== null && (compareOnBranch(lastPass, position(earlier.placed)) > 0 || isUnordered(earlier.placed, lastPass.commit));
    return passedSince ? null : { index: earlier.placed.index, origin: earlier.origin() };
  };

  const fresh = [...done]
    .flatMap((commit) => reads.of(commit)!.failed.filter((check) => !store.failedChecks.isHeld(check)))
    .map((failure) => ({ failure, placed: placed({ ...failure, workflow: failure.workflow ?? null }, placeOf(failure.headCommit)) }))
    .sort((a, b) => compareOnBranch(position(a.placed), position(b.placed)));
  for (const { failure, placed: at } of fresh) {
    const own = around(at);
    const newer = commits.slice(0, at.index);
    if (own.nextPass?.commit !== failure.headCommit && !(await search(at, newer.toReversed())).isDone) {
      for (const commit of newer) if (!reads.isRead(commit)) missed.add(commit.commit);
    }
    const before = failureBefore(at);
    const { lastPass, lookedTo } = before?.origin ?? (own.lastPass?.commit === failure.headCommit ? { lastPass: own.lastPass, lookedTo: null } : await lookBack(at));
    // With no last pass known, only the commit's own pull request surely merged since.
    const pullRequestIds = lastPass === null ? mergedIn(at.index, at.index + 1) : before === null ? mergedIn(at.index, newerThan(lastPass.place ?? 0)) : [...before.origin.pullRequestIds, ...mergedIn(at.index, before.index)];
    const hasPassed = around(at).nextPass !== null;
    origins.set(failure.remoteId, { failure, placed: at, hasPassed, origin: { nextPass: nextPassOf(at, (commit) => reads.isRead(commit)), lastPass, lookedTo, pullRequestIds } });
  }

  const isPast = ({ endedAt, headCommit }: NewFailedCheck, hasPassed: boolean): boolean =>
    hasPassed || (endedAt !== null && Date.parse(endedAt) < Date.parse(firstReadAt) && headCommit !== commits[0]!.commit);
  const running = Object.fromEntries(
    commits.flatMap(({ commit, isWhole }): [string, Retry][] => {
      const before = state.running[commit];
      const read = reads.of(commit);
      if (read === undefined) return before === undefined ? [] : [[commit, before]];
      if (!read.isRunning) return [];
      const since = before?.since ?? now.toISOString();
      return [[commit, { since, last: isWhole ? since : now.toISOString() }]];
    }),
  );
  /** The commits on which the check of a failure ran without ending it, by the last read of each. */
  const ranOn = ({ id, name, workflow }: Pick<FailedCheck, "id" | "name" | "workflow">): string[] =>
    commits.flatMap(({ commit }) => {
      const read = reads.of(commit);
      const hasRun = read === undefined ? state.ran[id]?.includes(commit) === true : read.failed.some((each) => isSameCheck(each, { name, workflow }));
      return hasRun ? [commit] : [];
    });
  const heldOrigins = new Map(
    held
      .filter((failure) => !failure.row.noPass && (searching.has(failure.id) || passesRead(failure).length > 0 || (isStanding(failure) && around(failure).nextPass !== null)))
      .map((failure) => [failure.id, originOf(failure)]),
  );
  const results = Object.fromEntries(
    commits.flatMap(({ commit, checks }): [string, string][] => {
      const kept = missed.has(commit) ? undefined : isStillOwed.has(commit) && !done.has(commit) ? state.results[commit] : checks;
      return kept === null || kept === undefined ? [] : [[commit, kept]];
    }),
  );
  const unproven = state.unproven.filter((commit) => indexOf.has(commit) && reads.of(commit) === undefined);
  /** Whether it is known which checks ran on each commit of the history; a check that still runs, which a read does not name, is waited for a day. */
  const isAllKnown = unproven.length === 0 && commits.every(({ commit, checks }) => (checks === null || results[commit] === checks) && !(running[commit] !== undefined && isWaitedFor(running[commit].since, now)));
  /** Whether no commit of the history ran the check of these failures, the last of it that stand, though enough are there and all came after them. */
  const isGone = (standing: readonly (typeof held)[number][]): boolean => {
    const { check } = standing.at(-1)!;
    const isAfter = ({ id, place, row }: (typeof held)[number]): boolean => !unordered.has(id) && !indexOf.has(row.headCommit) && commits.every(({ commit }) => placeOf(commit) > Math.max(place, unorderedTo(id)));
    const hasResult = (): boolean => reads.all().some(({ passes, failed }) => [...passes, ...failed].some((each) => isSameCheck(each, check)));
    return commits.length >= goneAfterCommits && isAllKnown && !hasResult() && standing.every((failure) => isAfter(failure) && ranOn(failure.row).length === 0);
  };
  const standing = held.filter((failure) => isStanding(failure) && (heldOrigins.get(failure.id)?.nextPass ?? null) === null);
  const gone = [...Map.groupBy(standing, ({ row: { name, workflow } }) => JSON.stringify([name, workflow])).values()].filter(isGone);
  store.transaction(() => {
    const actor = syncerActor(null);
    for (const { id, place, row } of held.filter(isStanding)) {
      const newest = unordered.get(id);
      if (newest !== undefined && placeOf(newest) > Math.max(place, row.nextPassPlace ?? 0)) store.failedChecks.recordUnordered(actor, id, placeOf(newest));
    }
    const searches: Record<string, string> = {};
    const keepOrigin = (id: string, { nextPass, lastPass, lookedTo }: Origin): void => {
      store.failedChecks.recordPasses(actor, id, { nextPass, lastPass, noPass: false });
      if (lookedTo !== null) searches[id] = lookedTo;
    };
    for (const [id, origin] of heldOrigins) {
      keepOrigin(id, origin);
      store.failedChecks.setPullRequests(actor, id, origin.pullRequestIds);
    }
    for (const failures of gone) store.failedChecks.endWithoutPass(actor, failures.map(({ id }) => id));
    const found = [...origins.values()];
    store.failedChecks.recordBaseFailures(
      actor,
      on,
      found.map(({ failure, placed: { place }, origin, hasPassed }): NewBranchFailure => ({ ...failure, commitPlace: place, pullRequestIds: origin.pullRequestIds, ...(isPast(failure, hasPassed) ? { past: true } : {}) })),
    );
    const added = found.length === 0 ? [] : store.failedChecks.unendedBaseFailures(on).filter(({ remoteId }) => origins.has(remoteId));
    const ids = new Map(added.map((check) => [check.remoteId, check.id]));
    for (const { failure, origin } of found) {
      const id = ids.get(failure.remoteId);
      if (id !== undefined) keepOrigin(id, origin);
    }
    const ran = Object.fromEntries([...standing.filter((failure) => !gone.flat().includes(failure)).map(({ row }) => row), ...added].flatMap((check) => {
      const commitsRanOn = ranOn(check);
      return commitsRanOn.length === 0 ? [] : [[check.id, commitsRanOn]];
    }));
    keep({ branch: history.branch, checked: commits.some(({ checks }) => checks !== null), places: Object.fromEntries(places), results, running, searches, ran, unproven, unordered: Object.fromEntries(unordered), ...reads.kept(commits) }, reads.failure, firstReadAt);
  });
}

/** The record ids of the pull requests whose merge put each commit on the base branch, of those the record holds. */
function pullRequestsOf(store: Store, on: RemoteBranch, commits: readonly BaseCommit[]): Map<string, string[]> {
  const merged = store.failedChecks.mergedInto(on, { remoteIds: commits.flatMap(({ pullRequest }) => pullRequest ?? []), commits: commits.map(({ commit }) => commit) });
  return new Map(commits.map(({ commit, pullRequest }) => [commit, merged.filter((each) => each.mergeCommit === commit || (pullRequest !== null && each.remoteId === pullRequest)).map(({ id }) => id)]));
}

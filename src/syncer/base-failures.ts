// The failed checks of a repo's base branch, after a merge, a push or on a schedule: what no pull request's own read sees.
// The branch's newest commits come with a poll's batched ask, with the result of each, and only those whose result calls for
// it are read in detail, by the reads of failed-checks.ts. A failure is recorded with the passes of its check around it and
// the pull requests merged since the last one.
import { type CheckPass, emptySyncRow, type FailedCheck, type NewBranchFailure, type NewFailedCheck, type RemoteBranch, type Store, type SyncRow } from "../engine/index.ts";
import { type CheckResult, type CommitChecks, commitTurns, endOfAsk, isSameCheck, isWaitedFor, keepPending, CHECK_FIELDS_ROW, lackedFieldsOf, passesAround, pendingOf, readCommitChecks, stillBehind, waitLasts } from "./failed-checks.ts";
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
type BaseState = {
  branch: string;
  /** Whether a commit of the last history had a check, so a poll with no batched ask asks for the history by itself. */
  checked: boolean;
  /** The result of each commit when it was last dealt with; one that differs now is new. */
  results: Record<string, string>;
  /** When a read first found a check still running on a commit, by commit, until a read finds none. */
  running?: Record<string, string>;
  /** The commits whose read failed, the longest ago first. */
  behind: string[];
  /** Set when the remote rejected the batched ask with the history in it: the next poll asks for it apart, or not at all. */
  apart?: true;
};

const rowOf = (store: Store, remote: string): SyncRow | undefined => store.mirror.syncRows(remote).find((row) => row.list === BASE_FAILURES_ROW);

/** What the row holds of a branch; nothing when it is of another branch, missing or unreadable. */
function heldState(row: SyncRow | undefined, branch: string): { state: BaseState; firstReadAt: string | null } {
  try {
    const state = JSON.parse(row?.resume ?? "null") as BaseState | null;
    if (state?.branch === branch) return { state, firstReadAt: row!.fullPassAt };
  } catch {
    // Read as a branch not read before.
  }
  return { state: { branch, checked: false, results: {}, behind: [] }, firstReadAt: null };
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
/** What is recorded of a failure beside itself. */
type Origin = { nextPass: CheckPass | null; lastPass: CheckPass | null; pullRequestIds: string[] };

/**
 * Reads the failed checks of the base branch and the passes of those held into the record. Only a commit whose result is new is read:
 * a red or running one, and any while a held failure of its age or older has no later pass; and the newest one at each poll while it is
 * not green; and one with checks still running when it was read, at each poll until they ended, for a day at most. At most
 * COMMIT_CHECKS_BATCH a poll, the newest first, and one whose last read failed; the others are still new to the next poll. Each commit of
 * the history is read once a poll at most, also in the search for passes. A failed ask is kept on the row and never thrown.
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
  const isOwed = ({ commit, checks }: BaseCommit, at: number): boolean => {
    const isNewResult = checks !== null && state.results[commit] !== checks;
    const runningSince = state.running?.[commit];
    // A failure that comes late turns a green result red, so a green one is waited for only for a pass.
    if (runningSince !== undefined && isWaitedFor(runningSince, now) && (checks !== "success" || at <= oldestHeld)) return true;
    return checks === "success" ? isNewResult && at <= oldestHeld : isNewResult || (at === 0 && checks !== null);
  };
  const owed = commits.filter(isOwed).map(({ commit }) => commit);

  const read = new Map<string, CommitChecks>();
  let stopped: Refusal | null = null;
  let firstFailure: Refusal | null = null;
  const isRead = (commit: BaseCommit): boolean => commit.checks === null || read.has(commit.commit);
  /** Reads these commits in one request; false when it failed. After a wait, or no answer at all, nothing more is asked. */
  const readAll = async (wanted: readonly BaseCommit[]): Promise<boolean> => {
    if (stopped !== null) return false;
    const answer = await readCommitChecks({ repo, ask, now: clock(), of: { ids: wanted.map(({ id }) => id) }, ...lackedFieldsOf(store, remote) });
    if (answer.failure !== null) {
      firstFailure = answer.failure.waitUntil !== null ? answer.failure : (firstFailure ?? answer.failure);
      if (!answer.answered || answer.failure.waitUntil !== null) stopped = answer.failure;
      return false;
    }
    for (const { commit } of wanted) read.set(commit, answer.commits.get(commit) ?? { failed: [], passes: [], checks: null, isRunning: false });
    return true;
  };

  const done = new Set<string>();
  const failed = new Set<string>();
  for (const turn of commitTurns(owed, state.behind)) {
    if (stopped !== null) break;
    const isGood = await readAll(turn.map((commit) => commits[places.get(commit)!]!));
    for (const commit of turn) (isGood ? done : failed).add(commit);
  }

  const oldestFirst = commits.map(({ commit }) => commit).reverse();
  const passesOf = (check: Placed["check"]): CheckResult[] => [...read.values()].flatMap(({ passes }) => passes).filter((pass) => isSameCheck(pass, check));
  const around = (check: Placed["check"]): Pick<Origin, "nextPass" | "lastPass"> => passesAround(check, passesOf(check), oldestFirst);
  /** Reads along these commits until one has a pass of the check; false when a read failed. */
  const search = async (check: Placed["check"], along: readonly BaseCommit[], within = along.length): Promise<boolean> => {
    for (const [index, commit] of along.slice(0, within).entries()) {
      if (!isRead(commit) && !(await readAll(along.slice(index).filter((each) => !isRead(each)).slice(0, COMMIT_CHECKS_BATCH)))) return false;
      if (read.get(commit.commit)?.passes.some((pass) => isSameCheck(pass, check)) === true) return true;
    }
    return true;
  };

  const origins = new Map<string, { failure: NewFailedCheck; origin: Origin }>();
  const endedAt = (check: Placed["check"]): number => Date.parse(check.endedAt ?? check.createdAt);
  /** The failure of the same check before this one with no pass between them, which the search for the last pass can go by; null when it may have passed since. */
  const failureBefore = ({ check, at }: Placed): { place: number; origin: Pick<Origin, "lastPass" | "pullRequestIds"> } | null => {
    const earlier = [
      ...held.map((each) => ({ ...placed(each), origin: () => ({ lastPass: each.lastPass, pullRequestIds: store.failedChecks.pullRequestsTiedTo(each.id) }), isHeld: true })),
      ...[...origins.values()].map(({ failure: each, origin }) => ({ ...placed(asPlaced(each)), origin: () => origin, isHeld: false })),
    ]
      .filter((each) => isSameCheck(each.check, check) && (each.at > at || (each.at === at && endedAt(each.check) < endedAt(check))))
      .sort((a, b) => a.at - b.at || endedAt(b.check) - endedAt(a.check))[0];
    if (earlier === undefined) return null;
    // Every commit that had a result since a held failure was read for its pass; of one found now, only those read by this poll were.
    const between = commits.slice(at, earlier.at + 1);
    if (!between.every((commit) => isRead(commit) || (earlier.isHeld && !owed.includes(commit.commit)))) return null;
    const { lastPass } = around(check);
    const passedSince = lastPass !== null && passesAround(earlier.check, [{ ...lastPass, name: check.name }], oldestFirst).nextPass !== null;
    return passedSince ? null : { place: earlier.at, origin: earlier.origin() };
  };

  const mergedWith = pullRequestsOf(store, on, commits);
  const isNew = (check: NewFailedCheck): boolean => !store.failedChecks.isHeld(check);
  const fresh = [...done]
    .flatMap((commit) => read.get(commit)!.failed.filter(isNew))
    .map((check) => ({ failure: check, ...placed(asPlaced(check)) }))
    .sort((a, b) => b.at - a.at || endedAt(a.check) - endedAt(b.check));
  for (const { failure: check, at, ...rest } of fresh) {
    const { headCommit } = check;
    if (failed.has(headCommit)) continue;
    const own = around(rest.check);
    let isFound = own.nextPass?.commit === headCommit || (await search(rest.check, commits.slice(0, at).reverse()));
    const before = isFound ? failureBefore({ check: rest.check, at }) : null;
    if (isFound && before === null && own.lastPass?.commit !== headCommit) isFound = await search(rest.check, commits.slice(at + 1), BASE_LOOK_BACK_COMMITS_MAX);
    if (!isFound) {
      failed.add(headCommit);
      done.delete(headCommit);
      continue;
    }
    const { nextPass, lastPass } = around(rest.check);
    const mergedIn = (from: number, to: number): string[] => commits.slice(from, to).flatMap(({ commit }) => mergedWith.get(commit) ?? []);
    const known = before === null ? lastPass : before.origin.lastPass;
    const pullRequestIds = known === null ? mergedIn(at, at + 1) : before === null ? mergedIn(at, places.get(known.commit)!) : [...before.origin.pullRequestIds, ...mergedIn(at, before.place)];
    origins.set(check.remoteId, { failure: check, origin: { nextPass, lastPass: known, pullRequestIds } });
  }

  const isPast = ({ endedAt: ended, headCommit }: NewFailedCheck, { nextPass }: Origin): boolean =>
    (nextPass !== null && nextPass.commit !== headCommit) || (ended !== null && Date.parse(ended) < Date.parse(firstReadAt) && (nextPass !== null || headCommit !== commits[0]!.commit));
  const results = Object.fromEntries(
    commits.flatMap(({ commit, checks }): [string, string][] => {
      const kept = owed.includes(commit) && !done.has(commit) ? state.results[commit] : checks;
      return kept === null || kept === undefined ? [] : [[commit, kept]];
    }),
  );
  const running = Object.fromEntries(
    commits.flatMap(({ commit, checks }): [string, string][] => {
      const since = state.running?.[commit];
      const isEnded = read.has(commit) ? read.get(commit)!.isRunning === false && !failed.has(commit) : checks === "success" && !owed.includes(commit);
      if (isEnded) return [];
      return since !== undefined ? [[commit, since]] : read.get(commit)?.isRunning === true ? [[commit, now.toISOString()]] : [];
    }),
  );
  store.transaction(() => {
    const recorded = [...origins.values()].filter(({ failure: check }) => done.has(check.headCommit));
    for (const check of held) store.failedChecks.recordPasses(syncerActor(null), check.id, { nextPass: around(check).nextPass, lastPass: null, noPass: false });
    store.failedChecks.recordBaseFailures(
      syncerActor(null),
      on,
      recorded.map(({ failure: check, origin }): NewBranchFailure => ({ ...check, pullRequestIds: origin.pullRequestIds, ...(isPast(check, origin) ? { past: true } : {}) })),
    );
    const ids = new Map(recorded.length === 0 ? [] : store.failedChecks.unendedBaseFailures(on).map((check) => [check.remoteId, check.id]));
    for (const { failure: check, origin } of recorded) {
      const id = ids.get(check.remoteId);
      if (id !== undefined) store.failedChecks.recordPasses(syncerActor(null), id, { nextPass: origin.nextPass, lastPass: origin.lastPass, noPass: false });
    }
    const next = { branch: history.branch, checked: commits.some(({ checks }) => checks !== null), results, running, behind: stillBehind(state.behind, owed, done, failed) };
    keep(next, firstFailure, firstReadAt);
  });
}

/** A failure as the search for its passes takes it; one with no end is as old as any. */
const asPlaced = (check: NewFailedCheck): Placed["check"] => ({ name: check.name, workflow: check.workflow ?? null, headCommit: check.headCommit, endedAt: check.endedAt, createdAt: new Date(0).toISOString() });

/** The record ids of the pull requests whose merge put each commit on the base branch, of those the record holds. */
function pullRequestsOf(store: Store, on: RemoteBranch, commits: readonly BaseCommit[]): Map<string, string[]> {
  const merged = store.failedChecks.mergedInto(on, { remoteIds: commits.flatMap(({ pullRequest }) => pullRequest ?? []), commits: commits.map(({ commit }) => commit) });
  return new Map(commits.map(({ commit, pullRequest }) => [commit, merged.filter((each) => each.mergeCommit === commit || (pullRequest !== null && each.remoteId === pullRequest)).map(({ id }) => id)]));
}

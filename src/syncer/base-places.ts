// The places of a base branch's commits: whole numbers that grow with each newer commit, by which the record orders a check's results.
import type { FailedCheck } from "../engine/index.ts";
import type { BaseCommit } from "./types.ts";

/** How many places are left free before a history that holds no commit known before, for the older commits it does not show and a rewritten branch may bring back. */
const PLACES_LEFT_FREE = 1_000_000;

/** The places that the failures the record holds name, by commit: their own and those of the passes around them. */
function placesRecorded(recorded: readonly FailedCheck[]): Map<string, number> {
  const places = new Map<string, number>();
  for (const { headCommit, commitPlace, nextPass, nextPassPlace, lastPass, lastPassPlace } of recorded) {
    for (const [commit, place] of [[headCommit, commitPlace], [nextPass?.commit, nextPassPlace], [lastPass?.commit, lastPassPlace]] as const) {
      if (commit !== undefined && place !== null) places.set(commit, place);
    }
  }
  return places;
}

/**
 * After a lost row: the newest of these commits, the newest first, whose order to a failure whose own commit is not among them is not known; nor
 * is that of those older than it. A commit that the record names with a later place than the failure's shows that it and all newer ones are
 * newer, but not one up to the place the record keeps as not ordered either. For a failure that ended it is the newest of all, as its end is known
 * and nothing found now can change it. Null when all are newer, or when the failure's commit is among them.
 */
export function newestUnordered(failure: Pick<FailedCheck, "headCommit" | "commitPlace" | "nextPass" | "nextPassPlace">, commits: readonly BaseCommit[], recorded: readonly FailedCheck[]): string | null {
  if (commits.some(({ commit }) => commit === failure.headCommit)) return null;
  if (failure.nextPass !== null) return commits[0]?.commit ?? null;
  const places = placesRecorded(recorded);
  const from = Math.max(failure.commitPlace ?? 0, failure.nextPassPlace ?? 0);
  const oldestNewer = commits.findLastIndex(({ commit }) => (places.get(commit) ?? -Infinity) > from);
  return commits[oldestNewer + 1]?.commit ?? null;
}

/**
 * The place of each of these commits, the newest first, on their branch. A commit keeps the place it has in `kept`, those of the last history, or
 * in a failure the record holds, where the commit or a pass's is named. One newer than all of those comes after every place known, also after
 * those of commits a rewritten branch no longer has. One without a place that is older than one with it, as after a lost row, takes the nearest
 * free place before that.
 */
export function placesOf(commits: readonly BaseCommit[], kept: Readonly<Record<string, number>>, recorded: readonly FailedCheck[]): Map<string, number> {
  const known = new Map([...Object.entries(kept), ...placesRecorded(recorded)]);
  const taken = new Set(known.values());
  const newestKnown = commits.findIndex(({ commit }) => known.has(commit));
  let before = [...taken].reduce((highest, place) => Math.max(highest, place), 0) + (newestKnown === -1 ? PLACES_LEFT_FREE + commits.length : newestKnown) + 1;
  const places = new Map<string, number>();
  for (const { commit } of commits) {
    let place = known.get(commit) ?? Infinity;
    if (place >= before) {
      place = before - 1;
      while (taken.has(place)) place -= 1;
    }
    places.set(commit, place);
    before = place;
  }
  return places;
}

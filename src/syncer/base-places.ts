// The places of a base branch's commits: whole numbers that grow with each newer commit, by which the record orders a check's results.
import type { FailedCheck } from "../engine/index.ts";
import type { BaseCommit } from "./types.ts";

/** How many places are left free before a history that holds no commit known before, for the older commits it does not show and a rewritten branch may bring back. */
const PLACES_LEFT_FREE = 1_000_000;

/**
 * The place of each of these commits, the newest first, on their branch. A commit keeps the place it has in `kept`, those of the last history, or
 * in a failure the record holds, where the commit or a pass's is named. One newer than all of those comes after every place known, also after
 * those of commits a rewritten branch no longer has. One without a place that is older than one with it, as after a lost row, takes the nearest
 * free place before that.
 */
export function placesOf(commits: readonly BaseCommit[], kept: Readonly<Record<string, number>>, recorded: readonly FailedCheck[]): Map<string, number> {
  const known = new Map(Object.entries(kept));
  for (const { headCommit, commitPlace, nextPass, nextPassPlace, lastPass, lastPassPlace } of recorded) {
    for (const [commit, place] of [[headCommit, commitPlace], [nextPass?.commit, nextPassPlace], [lastPass?.commit, lastPassPlace]] as const) {
      if (commit !== undefined && place !== null) known.set(commit, place);
    }
  }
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

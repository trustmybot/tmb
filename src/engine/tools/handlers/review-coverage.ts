// Which commits the record lets through: a pass or a waiver on a feature branch's exact commit,
// and each commit an old task's own review or waiver covers. The push gate reads the same coverage.
import type { Review, Store } from "../../record/index.ts";
import type { Waiver } from "./review-inputs.ts";
import { oldTaskCoveredCommits } from "./old-tasks.ts";

/** Every waiver of a feature branch's review, oldest first, with the feature branch id it names. */
export function allWaivers(store: Store): (Waiver & { featureId: string })[] {
  const names = new Map(store.listFeatures().map((feature) => [feature.id, feature.name]));
  return store
    .listWaivers()
    .filter((waiver) => waiver.featureId !== null)
    .map((waiver) => ({
      id: waiver.id,
      featureId: waiver.featureId!,
      feature: names.get(waiver.featureId!) ?? waiver.featureId!,
      commit: waiver.commitSha,
      reason: waiver.reason,
      by: waiver.createdBy,
      at: waiver.createdAt,
    }));
}

/**
 * Whether the record lets `commit` of a feature branch through: the newest review on that exact
 * commit is a pass, or the Human waived the review on it. A waiver is the Human's call, so a
 * fail does not undo it.
 */
export function coverageAt(reviews: readonly Review[], waivers: readonly { commit: string }[], commit: string): "review" | "waiver" | null {
  if (waivers.some((waiver) => waiver.commit === commit)) return "waiver";
  const newest = reviews.filter((review) => review.commitSha === commit).at(-1);
  return newest?.verdict === "pass" ? "review" : null;
}

/**
 * Whether a pass or a waiver covered a commit of the feature branch's current round, since it was
 * made or last reopened: a pull request may then hold the branch, known to tmb or not.
 */
export function coveredThisRound(store: Store, featureId: string): boolean {
  const reopened = store.history(featureId).findLast((event) => event.type === "updated" && event.data.reopened === true)?.id ?? "";
  const covers = [...store.listFeatureReviews(featureId).filter((review) => review.verdict === "pass"), ...allWaivers(store).filter((waiver) => waiver.featureId === featureId)];
  return covers.some((cover) => store.history(cover.id)[0]!.id > reopened);
}

/** Every commit the record lets through the push gate: each feature branch commit a pass or a waiver covers, and each commit an old task's own review or waiver covers. */
export function coveredCommits(store: Store): string[] {
  const waivers = allWaivers(store);
  const commits = new Set([...waivers.map((waiver) => waiver.commit), ...oldTaskCoveredCommits(store)]);
  const byFeature = new Map<string, Review[]>();
  for (const review of store.listReviews()) {
    if (review.featureId === null || review.commitSha === null) continue;
    byFeature.set(review.featureId, [...(byFeature.get(review.featureId) ?? []), review]);
  }
  for (const reviews of byFeature.values()) {
    for (const commit of new Set(reviews.map((review) => review.commitSha!))) {
      if (coverageAt(reviews, [], commit) === "review") commits.add(commit);
    }
  }
  return [...commits];
}

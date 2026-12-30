// The starts a planner may name when its spawn was denied: what the gate would let start now.
import { featureBriefOf, nameSpawn, panelWaitsAt, type SpawnCandidate, type SpawnNamer, takesReview, worktreeReady } from "../tools/handlers/index.ts";
import { openProjectStore } from "../workspace/index.ts";
import { type Feature, IN_PROGRESS, type Store } from "../record/index.ts";

/**
 * The brief of a feature branch that waits for a review, null for one that does not. It waits when it takes a review and
 * a host has a part in the panel at its tip, or a finding a panel reported is not settled (panelWaitsAt), or, with no panel
 * at its tip, it has work on it and no review or waiver there.
 */
export function briefToReview(store: Store, projectDir: string, feature: Feature): ReturnType<typeof featureBriefOf> | null {
  if (!takesReview(feature)) return null;
  const brief = featureBriefOf(store, projectDir, feature);
  const waits = panelWaitsAt(store, feature, brief.tip) ?? (brief.groups.length > 0 && !brief.covered && !brief.reviews.some((review) => review.commit === brief.tip));
  return waits ? brief : null;
}

/** Whether a feature branch waits for a review (briefToReview). */
export const waitsForReview = (store: Store, projectDir: string, feature: Feature): boolean => briefToReview(store, projectDir, feature) !== null;

/**
 * Up to `limit` starts the gate would allow now, workers first: tasks in progress with a ready worktree
 * and no open worker run, then feature branches that wait for a review. Empty when the record cannot be
 * read. Never throws.
 */
export function startableSpawns(projectDir: string, limit: number): SpawnCandidate[];
export function startableSpawns(projectDir: string, limit: number, namer: SpawnNamer): (SpawnCandidate & { name: string })[];
export function startableSpawns(projectDir: string, limit: number, namer?: SpawnNamer): SpawnCandidate[] {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return [];
  const { store } = opened;
  try {
    const found: SpawnCandidate[] = [];
    for (const task of store.listTasks(IN_PROGRESS)) {
      if (worktreeReady(task) && store.openRuns("worker", task.id).length === 0 && store.questions.shownOn({ taskId: task.id }) === null) found.push({ kind: "task", id: task.id, title: task.title });
    }
    for (const feature of [...store.listFeatures("open"), ...store.listFeatures("pr_open"), ...store.listFeatures("approved")]) {
      if (found.length >= limit) break;
      if (!waitsForReview(store, projectDir, feature)) continue;
      if (store.openRuns("reviewer").some((run) => run.featureId === feature.id) || store.questions.shownOn({ featureId: feature.id }) !== null) continue;
      found.push({ kind: "feature", id: feature.id, title: feature.name });
    }
    return found.slice(0, limit).map((candidate) => namer === undefined ? candidate : { ...candidate, name: nameSpawn(store, namer, candidate) });
  } catch {
    return [];
  } finally {
    store.close();
  }
}

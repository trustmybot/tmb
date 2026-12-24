// The starts a planner may name when its spawn was denied: what the gate would let start now.
import { featureBriefOf, takesReview, worktreeReady } from "../tools/handlers/index.ts";
import { openProjectStore } from "../workspace/index.ts";
import { type Feature, IN_PROGRESS, type Store } from "../record/index.ts";

/** What a start may name: a task for a worker, a feature branch for a reviewer, with the title the record gives it. */
export type SpawnCandidate = { kind: "task" | "feature"; id: string; title: string };

/** Whether a feature branch waits for a review: it takes one, has work on it, and has no review or waiver at its tip. */
export function waitsForReview(store: Store, projectDir: string, feature: Feature): boolean {
  if (!takesReview(feature)) return false;
  const brief = featureBriefOf(store, projectDir, feature);
  return brief.groups.length > 0 && !brief.covered && !brief.reviews.some((review) => review.commit === brief.tip);
}

/**
 * Up to `limit` starts the gate would allow now, workers first: tasks in progress with a ready worktree
 * and no open worker run, then feature
 * branches with work on them and no review or waiver at their tip. Empty when the record cannot be
 * read. Never throws.
 */
export function startableSpawns(projectDir: string, limit: number): SpawnCandidate[] {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return [];
  const { store } = opened;
  try {
    const found: SpawnCandidate[] = [];
    for (const task of store.listTasks(IN_PROGRESS)) {
      if (worktreeReady(task) && store.openRuns("worker", task.id).length === 0) found.push({ kind: "task", id: task.id, title: task.title });
    }
    for (const feature of [...store.listFeatures("open"), ...store.listFeatures("pr_open"), ...store.listFeatures("approved")]) {
      if (found.length >= limit) break;
      if (!waitsForReview(store, projectDir, feature)) continue;
      if (store.openRuns("reviewer").some((run) => run.featureId === feature.id)) continue;
      found.push({ kind: "feature", id: feature.id, title: feature.name });
    }
    return found.slice(0, limit);
  } catch {
    return [];
  } finally {
    store.close();
  }
}

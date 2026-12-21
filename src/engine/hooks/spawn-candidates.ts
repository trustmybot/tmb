// The starts a planner may name when its spawn was denied: what the gate would let start now.
import { featureBriefOf, IN_REVIEW, truestReviewOf, TRUEST, worktreeReady } from "../tools/handlers/index.ts";
import { openProjectStore } from "../workspace/index.ts";
import { IN_PROGRESS } from "../record/index.ts";

/** What a start may name: a task for a worker, a task or a feature branch for a reviewer, with the title the record gives it. */
export type SpawnCandidate = { kind: "task" | "review_task" | "feature"; id: string; title: string };

/**
 * Up to `limit` starts the gate would allow now, workers first: tasks in progress with a ready worktree
 * and no open worker run, then truest tasks in review that no review or waiver covers, then feature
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
    for (const task of store.listTasks(IN_REVIEW)) {
      if (task.reviewMode === TRUEST && !truestReviewOf(store, task).covered && store.openRuns("reviewer", task.id).length === 0) found.push({ kind: "review_task", id: task.id, title: task.title });
    }
    for (const feature of [...store.listFeatures("open"), ...store.listFeatures("pr_open"), ...store.listFeatures("approved")]) {
      if (found.length >= limit) break;
      const brief = featureBriefOf(store, projectDir, feature);
      if (brief.groups.length === 0 || brief.covered || brief.reviews.some((review) => review.commit === brief.tip)) continue;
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

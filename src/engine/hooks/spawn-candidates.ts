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
 * and feature branches that wait for review. A named spawn can retry a launch still unbound in its
 * session. A reviewer sees pending questions only for its own host. Empty when the record cannot be read.
 */
export function startableSpawns(projectDir: string, limit: number): SpawnCandidate[];
export function startableSpawns(projectDir: string, limit: number, namer: SpawnNamer, host: string, hostSessionId: string | undefined): (SpawnCandidate & { name: string })[];
export function startableSpawns(projectDir: string, limit: number, namer?: SpawnNamer, host?: string, hostSessionId?: string): SpawnCandidate[] {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return [];
  const { store } = opened;
  try {
    const found: SpawnCandidate[] = [];
    const session = host === undefined || hostSessionId === undefined ? null : store.sessionOf(host, hostSessionId)?.id ?? null;
    const add = (candidate: SpawnCandidate): void => {
      if (namer === undefined) {
        found.push(candidate);
        return;
      }
      const name = nameSpawn(store, namer, candidate);
      if (name !== undefined) {
        const named = { ...candidate, name };
        found.push(named);
      }
    };
    for (const task of store.listTasks(IN_PROGRESS)) {
      if (found.length >= limit) break;
      if (!worktreeReady(task) || store.questions.shownOn({ taskId: task.id }) !== null) continue;
      const busy = store.openRuns("worker", task.id).some((run) =>
        session === null || run.sessionId !== session || store.boundAgentId(run.id) !== null);
      if (!busy) add({ kind: "task", id: task.id, title: task.title });
    }
    for (const feature of [...store.listFeatures("open"), ...store.listFeatures("pr_open"), ...store.listFeatures("approved")]) {
      if (found.length >= limit) break;
      if (!waitsForReview(store, projectDir, feature) || store.questions.shownOn({ featureId: feature.id }, host) !== null) continue;
      const busy = store.openRuns("reviewer").some((run) => (host === undefined || run.host === host) && run.featureId === feature.id &&
        (session === null || run.sessionId !== session || store.boundAgentId(run.id) !== null));
      if (!busy) add({ kind: "feature", id: feature.id, title: feature.name });
    }
    return found;
  } catch {
    return [];
  } finally {
    store.close();
  }
}

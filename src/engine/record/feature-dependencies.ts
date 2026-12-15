// Feature branch dependencies, derived from issue links on each read and never stored (IP-13). One open
// feature branch depends on another when an issue a task of the first serves has a live blocked_by link
// to an open issue a task of the second serves, both cut in the same repo from the same base branch.
import type { Feature } from "./features.ts";
import type { Store } from "./store.ts";
import { ABANDONED, APPROVED, type IssueLinkStage, OPEN, UNCERTAIN_STAGE } from "./values.ts";

/** The feature branch states not yet merged, closed or abandoned. */
export const OPEN_FEATURE_STATES = [OPEN, APPROVED, "pr_open"] as const;

/**
 * One dependency, with the link it comes from: `issueId`, served by the dependent branch, is blocked by
 * `blockedById`, served by `feature`. An uncertain stage never permits a merge.
 */
export type FeatureDependency = { feature: string; issueId: string; blockedById: string; stage: IssueLinkStage | typeof UNCERTAIN_STAGE };

/** The open feature branches `feature` waits on, one per source link, oldest branch first; empty when it is not open. Reads only. */
export function featureDependencies(store: Store, feature: Feature): FeatureDependency[] {
  if (!isOpen(feature)) return [];
  const peers = OPEN_FEATURE_STATES.flatMap((state) => store.listFeatures(state))
    .filter((other) => other.id !== feature.id && other.repo === feature.repo && other.baseBranch === feature.baseBranch)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const servedBy = new Map<string, Feature[]>();
  for (const peer of peers) {
    for (const issueId of servedIssues(store, peer)) servedBy.set(issueId, [...(servedBy.get(issueId) ?? []), peer]);
  }
  const dependencies: FeatureDependency[] = [];
  for (const issueId of servedIssues(store, feature)) {
    const blockers = (store.getIssue(issueId)?.links ?? []).filter((link) => link.issueId === issueId && link.kind === "blocked_by");
    for (const link of blockers) {
      const owners = servedBy.get(link.targetId) ?? [];
      if (owners.length === 0 || store.getIssue(link.targetId)?.state !== OPEN) continue;
      const stage = link.stage === null ? UNCERTAIN_STAGE : link.stage;
      for (const owner of owners) dependencies.push({ feature: owner.name, issueId, blockedById: link.targetId, stage });
    }
  }
  return dependencies;
}

function isOpen(feature: Feature): boolean {
  return (OPEN_FEATURE_STATES as readonly string[]).includes(feature.state);
}

/** The issues the branch's tasks serve, abandoned tasks left out, in the order the tasks were made. */
function servedIssues(store: Store, feature: Feature): string[] {
  return [...new Set(store.listFeatureTasks(feature.id).filter((task) => task.state !== ABANDONED).map((task) => task.issueId))];
}

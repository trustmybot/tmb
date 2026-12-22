// Feature branch dependencies, derived from issue links on each read and never stored (IP-13). One open
// feature branch depends on another when an issue a task of the first serves has a blocked_by link to an
// issue a task of the second serves, both cut in the same repo from the same base branch. A prerequisite
// the record cannot show ordered or merged stays unverified, so missing evidence never reads as met.
import type { Feature } from "./features.ts";
import type { Store } from "./store.ts";
import { issueWorkDone, taskWorkDelivered } from "./issue-work.ts";
import { ABANDONED, APPROVED, CLOSED, type IssueLinkStage, OPEN, UNCERTAIN_STAGE } from "./values.ts";

/** The feature branch states not yet merged, closed or abandoned. */
export const OPEN_FEATURE_STATES = [OPEN, APPROVED, "pr_open"] as const;

/**
 * One dependency, with the link it comes from: `issueId`, served by the dependent branch, is blocked by
 * `blockedById`, served by `feature`. An uncertain stage never permits a merge.
 */
export type FeatureDependency = { feature: string; issueId: string; blockedById: string; stage: IssueLinkStage | typeof UNCERTAIN_STAGE };

/** Why the record cannot show a prerequisite is met or ordered here. */
export type UnverifiedWhy = "open_unserved" | "served_elsewhere" | "closed_unmerged";

/** A blocked_by prerequisite that draws no edge yet is not shown to be met: it keeps the branch from being cleared. */
export type UnverifiedPrerequisite = { issueId: string; blockedById: string; stage: IssueLinkStage | typeof UNCERTAIN_STAGE; why: UnverifiedWhy };

/** Each blocked_by prerequisite of the open branch, resolved: ordered behind an open branch of the same repo and base, or unverified; satisfied ones are left out. */
export type FeaturePrerequisites = { ordered: FeatureDependency[]; unverified: UnverifiedPrerequisite[] };

/** The open feature branches `feature` waits on, one per source link, oldest branch first; empty when it is not open. Reads only. */
export function featureDependencies(store: Store, feature: Feature): FeatureDependency[] {
  return featurePrerequisites(store, feature).ordered;
}

/**
 * Every blocked_by prerequisite of the open `feature`, whatever its stage. Served by another open branch of the same
 * repo and base, whatever the upstream issue's state, it is ordered behind that branch. Closed, served by no open
 * branch and with every task not abandoned merged, it is satisfied and left out. Anything else is unverified. A link
 * to an issue the branch serves itself is no prerequisite. Reads only.
 */
export function featurePrerequisites(store: Store, feature: Feature): FeaturePrerequisites {
  if (!isOpen(feature)) return { ordered: [], unverified: [] };
  const others = OPEN_FEATURE_STATES.flatMap((state) => store.listFeatures(state))
    .filter((other) => other.id !== feature.id)
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  const servedBy = new Map<string, Feature[]>();
  for (const other of others) {
    for (const issueId of servedIssues(store, other)) servedBy.set(issueId, [...(servedBy.get(issueId) ?? []), other]);
  }
  const own = servedIssues(store, feature);
  const ordered: FeatureDependency[] = [];
  const unverified: UnverifiedPrerequisite[] = [];
  for (const issueId of own) {
    const blockers = (store.getIssue(issueId)?.links ?? []).filter((link) => link.issueId === issueId && link.kind === "blocked_by" && !own.includes(link.targetId));
    for (const link of blockers) {
      const stage = link.stage === null ? UNCERTAIN_STAGE : link.stage;
      const owners = servedBy.get(link.targetId) ?? [];
      const peers = owners.filter((owner) => owner.repo === feature.repo && owner.baseBranch === feature.baseBranch);
      if (peers.length > 0) {
        for (const owner of peers) ordered.push({ feature: owner.name, issueId, blockedById: link.targetId, stage });
        continue;
      }
      const why = unverifiedWhy(store, link.targetId, owners.length > 0);
      if (why !== null) unverified.push({ issueId, blockedById: link.targetId, stage, why });
    }
  }
  return { ordered, unverified };
}

function unverifiedWhy(store: Store, upstreamId: string, servedElsewhere: boolean): UnverifiedWhy | null {
  if (servedElsewhere) return "served_elsewhere";
  if (store.getIssue(upstreamId)?.state !== CLOSED) return "open_unserved";
  return issueWorkDone(store, upstreamId) ? null : "closed_unmerged";
}
function isOpen(feature: Feature): boolean {
  return (OPEN_FEATURE_STATES as readonly string[]).includes(feature.state);
}

/** The issues with outstanding tasks on the branch, in the order the tasks were made. */
function servedIssues(store: Store, feature: Feature): string[] {
  return [...new Set(store.listFeatureTasks(feature.id).filter((task) => task.state !== ABANDONED && !taskWorkDelivered(store, task)).map((task) => task.issueId))];
}

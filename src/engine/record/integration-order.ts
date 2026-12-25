// The order in which to integrate the open feature branches (IP-14, IP-15), derived on each read and
// never stored: per repo and base branch, a topological order of their dependencies, each branch with
// whether the record's evidence clears it for the Human's merge decision and why not. Order and clearance
// are separate: a branch keeps its place whatever its reasons. It reads only: nothing is queued, merged
// or written, and no remote check or branch protection is read.
import { type FeatureDependency, type FeaturePrerequisites, featurePrerequisites, OPEN_FEATURE_STATES, type UnverifiedPrerequisite, type UnverifiedWhy } from "./feature-dependencies.ts";
import { type Feature, type Panel, panelAt } from "./features.ts";
import type { Review, Store } from "./store.ts";
import { UNCERTAIN_STAGE } from "./values.ts";

/** One open feature branch in its group's order, 1-based; ready, cleared on the record's evidence, only with no reason against it. */
export type IntegrationEntry = { feature: string; position: number; ready: boolean; reasons: string[] };

/** The open feature branches of one repo and base branch, in integration order; `nextCandidate` is the first ready one. */
export type IntegrationGroup = { repo: string | null; baseBranch: string; entries: IntegrationEntry[]; nextCandidate: string | null };

/** The commit a feature branch is at now, or null when it cannot be read. */
export type TipOf = (feature: Feature) => string | null;

/** Whether `tip` holds the current head of the feature branch's base, or null when the base cannot be read. */
export type BaseHeldBy = (feature: Feature, tip: string) => boolean | null;

/**
 * The integration order of every open feature branch, one group per repo and base branch. Within a group a
 * branch comes after each branch it depends on, ties going to the older branch, then the name. The branches
 * of a dependency cycle are listed together and are never ready; every branch outside it keeps its place.
 * Without `tipOf`, or when it gives null, no branch is ready, since coverage counts only at the tip. With
 * `baseHeldBy`, a tip that does not hold the base's current head, or whose base cannot be read, is not ready.
 */
export function integrationOrder(store: Store, tipOf?: TipOf, baseHeldBy?: BaseHeldBy): IntegrationGroup[] {
  const open = OPEN_FEATURE_STATES.flatMap((state) => store.listFeatures(state));
  const groups = new Map<string, Feature[]>();
  for (const feature of open) {
    const key = JSON.stringify([feature.repo ?? "", feature.baseBranch]);
    groups.set(key, [...(groups.get(key) ?? []), feature]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, features]) => groupOrder(store, features, tipOf, baseHeldBy));
}

function groupOrder(store: Store, features: Feature[], tipOf: TipOf | undefined, baseHeldBy: BaseHeldBy | undefined): IntegrationGroup {
  const sorted = [...features].sort(older);
  const prerequisites = new Map<string, FeaturePrerequisites>(sorted.map((feature) => [feature.name, featurePrerequisites(store, feature)]));
  const dependencies = new Map(sorted.map((feature) => [feature.name, prerequisites.get(feature.name)!.ordered]));
  const components = strongComponents(sorted, dependencies);
  const entries: IntegrationEntry[] = [];
  for (const component of orderComponents(components, dependencies)) {
    const cycle = component.length > 1;
    for (const feature of component) {
      const reasons = [
        ...(cycle ? [`cycle with ${component.filter((other) => other !== feature).map((other) => other.name).join(", ")}`] : []),
        ...coverageReasons(store, feature, tipOf?.(feature) ?? null, baseHeldBy),
        ...dependencyReasons(dependencies.get(feature.name)!),
        ...prerequisites.get(feature.name)!.unverified.map(unverifiedReason),
      ];
      entries.push({ feature: feature.name, position: entries.length + 1, ready: reasons.length === 0, reasons });
    }
  }
  const first = sorted[0]!;
  return { repo: first.repo, baseBranch: first.baseBranch, entries, nextCandidate: entries.find((entry) => entry.ready)?.feature ?? null };
}

function older(a: Feature, b: Feature): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

/** The branches each branch depends on, by name, each once. */
function upstreamOf(dependencies: Map<string, FeatureDependency[]>, feature: Feature): string[] {
  return [...new Set(dependencies.get(feature.name)!.map((dependency) => dependency.feature))].filter((name) => dependencies.has(name));
}

/** Tarjan's strongly connected components, each listed oldest first. */
function strongComponents(features: Feature[], dependencies: Map<string, FeatureDependency[]>): Feature[][] {
  const byName = new Map(features.map((feature) => [feature.name, feature]));
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: Feature[] = [];
  const onStack = new Set<string>();
  const components: Feature[][] = [];
  const visit = (feature: Feature): void => {
    index.set(feature.name, index.size);
    low.set(feature.name, index.get(feature.name)!);
    stack.push(feature);
    onStack.add(feature.name);
    for (const name of upstreamOf(dependencies, feature)) {
      if (!index.has(name)) {
        visit(byName.get(name)!);
        low.set(feature.name, Math.min(low.get(feature.name)!, low.get(name)!));
      } else if (onStack.has(name)) {
        low.set(feature.name, Math.min(low.get(feature.name)!, index.get(name)!));
      }
    }
    if (low.get(feature.name) !== index.get(feature.name)) return;
    const component: Feature[] = [];
    let member: Feature;
    do {
      member = stack.pop()!;
      onStack.delete(member.name);
      component.push(member);
    } while (member !== feature);
    components.push(component.sort(older));
  };
  for (const feature of features) if (!index.has(feature.name)) visit(feature);
  return components;
}

/** The components in dependency order, upstream first; of those free to go next, the one whose oldest branch is oldest. */
function orderComponents(components: Feature[][], dependencies: Map<string, FeatureDependency[]>): Feature[][] {
  const componentOf = new Map<string, number>();
  components.forEach((component, at) => component.forEach((feature) => componentOf.set(feature.name, at)));
  const waitsOn = components.map((component, at) => new Set(component.flatMap((feature) => upstreamOf(dependencies, feature).map((name) => componentOf.get(name)!)).filter((other) => other !== at)));
  const placed = new Set<number>();
  const ordered: Feature[][] = [];
  while (ordered.length < components.length) {
    const free = components
      .map((component, at) => ({ component, at }))
      .filter(({ at }) => !placed.has(at) && [...waitsOn[at]!].every((other) => placed.has(other)))
      .sort((a, b) => older(a.component[0]!, b.component[0]!));
    const next = free[0]!;
    placed.add(next.at);
    ordered.push(next.component);
  }
  return ordered;
}

/** Why the record does not let the branch's tip through: a pass or a Human waiver on that exact commit is needed. */
function coverageReasons(store: Store, feature: Feature, tip: string | null, baseHeldBy: BaseHeldBy | undefined): string[] {
  if (tip === null) return ["its tip cannot be read"];
  const base = baseReason(store, feature, tip, baseHeldBy?.(feature, tip));
  return [...reviewReasons(store, feature, tip), ...(base === null ? [] : [base])];
}

/** The planner's ruling: the pass or fail recorded at the panel's commit since it opened; null while it has none. */
export function rulingOf(store: Store, feature: Feature, panel: Panel): Review | null {
  return store.listFeatureReviews(feature.id).findLast((review) => review.commitSha === panel.commit && review.createdAt >= panel.at) ?? null;
}

/** Whether a panel at `tip` still waits for its ruling, so that a new tip would end it with nothing decided. */
export function panelOpenAt(store: Store, feature: Feature, tip: string): boolean {
  const panel = panelAt(feature, tip);
  return panel !== null && rulingOf(store, feature, panel) === null;
}

/** What a tip that does not hold its base's head asks, or that the base could not be read, from what BaseHeldBy gave for it; null when neither. A merge would end a panel open there, so its ruling comes first. */
export function baseReason(store: Store, feature: Feature, tip: string, held: boolean | null | undefined): string | null {
  if (held === null) return "its base could not be read";
  if (held !== false) return null;
  return panelOpenAt(store, feature, tip) ? "base moved: finish the panel review open at this tip first, then merge the base into the branch" : "base moved since the review: merge it into the branch";
}

function reviewReasons(store: Store, feature: Feature, tip: string): string[] {
  const reviews = store.listFeatureReviews(feature.id);
  const waivers = store.listWaivers().filter((waiver) => waiver.featureId === feature.id);
  if (waivers.some((waiver) => waiver.commitSha === tip)) return [];
  const newest = reviews.filter((review) => review.commitSha === tip).at(-1);
  if (newest !== undefined) return newest.verdict === "pass" ? [] : ["review failed"];
  if (reviews.length > 0 || waivers.length > 0) return ["stale: review on an older commit"];
  return ["not reviewed at its tip"];
}

function dependencyReasons(dependencies: FeatureDependency[]): string[] {
  return dependencies.map((dependency) =>
    dependency.stage === UNCERTAIN_STAGE
      ? `waits on ${dependency.feature}, uncertain stage (issue ${dependency.issueId} blocked by ${dependency.blockedById})`
      : `waits on ${dependency.feature} for ${dependency.stage} (issue ${dependency.issueId} blocked by ${dependency.blockedById})`,
  );
}

const UNVERIFIED: Record<UnverifiedWhy, string> = {
  open_unserved: "open, and no open branch here serves it",
  served_elsewhere: "served only by an open branch of another repo or base",
  closed_unmerged: "closed, with no merge evidence",
};

function unverifiedReason(prerequisite: UnverifiedPrerequisite): string {
  const stage = prerequisite.stage === UNCERTAIN_STAGE ? ", uncertain stage" : ` for ${prerequisite.stage}`;
  return `unverified prerequisite: issue ${prerequisite.issueId} blocked by ${prerequisite.blockedById}${stage} (${UNVERIFIED[prerequisite.why]})`;
}

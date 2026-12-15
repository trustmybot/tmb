// The order in which to integrate the open feature branches (IP-14, IP-15), derived on each read and
// never stored: per repo and base branch, a topological order of their dependencies, each branch with
// whether it is ready to merge now and why not. It reads only: nothing is queued, merged or written.
import { type FeatureDependency, featureDependencies, OPEN_FEATURE_STATES } from "./feature-dependencies.ts";
import type { Feature } from "./features.ts";
import type { Store } from "./store.ts";
import { UNCERTAIN_STAGE } from "./values.ts";

/** One open feature branch in its group's order, 1-based; ready only with no reason against it. */
export type IntegrationEntry = { feature: string; position: number; ready: boolean; reasons: string[] };

/** The open feature branches of one repo and base branch, in integration order; `nextSafe` is the first ready one. */
export type IntegrationGroup = { repo: string | null; baseBranch: string; entries: IntegrationEntry[]; nextSafe: string | null };

/** The commit a feature branch is at now, or null when it cannot be read. */
export type TipOf = (feature: Feature) => string | null;

/**
 * The integration order of every open feature branch, one group per repo and base branch. Within a group a
 * branch comes after each branch it depends on, ties going to the older branch, then the name. The branches
 * of a dependency cycle are listed together and are never ready; every branch outside it keeps its place.
 * Without `tipOf`, or when it gives null, no branch is ready, since coverage counts only at the tip.
 */
export function integrationOrder(store: Store, tipOf?: TipOf): IntegrationGroup[] {
  const open = OPEN_FEATURE_STATES.flatMap((state) => store.listFeatures(state));
  const groups = new Map<string, Feature[]>();
  for (const feature of open) {
    const key = JSON.stringify([feature.repo ?? "", feature.baseBranch]);
    groups.set(key, [...(groups.get(key) ?? []), feature]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, features]) => groupOrder(store, features, tipOf));
}

function groupOrder(store: Store, features: Feature[], tipOf: TipOf | undefined): IntegrationGroup {
  const sorted = [...features].sort(older);
  const dependencies = new Map(sorted.map((feature) => [feature.name, featureDependencies(store, feature)]));
  const components = strongComponents(sorted, dependencies);
  const entries: IntegrationEntry[] = [];
  for (const component of orderComponents(components, dependencies)) {
    const cycle = component.length > 1;
    for (const feature of component) {
      const reasons = [
        ...(cycle ? [`cycle with ${component.filter((other) => other !== feature).map((other) => other.name).join(", ")}`] : []),
        ...coverageReasons(store, feature, tipOf?.(feature) ?? null),
        ...dependencyReasons(dependencies.get(feature.name)!),
      ];
      entries.push({ feature: feature.name, position: entries.length + 1, ready: reasons.length === 0, reasons });
    }
  }
  const first = sorted[0]!;
  return { repo: first.repo, baseBranch: first.baseBranch, entries, nextSafe: entries.find((entry) => entry.ready)?.feature ?? null };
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
function coverageReasons(store: Store, feature: Feature, tip: string | null): string[] {
  const reviews = store.listFeatureReviews(feature.id);
  const waivers = store.listWaivers().filter((waiver) => waiver.featureId === feature.id);
  if (tip === null) return ["its tip cannot be read"];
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

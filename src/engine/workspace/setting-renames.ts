// Reads settings stored under their names from before a rename as the names of today.
import { RESOLUTION_STRATEGIES, type ResolutionStrategy } from "../graph/index.ts";
import type { RepoPolicy } from "./setting-types.ts";

/**
 * The names the resolution strategy's setting was stored under before the industry's terms
 * (CODE_GRAPH.md, "Name-based and type-based resolution"): a record written then still holds them,
 * so they are read as the new key and values, and the next write of the setting stores the new names.
 */
export const RESOLUTION_KEY_BEFORE_RENAME = "graph_links";
const RESOLUTION_VALUES_BEFORE_RENAME: Readonly<Record<string, ResolutionStrategy>> = { "built-in": "name-based", "language-tool": "type-based" };
export const resolutionRenamed = (value: unknown): unknown => (typeof value === "string" ? (RESOLUTION_VALUES_BEFORE_RENAME[value] ?? value) : value);

/** The hint a refusal adds when it names the resolution strategy's old key. */
export function renamedHint(keys: readonly string[]): string {
  return keys.includes(RESOLUTION_KEY_BEFORE_RENAME) ? `; ${RESOLUTION_KEY_BEFORE_RENAME} is now graph_resolution, with the values ${RESOLUTION_STRATEGIES.join(" and ")}` : "";
}

/** A repo's stored policy with the resolution strategy's old key and values read as the new ones. */
export function repoPolicyRenamed(policy: Record<string, unknown>): RepoPolicy {
  if (!Object.hasOwn(policy, RESOLUTION_KEY_BEFORE_RENAME)) return policy as RepoPolicy;
  const { [RESOLUTION_KEY_BEFORE_RENAME]: old, ...rest } = policy;
  return { ...rest, graph_resolution: rest.graph_resolution ?? resolutionRenamed(old) } as RepoPolicy;
}

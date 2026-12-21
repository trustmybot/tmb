// Reads settings stored under their names from before a rename as the names of today.
import { RESOLUTION_STRATEGIES, type ResolutionStrategy } from "../graph/index.ts";
import type { RepoPolicy } from "./setting-types.ts";
import type { BuiltPresetId } from "./workflow-presets.ts";

/**
 * The names the resolution strategy's setting was stored under before the industry's terms
 * (CODE_GRAPH.md, "Name-based and type-based resolution"): a record written then still holds them,
 * so they are read as the new key and values, and the next write of the setting stores the new names.
 */
export const RESOLUTION_KEY_BEFORE_RENAME = "graph_links";
const RESOLUTION_VALUES_BEFORE_RENAME: Readonly<Record<string, ResolutionStrategy>> = { "built-in": "name-based", "language-tool": "type-based" };
export const resolutionRenamed = (value: unknown): unknown => (typeof value === "string" ? (RESOLUTION_VALUES_BEFORE_RENAME[value] ?? value) : value);

/**
 * The retired `host` setting, the first host set up when a project had one host. A config file or
 * record that still holds it reads its value as a set-up host, in the planner's role when host_roles
 * lacks it; tmb never rewrites the file just to drop it, and the next write for another reason does.
 */
export const LEGACY_HOST_KEY = "host";

/**
 * The name the branching strategy was stored under while it held a review mode (3_WORKFLOW.md,
 * "Branching strategies"): a config file or record written then reads as branching_strategy, agile
 * as the Feature branch preset and truest as GitHub Flow. A write under the old name is refused.
 */
export const STRATEGY_KEY_BEFORE_RENAME = "review_mode";
const STRATEGY_VALUES_BEFORE_RENAME: Readonly<Record<string, BuiltPresetId>> = { agile: "feature-branch", truest: "github-flow" };
export const strategyRenamed = (value: unknown): unknown => (typeof value === "string" && Object.hasOwn(STRATEGY_VALUES_BEFORE_RENAME, value) ? STRATEGY_VALUES_BEFORE_RENAME[value] : value);
/** The refusal of a write under the branching strategy's old name. */
export const STRATEGY_RENAMED_TEXT = `${STRATEGY_KEY_BEFORE_RENAME} is now branching_strategy, a preset's id: agile is feature-branch and truest is github-flow`;

/** The hint a refusal adds when it names an old key: the resolution strategy's or the branching strategy's. */
export function renamedHint(keys: readonly string[]): string {
  const hints: string[] = [];
  if (keys.includes(RESOLUTION_KEY_BEFORE_RENAME)) hints.push(`${RESOLUTION_KEY_BEFORE_RENAME} is now graph_resolution, with the values ${RESOLUTION_STRATEGIES.join(" and ")}`);
  if (keys.includes(STRATEGY_KEY_BEFORE_RENAME)) hints.push(STRATEGY_RENAMED_TEXT);
  return hints.map((hint) => `; ${hint}`).join("");
}

/** A repo's stored policy with the old keys and values of the resolution and branching strategies read as the new ones. */
export function repoPolicyRenamed(policy: Record<string, unknown>): RepoPolicy {
  let renamed = policy;
  if (Object.hasOwn(renamed, RESOLUTION_KEY_BEFORE_RENAME)) {
    const { [RESOLUTION_KEY_BEFORE_RENAME]: old, ...rest } = renamed;
    renamed = { ...rest, graph_resolution: rest.graph_resolution ?? resolutionRenamed(old) };
  }
  if (Object.hasOwn(renamed, STRATEGY_KEY_BEFORE_RENAME)) {
    const { [STRATEGY_KEY_BEFORE_RENAME]: old, ...rest } = renamed;
    renamed = { ...rest, branching_strategy: rest.branching_strategy ?? strategyRenamed(old) };
  }
  return renamed as RepoPolicy;
}

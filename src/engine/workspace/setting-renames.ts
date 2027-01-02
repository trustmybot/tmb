// Reads settings stored under their names from before a rename as the names of today.
import { RESOLUTION_STRATEGIES, type ResolutionStrategy } from "../graph/index.ts";
import { type RepoPolicy, SYNC_DEFAULTS, SYNC_KINDS, type SyncSettings } from "./setting-types.ts";

export const LEGACY_BALANCER_KEY = "work_balancer";
export const BALANCER_CONFLICT = `${LEGACY_BALANCER_KEY} is now quota_balancer. Give quota_balancer alone.`;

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
 * lacks it.
 */
export const LEGACY_HOST_KEY = "host";

/** The retired setting that mapped each host to how it was billed. */
export const HOST_BILLING_KEY = "host_billing";

/**
 * The setting `sync` replaced, which said which issues to copy in. A config file or record that
 * still holds it, and no `sync`, reads it as the matching `sync` tables, and the next write of the
 * file stores those. `on`, from before it took three values, reads as all.
 */
export const ISSUE_SYNC_BEFORE_TABLE = "issue_sync";
export function issueSyncBeforeTable(value: unknown): SyncSettings | null {
  if (value === "open") return { issues: { state: "open" } };
  if (value === "all" || value === "on") return { issues: { state: "all" } };
  if (value === "off") return Object.fromEntries(SYNC_KINDS.filter((kind) => SYNC_DEFAULTS[kind].enabled).map((kind) => [kind, { enabled: false }]));
  return null;
}

/** Whether `value` is one role's pair, as a file from before one table per host maps a role to it: a table with a text `model`. */
export function isRolePair(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as Record<string, unknown>).model === "string";
}

/** The hint a refusal adds when it names the resolution strategy's old key. */
export function renamedHint(keys: readonly string[]): string {
  return keys.includes(RESOLUTION_KEY_BEFORE_RENAME) ? `; ${RESOLUTION_KEY_BEFORE_RENAME} is now graph_resolution, with the values ${RESOLUTION_STRATEGIES.join(" and ")}` : "";
}

/** A repo's stored policy with the old key and values of the resolution strategy read as the new ones. */
export function repoPolicyRenamed(policy: Record<string, unknown>): RepoPolicy {
  if (!Object.hasOwn(policy, RESOLUTION_KEY_BEFORE_RENAME)) return policy as RepoPolicy;
  const { [RESOLUTION_KEY_BEFORE_RENAME]: old, ...rest } = policy;
  return { ...rest, graph_resolution: rest.graph_resolution ?? resolutionRenamed(old) } as RepoPolicy;
}

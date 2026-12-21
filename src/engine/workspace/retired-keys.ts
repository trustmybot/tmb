// The config keys tmb no longer writes: each with the key that replaces it and why it went.
// The loader still tolerates each one, `tmb doctor` warns about it, and `tmb doctor --fix`
// removes it from the file (CONFIG.md, "Retired keys").
import { LEGACY_HOST_KEY, RESOLUTION_KEY_BEFORE_RENAME, STRATEGY_KEY_BEFORE_RENAME } from "./setting-renames.ts";
import { DEFAULT_HOST_ROLE, REPO_DEFAULTS_KEY, SETTING_NAMES } from "./setting-types.ts";
import { tomlKey, tomlKeyLines } from "./toml.ts";

export type RetiredKey = {
  key: string;
  /** The key that took its place, null when nothing did. */
  replacement: string | null;
  why: string;
};

export const RETIRED_KEYS: readonly RetiredKey[] = [{ key: LEGACY_HOST_KEY, replacement: "host_roles", why: "host_roles names every host set up, where host named one" }];

/** The top-level keys a file may hold besides the settings: the repo defaults table and the settings' old names, which the loader still reads. */
const KEYS_BESIDE_SETTINGS: readonly string[] = [REPO_DEFAULTS_KEY, RESOLUTION_KEY_BEFORE_RENAME, STRATEGY_KEY_BEFORE_RENAME];

/** The retired key named `key`, or null. */
export function retiredKey(key: string): RetiredKey | null {
  return RETIRED_KEYS.find((retired) => retired.key === key) ?? null;
}

/** Whether `key` is a setting, a retired key, the repo defaults table or an old name the loader reads: anything else is unknown. */
export function isKnownKey(key: string): boolean {
  return (SETTING_NAMES as readonly string[]).includes(key) || retiredKey(key) !== null || KEYS_BESIDE_SETTINGS.includes(key);
}

/**
 * The file's text without the retired `host` key, every other line and comment as it was. The
 * host's value is folded into host_roles first, as a host in the planner's role, unless host_roles
 * already names it. Throws Error when the text does not parse, host is not on a line of its own,
 * or host_roles is an inline table the fold cannot add to.
 */
function withoutLegacyHost(text: string): string {
  const parsed = Bun.TOML.parse(text) as Record<string, unknown>;
  const lineOf = tomlKeyLines(text);
  const at = lineOf([LEGACY_HOST_KEY]);
  const lines: (string | null)[] = text.split("\n");
  if (at === null || !new RegExp(`^\\s*["']?${LEGACY_HOST_KEY}["']?\\s*=`).test(lines[at - 1] ?? "")) throw new Error(`${LEGACY_HOST_KEY} is not on a line of its own: remove it by hand`);
  const host = typeof parsed[LEGACY_HOST_KEY] === "string" ? (parsed[LEGACY_HOST_KEY] as string).trim() : "";
  const roles = parsed.host_roles;
  lines[at - 1] = null;
  if (host !== "" && !(typeof roles === "object" && roles !== null && Object.hasOwn(roles, host))) {
    const role = `${tomlKey(host)} = ${JSON.stringify(DEFAULT_HOST_ROLE)}`;
    const rolesAt = lineOf(["host_roles"]);
    if (roles === undefined || rolesAt === null) lines[at - 1] = `host_roles.${role}`;
    else if (lines[rolesAt - 1]!.trimStart().startsWith("[")) lines.splice(rolesAt, 0, role);
    else if (/^\s*["']?host_roles["']?\s*\./.test(lines[rolesAt - 1]!)) lines.splice(rolesAt, 0, `host_roles.${role}`);
    else throw new Error(`host_roles is an inline table: add ${host} to it by hand, then remove ${LEGACY_HOST_KEY}`);
  }
  return lines.filter((line): line is string => line !== null).join("\n");
}

/**
 * The config file's text with the retired key `key` removed and its value folded into its
 * replacement, every other line and comment kept. Throws Error for a key that is not retired, or
 * when the result would not parse.
 */
export function removeRetiredKey(text: string, key: string): string {
  if (retiredKey(key) === null) throw new Error(`${key} is not a retired key`);
  const removed = withoutLegacyHost(text);
  Bun.TOML.parse(removed);
  return removed;
}

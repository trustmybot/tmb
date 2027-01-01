// The config keys tmb no longer writes: each with the key that replaces it and why it went.
// The loader still tolerates each one, `tmb doctor` warns about it, and `tmb doctor --fix`
// removes it from the file (CONFIG.md, "Retired keys"). The ignored keys are retired too, but a
// string one stays in the file.
import { ISSUE_SYNC_BEFORE_TABLE, LEGACY_HOST_KEY, RESOLUTION_KEY_BEFORE_RENAME } from "./setting-renames.ts";
import { DEFAULT_HOST_ROLE, REPO_DEFAULTS_KEY, SETTING_NAMES } from "./setting-types.ts";
import { keyShapeRefusal } from "./setting-validation.ts";
import { tomlKey, tomlKeyLines, tomlLines } from "./toml.ts";

export type RetiredKey = {
  key: string;
  /** The key that took its place, null when nothing did. */
  replacement: string | null;
  why: string;
};

export const RETIRED_KEYS: readonly RetiredKey[] = [{ key: LEGACY_HOST_KEY, replacement: "host_roles", why: "host_roles names every host set up, where host named one" }];

/**
 * Keys of settings tmb no longer has, at the project's level, in the repo defaults or in a repo's
 * entry: each loads with any value, with no error and no warning, and tmb neither uses nor shows
 * it; a write of the file keeps a string value (ignoredLines).
 */
export const IGNORED_KEYS: readonly string[] = ["branching_strategy", "review_mode"];

/**
 * The table of BoToB's former switches. It is ignored as IGNORED_KEYS are, but only at the project's level, where
 * it was a setting, and a write of the file leaves it out.
 */
export const DROPPED_TABLE = "botob";

/** A repo's stored policy without the ignored keys. */
export function withoutIgnoredKeys<T extends object>(policy: T): T {
  return Object.fromEntries(Object.entries(policy).filter(([key]) => !IGNORED_KEYS.includes(key))) as T;
}

/** The ignored keys' lines of a config file's text, by the table they sit in. */
export type IgnoredLines = { top: string[]; defaults: string[]; repos: Record<string, string[]> };

/** The comment behind the value on a line of a config file that parses, from its `#`; "" when there is none. */
function commentBehind(line: string): string {
  // The first # the line parses without: one inside a text leaves the text open, which does not parse.
  for (let at = line.indexOf("#"); at >= 0; at = line.indexOf("#", at + 1)) {
    try {
      Bun.TOML.parse(line.slice(0, at));
      return ` ${line.slice(at).trimEnd()}`;
    } catch {
      continue;
    }
  }
  return "";
}

/**
 * The ignored keys of `text` as lines, for a write of the file to carry over, each with the comment
 * behind it. Only a string value is kept: tmb loaded no other value of these keys when it used them,
 * and some, such as a date or a list of numbers, cannot be written back.
 */
export function ignoredLines(text: string): IgnoredLines {
  const lineOf = tomlKeyLines(text);
  const lines = text.split("\n");
  const linesOf = (table: unknown, path: readonly string[]): string[] => {
    const entries = Object.entries((table ?? {}) as Record<string, unknown>);
    return entries
      .filter((entry): entry is [string, string] => IGNORED_KEYS.includes(entry[0]) && typeof entry[1] === "string")
      .map(([key, value]) => {
        const at = lineOf([...path, key]);
        return `${tomlLines({ [key]: value })[0]}${at === null ? "" : commentBehind(lines[at - 1]!)}`;
      });
  };
  const file = Bun.TOML.parse(text) as Record<string, unknown>;
  const repos = (file.repos ?? {}) as Record<string, unknown>;
  return {
    top: linesOf(file, []),
    defaults: linesOf(file[REPO_DEFAULTS_KEY], [REPO_DEFAULTS_KEY]),
    repos: Object.fromEntries(Object.entries(repos).map(([name, policy]) => [name, linesOf(policy, ["repos", name])])),
  };
}

/** The top-level keys a file may hold besides the settings: the repo defaults table and the settings' old names, which the loader still reads. */
const KEYS_BESIDE_SETTINGS: readonly string[] = [REPO_DEFAULTS_KEY, RESOLUTION_KEY_BEFORE_RENAME, ISSUE_SYNC_BEFORE_TABLE, DROPPED_TABLE, ...IGNORED_KEYS];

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
 * replacement, every other line and comment kept. Throws Error for a key that is not retired, for a text
 * with the shape of a key, which the fold would write again, or
 * when the result would not parse.
 */
export function removeRetiredKey(text: string, key: string): string {
  if (retiredKey(key) === null) throw new Error(`${key} is not a retired key`);
  const keyed = keyShapeRefusal(Bun.TOML.parse(text));
  if (keyed !== null) throw keyed;
  const removed = withoutLegacyHost(text);
  Bun.TOML.parse(removed);
  return removed;
}

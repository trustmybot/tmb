// The one list of the settings tmb removed from the config file, and what finds and removes them.
// The loader still tolerates each one; `tmb doctor` warns about it, and `tmb doctor --fix`,
// `tmb init` and every write of the file take it out (CONFIG.md, "Retired keys").
import { withoutKeys } from "../platform/index.ts";
import type { Store } from "../record/index.ts";
import { HOST_BILLING_KEY, ISSUE_SYNC_BEFORE_TABLE, isRolePair, issueSyncBeforeTable, BALANCER_CONFLICT, LEGACY_BALANCER_KEY, LEGACY_HOST_KEY, RESOLUTION_KEY_BEFORE_RENAME, resolutionRenamed } from "./setting-renames.ts";
import { DEFAULT_HOST_ROLE, REPO_DEFAULTS_KEY, SETTING_NAMES, type Settings } from "./setting-types.ts";
import { keyShapeRefusal, SettingError, validateSetting } from "./setting-validation.ts";
import { lineEndOf, tomlAt, tomlKey, tomlKeyLines, tomlTableBlock, type TomlTable, withoutTomlKey } from "./toml.ts";

/** Where a retired key may sit: at the top of the file, or in the repo defaults, each repo's table, the role models or the role hosts. */
export type RetiredPlace = "top level" | typeof REPO_DEFAULTS_KEY | "repos" | "role_models" | "role_hosts";

export type RetiredKey = {
  key: string;
  places: readonly RetiredPlace[];
  /** The key that took its place, null when nothing did. */
  replacement: string | null;
  why: string;
};

const REPO_PLACES: readonly RetiredPlace[] = ["top level", REPO_DEFAULTS_KEY, "repos"];

export const RETIRED_KEYS: readonly RetiredKey[] = [
  { key: LEGACY_HOST_KEY, places: ["top level"], replacement: "host_roles", why: "host_roles names every host set up, where host named one" },
  { key: RESOLUTION_KEY_BEFORE_RENAME, places: REPO_PLACES, replacement: "graph_resolution", why: "the setting took the field's own term, and its values did too" },
  { key: LEGACY_BALANCER_KEY, places: ["top level"], replacement: "quota_balancer", why: "Quota Balancer selects subscriptions by remaining quota" },
  { key: ISSUE_SYNC_BEFORE_TABLE, places: ["top level"], replacement: "sync", why: "sync says what comes in for each kind, where issue_sync covered issues alone" },
  { key: "branching_strategy", places: REPO_PLACES, replacement: null, why: "the planner groups the tasks into pull requests" },
  { key: "review_mode", places: REPO_PLACES, replacement: null, why: "every task is reviewed with its feature branch" },
  { key: HOST_BILLING_KEY, places: REPO_PLACES, replacement: null, why: "tmb works out how a run was billed by itself" },
  { key: "botob", places: ["top level"], replacement: null, why: "BoToB is a required part of tmb, so it has no switch" },
  { key: "curator", places: ["role_models", "role_hosts"], replacement: null, why: "tmb no longer has this role; what a role the project created under this name has stays" },
];

/** A retired key found in a config file: its path of keys, and that path as text, with no API key in it. */
export type RetiredSetting = { retired: RetiredKey; path: readonly string[]; name: string };

/** The roles the project created, by name; null when they cannot be read, and then every role is taken for one of theirs. */
export type CreatedRoles = ReadonlySet<string> | null;

export function createdRoles(store: Store): ReadonlySet<string> {
  return new Set(store.listRoles().map(({ name }) => name));
}

const isTable = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether the loader passes over `key` at `place`: it is retired there, and nothing took its place. */
export function isIgnoredKey(key: string, place: RetiredPlace): boolean {
  return RETIRED_KEYS.some((retired) => retired.key === key && retired.replacement === null && retired.places.includes(place));
}

/** A repo's stored policy without the keys the loader passes over. */
export function withoutIgnoredKeys<T extends object>(policy: T): T {
  return Object.fromEntries(Object.entries(policy).filter(([key]) => !isIgnoredKey(key, "repos"))) as T;
}

/** Whether `key`, at the top of the file, is a setting, the repo defaults table or a retired key: anything else is unknown. */
export function isKnownKey(key: string): boolean {
  return key === REPO_DEFAULTS_KEY || (SETTING_NAMES as readonly string[]).includes(key) || RETIRED_KEYS.some((retired) => retired.key === key && retired.places.includes("top level"));
}

const isRetiredRole = (role: string, place: "role_models" | "role_hosts", created: CreatedRoles): boolean =>
  created !== null && !created.has(role) && RETIRED_KEYS.some(({ key, places }) => key === role && places.includes(place));

/** The settings without the pair and the host of each role tmb no longer has. */
export function withoutRetiredRoles(settings: Settings, created: CreatedRoles): Settings {
  const kept = <T>(roles: Record<string, T>, place: "role_models" | "role_hosts"): Record<string, T> => Object.fromEntries(Object.entries(roles).filter(([role]) => !isRetiredRole(role, place, created)));
  const { role_models: models, role_hosts: hosts } = settings;
  return {
    ...settings,
    role_models: models && Object.fromEntries(Object.entries(models).map(([host, pairs]) => [host, kept(pairs, "role_models")])),
    role_hosts: hosts && kept(hosts, "role_hosts"),
  };
}

/** The paths `key` may sit at in the file at `place`, there or not. */
function pathsAt(file: Record<string, unknown>, place: RetiredPlace, key: string, created: CreatedRoles): string[][] {
  if (place === "top level") return [[key]];
  if (place === REPO_DEFAULTS_KEY) return [[place, key]];
  if (place === "role_hosts") return isRetiredRole(key, place, created) ? [[place, key]] : [];
  const tables = Object.entries(isTable(file[place]) ? file[place] : {});
  if (place === "repos") return tables.map(([repo]) => [place, repo, key]);
  if (!isRetiredRole(key, place, created)) return [];
  // An older file maps the roles straight to their pairs.
  return tables.flatMap(([name, value]) => (!isRolePair(value) ? [[place, name, key]] : name === key ? [[place, key]] : []));
}

/** The retired keys a config file's text holds, in the list's order. Throws when the text does not parse. */
export function retiredSettings(text: string, created: CreatedRoles): RetiredSetting[] {
  const file = Bun.TOML.parse(text) as Record<string, unknown>;
  return RETIRED_KEYS.flatMap((retired) =>
    retired.places
      .flatMap((place) => pathsAt(file, place, retired.key, created))
      .filter((path) => tomlAt(file, path) !== undefined)
      .map((path) => ({ retired, path, name: path.map((key) => tomlKey(withoutKeys(key))).join(".") })),
  );
}

/** What the value of the replaced key at `path` is under its new name, in the same table; empty when the file sets the new name too, which wins, or when the old value says nothing. */
function renamedValue(file: Record<string, unknown>, path: readonly string[]): TomlTable {
  const key = path.at(-1);
  const value = tomlAt(file, path);
  if (key === ISSUE_SYNC_BEFORE_TABLE) {
    const sync = file.sync === undefined ? issueSyncBeforeTable(value) : null;
    return sync === null ? {} : { sync: sync as TomlTable };
  }
  if (key !== RESOLUTION_KEY_BEFORE_RENAME || typeof value !== "string") return {};
  const winners = path[0] === "repos" ? [[...path.slice(0, -1), "graph_resolution"]] : [["graph_resolution"], [REPO_DEFAULTS_KEY, "graph_resolution"], ...(path.length === 1 ? [[REPO_DEFAULTS_KEY, key]] : [])];
  return winners.some((winner) => tomlAt(file, winner) !== undefined) ? {} : { graph_resolution: resolutionRenamed(value) as string };
}

/**
 * The file's text without the retired `host` key. Its value goes into host_roles, as a host in the
 * planner's role, unless host_roles names it. Throws Error when host_roles is no table.
 */
function withoutLegacyHost(text: string): string {
  const file = Bun.TOML.parse(text) as Record<string, unknown>;
  const host = typeof file[LEGACY_HOST_KEY] === "string" ? file[LEGACY_HOST_KEY].trim() : "";
  const roles = file.host_roles;
  if (host === "" || tomlAt(roles, [host]) !== undefined) return withoutTomlKey(text, [LEGACY_HOST_KEY]);
  if (roles === undefined) return withoutTomlKey(text, [LEGACY_HOST_KEY], { host_roles: { [host]: DEFAULT_HOST_ROLE } });
  const removed = withoutTomlKey(text, [LEGACY_HOST_KEY]);
  const lines = removed.split("\n");
  const at = tomlKeyLines(removed)(["host_roles"])!;
  const line = lines[at - 1]!;
  const bare = line.replace(/\r$/, "");
  const withNext = (next: string): string => `${bare}${lineEndOf(text)}${next}${line.slice(bare.length)}`;
  const role = `${tomlKey(host)} = ${JSON.stringify(DEFAULT_HOST_ROLE)}`;
  if (line.trimStart().startsWith("[")) lines[at - 1] = withNext(role);
  else if (/^\s*["']?host_roles["']?\s*\./.test(line)) lines[at - 1] = withNext(`host_roles.${role}`);
  else if (isTable(roles)) lines[at - 1] = line.replace(/\{\s*(\}?)/, (_, empty: string) => `{ ${role}${empty === "" ? ", " : " }"}`);
  else throw new Error(`host_roles is no table: set ${host} in it by hand, then remove ${LEGACY_HOST_KEY}`);
  return lines.join("\n");
}

/**
 * The config file's text with the retired key `key` removed wherever it sits and its value kept
 * under its replacement, every other line and comment as it was. Throws Error for a key that is not
 * retired, and for a text with the shape of an API key, which would be written again.
 */
export function removeRetiredKey(text: string, key: string, created: CreatedRoles = null): string {
  if (!RETIRED_KEYS.some((retired) => retired.key === key)) throw new Error(`${key} is not a retired key`);
  const file = Bun.TOML.parse(text) as Record<string, unknown>;
  const keyed = keyShapeRefusal(file);
  if (keyed !== null) throw keyed;
  const found = retiredSettings(text, created).filter(({ retired }) => retired.key === key);
  if (found.length === 0) return text;
  if (key === LEGACY_BALANCER_KEY) {
    if (Object.hasOwn(file, "quota_balancer")) throw new SettingError(BALANCER_CONFLICT, [key]);
    const policy = validateSetting("quota_balancer", file[key]);
    // A table header may follow another table, where a dotted replacement would belong to that table.
    const rest = withoutTomlKey(text, [key]);
    const eol = lineEndOf(text);
    const block = tomlTableBlock(["quota_balancer"], policy).join(eol);
    const migrated = rest + (rest && !rest.endsWith("\n") ? eol : "") + block + eol;
    const expected: Record<string, unknown> = { ...file, quota_balancer: policy };
    delete expected[key];
    if (!Bun.deepEquals(Bun.TOML.parse(migrated), expected, true)) {
      throw new SettingError(`Cannot preserve settings while migrating ${key}. Rename it to quota_balancer by hand.`, [key]);
    }
    return migrated;
  }
  const removed = key === LEGACY_HOST_KEY ? withoutLegacyHost(text) : found.reduce((rest, { path }) => withoutTomlKey(rest, path, renamedValue(file, path)), text);
  Bun.TOML.parse(removed);
  return removed;
}

/** The config file's text with every retired key removed, as removeRetiredKey removes one. */
export function withoutRetiredSettings(text: string, created: CreatedRoles): string {
  return RETIRED_KEYS.reduce((rest, { key }) => removeRetiredKey(rest, key, created), text);
}

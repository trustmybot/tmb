// The config keys tmb no longer writes: each with the key that replaces it and why it went.
// The loader still tolerates each one, `tmb doctor` warns about it, and `tmb doctor --fix`
// removes it from the file (CONFIG.md, "Retired keys").
import { LEGACY_HOST_KEY, RESOLUTION_KEY_BEFORE_RENAME, STRATEGY_KEY_BEFORE_RENAME } from "./setting-renames.ts";
import { REPO_DEFAULTS_KEY, SETTING_NAMES } from "./setting-types.ts";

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

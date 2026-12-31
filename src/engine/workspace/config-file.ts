// The project's settings in force: `config.toml` in the folder that holds the record
// (CONFIG.md, "Project settings live in a config file"; trustmybot/tmb#305). tmb reads every setting
// from this file and writes it whole; the record keeps only the history of the writes.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { oldRoleModelsHost } from "./host-models.ts";
import { PROJECT_DIR_NAME, withoutKeys } from "../platform/index.ts";
import { CONFIG_FILE_NAME } from "./project.ts";
import { ISSUE_SYNC_BEFORE_TABLE, issueSyncBeforeTable, LEGACY_HOST_KEY, RESOLUTION_KEY_BEFORE_RENAME, repoPolicyRenamed, resolutionRenamed } from "./setting-renames.ts";
import { IGNORED_KEYS, ignoredLines, withoutIgnoredKeys } from "./retired-keys.ts";
import { CONFIG_FILE_HEADER, configFileContents, lacksUnsetLines } from "./config-layout.ts";
import { DEFAULT_HOST_ROLE, type HostRoleModels, type HostRoles, REPO_DEFAULT_NAMES, REPO_DEFAULTS_KEY, SETTING_NAMES, type SettingName, type Settings } from "./setting-types.ts";
import { settledSync } from "./sync-preset.ts";
import { keyShapeRefusal, SettingError, validateBilledHosts, validateLegacyHost, validateRepoPolicies, validateRepoSyncs, validateSetting, validateSyncAccount } from "./setting-validation.ts";
import { tomlKeyLines } from "./toml.ts";

export { CONFIG_FILE_HEADER, configFileContents };

/** The config file in `folder`, the folder that holds the record. */
export function configFilePath(folder: string): string {
  return path.join(folder, CONFIG_FILE_NAME);
}

/**
 * The stored keys with the `[repo_defaults]` table's keys read as top-level ones, in the file's
 * order, as an old file holds them; `inDefaults` names the keys that came from the table, whose
 * place in the file is under it. A key set in both places reads from the table.
 */
function withRepoDefaults(stored: Record<string, unknown>): { flat: Record<string, unknown>; inDefaults: ReadonlySet<string> } {
  const flat: Record<string, unknown> = {};
  const inDefaults = new Set<string>();
  for (const [key, value] of Object.entries(stored)) {
    if (key !== REPO_DEFAULTS_KEY) {
      if (!inDefaults.has(key)) flat[key] = value;
      continue;
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) continue;
    for (const [inner, innerValue] of Object.entries(value)) {
      flat[inner] = innerValue;
      inDefaults.add(inner);
    }
  }
  return { flat, inDefaults };
}

/** Whether `value` is one role's pair as an old file holds it: a table with a text `model`. */
function isRolePair(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as Record<string, unknown>).model === "string";
}

/**
 * The stored role models as a map from a host to its roles: an old file maps roles straight to
 * pairs, which reads as the map of the host that claimed it (host-models.ts), under that host's
 * own table once the file is written again. A host's own table wins over an old pair for the same
 * role. A value of another shape is left for the check to refuse. Throws SettingError when an old
 * map is read and no host claimed it.
 */
function hostRoleModelsRead(stored: unknown): unknown {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return stored;
  const entries = Object.entries(stored);
  const old = entries.filter(([, value]) => isRolePair(value));
  if (old.length === 0) return stored;
  const host = oldRoleModelsHost();
  if (host === null) throw new SettingError(`role_models maps roles straight to pairs, as files did before one table per host, and no host is loaded to read them as its own: write [role_models.<host>] tables, one per host (${old.map(([role]) => role).join(", ")})`, ["role_models"]);
  const own = Object.fromEntries(old);
  const given = (stored as Record<string, unknown>)[host];
  const hostMap = typeof given === "object" && given !== null && !Array.isArray(given) ? given : {};
  return { ...Object.fromEntries(entries.filter(([, value]) => !isRolePair(value))), [host]: { ...own, ...hostMap } };
}

/**
 * Today's names for values stored under older ones: issue_sync reads as the matching sync tables, and
 * the old keys and values of the resolution strategy read as the new ones, for the workspace and each
 * repo. An account given as one text, a repo's own too, reads as a list of one. A repo's ignored keys are left out.
 */
export function normalisedSettings(storedFile: Record<string, unknown>): Settings {
  const stored = withRepoDefaults(storedFile).flat;
  const settings: Record<string, unknown> = {};
  for (const name of SETTING_NAMES) settings[name] = stored[name] ?? null;
  if (settings.role_models !== null) settings.role_models = hostRoleModelsRead(settings.role_models);
  if (settings.graph_resolution === null) settings.graph_resolution = stored[RESOLUTION_KEY_BEFORE_RENAME] ?? null;
  if (typeof stored[LEGACY_HOST_KEY] === "string" && stored[LEGACY_HOST_KEY].trim() !== "") {
    const host = stored[LEGACY_HOST_KEY].trim();
    const roles = (settings.host_roles ?? {}) as HostRoles;
    settings.host_roles = { [host]: roles[host] ?? DEFAULT_HOST_ROLE, ...roles };
  }
  settings.sync ??= issueSyncBeforeTable(stored[ISSUE_SYNC_BEFORE_TABLE]);
  settings.graph_resolution = resolutionRenamed(settings.graph_resolution);
  if (typeof settings.account === "string") settings.account = [settings.account];
  if (settings.repos !== null) {
    const repos = settings.repos as Record<string, Record<string, unknown>>;
    settings.repos = Object.fromEntries(Object.entries(repos).map(([name, policy]) => {
      const read = repoPolicyRenamed(withoutIgnoredKeys(policy));
      return [name, typeof read.account === "string" ? { ...read, account: [read.account] } : read];
    }));
  }
  return settings as Settings;
}

/** Every setting unset: what a project reads with no config file, so each reader takes its own default. */
export function defaultSettings(): Settings {
  return normalisedSettings({});
}

// Bun.TOML.parse names no line, while Bun's loader does; a file that fails to load is not cached.
function parseErrorLine(file: string): number | null {
  try {
    require(file);
  } catch (error) {
    const position = (error as { position?: { line?: number } | null }).position;
    if (typeof position?.line === "number") return position.line;
  }
  return null;
}

/**
 * Why the file does not parse, in the parser's words with none of the file's: the parser quotes the text
 * it stopped at, which may be a key pasted without quotes. Only the punctuation it expects, such as ']', stays.
 */
function parseReason(message: string): string {
  const reason = message.replace(/^TOML Parse error: /, "");
  if (reason.startsWith("Strings must be quoted")) return "a text must be in quotes";
  const redefined = /^Cannot redefine (key|table|array of tables)\b/.exec(reason);
  if (redefined !== null) return `Cannot redefine ${redefined[1] === "array of tables" ? "an" : "a"} ${redefined[1]} the file already sets`;
  const own = reason.replace(/ but found .*$/s, "").replace(/: (?:'.'|\(0x[0-9A-F]+\))$/su, "");
  const quoted = own.replace(/'[^\w\s]{1,2}'/g, (mark) => ".".repeat(mark.length)).search(/["'`]/);
  return (quoted === -1 ? own : own.slice(0, quoted)).replace(/[\s:]+$/, "") || "it is not valid TOML";
}

/** The old name a key read under its new one may sit at in the file. */
const KEYS_BEFORE_RENAME: Readonly<Record<string, string>> = { graph_resolution: RESOLUTION_KEY_BEFORE_RENAME };

/**
 * The line of the key at `keyPath` in the file's text, else of the nearest table it sits in; a key
 * read under a renamed setting's new name is looked for under its old one too.
 */
function keyLine(lineOf: (path: readonly string[]) => number | null, keyPath: readonly string[]): number | null {
  for (let length = keyPath.length; length > 0; length--) {
    const path = keyPath.slice(0, length);
    const last = path.at(-1)!;
    const old = Object.hasOwn(KEYS_BEFORE_RENAME, last) ? KEYS_BEFORE_RENAME[last] : undefined;
    const line = lineOf(path) ?? (old === undefined ? null : lineOf([...path.slice(0, -1), old]));
    if (line !== null) return line;
  }
  return null;
}

/** Refuses the key at a path of the file: throws SettingError naming the file, the key's line and the rule. */
type Refuse = (message: string, keyPath: readonly string[]) => never;

function refuserOf(file: string, text: string): Refuse {
  return (message, keyPath) => {
    const line = keyLine(tomlKeyLines(text), keyPath);
    // A host's name under host_billing may be a key pasted by mistake, so only its line says where it is.
    const shown = (keyPath[0] === "host_billing" ? keyPath.slice(0, 1) : keyPath).map(withoutKeys);
    throw new SettingError(line === null ? `${file}: ${shown.join(".")}: ${message}` : `${file}:${line}: ${message}`, shown);
  };
}

/**
 * Checks each key the file sets, in the file's order, by the rules a write is checked by, on the
 * value as normalisedSettings reads it (CONFIG.md, Example 9). `labels`, a repo's own included, is
 * left to its own rule: a list that breaks it reads as the default (Edge case 2). Throws SettingError naming the file, the
 * key's line and the rule.
 */
function checkStoredSettings(file: string, text: string, storedFile: Record<string, unknown>, settings: Settings): void {
  const refuse: Refuse = refuserOf(file, text);
  const table = storedFile[REPO_DEFAULTS_KEY];
  if (REPO_DEFAULTS_KEY in storedFile && (typeof table !== "object" || table === null || Array.isArray(table))) refuse(`${REPO_DEFAULTS_KEY} must be a table, got ${JSON.stringify(table)}`, [REPO_DEFAULTS_KEY]);
  const { flat: stored, inDefaults } = withRepoDefaults(storedFile);
  const allowedInDefaults: readonly string[] = [...REPO_DEFAULT_NAMES, RESOLUTION_KEY_BEFORE_RENAME];
  for (const key of Object.keys(stored)) {
    if (IGNORED_KEYS.includes(key)) continue;
    const where = inDefaults.has(key) ? [REPO_DEFAULTS_KEY] : [];
    if (where.length > 0 && !allowedInDefaults.includes(key)) refuse(`${REPO_DEFAULTS_KEY} takes ${REPO_DEFAULT_NAMES.join(", ")}, not ${key}`, [REPO_DEFAULTS_KEY, key]);
    // An old key is read only when the new one is not set; then its value is the new one's.
    const renamedTo = Object.keys(KEYS_BEFORE_RENAME).find((now) => KEYS_BEFORE_RENAME[now] === key);
    const name = renamedTo !== undefined && !Object.hasOwn(stored, renamedTo) ? renamedTo : key;
    if (name === LEGACY_HOST_KEY) {
      try {
        validateLegacyHost(stored[key]);
      } catch (error) {
        if (!(error instanceof SettingError)) throw error;
        const line = tomlKeyLines(text)([key]);
        throw new SettingError(line === null ? `${file}: ${key}: ${error.message}` : `${file}:${line}: ${error.message}`, [key]);
      }
      continue;
    }
    if (name === RESOLUTION_KEY_BEFORE_RENAME || name === "labels") continue;
    if (name === ISSUE_SYNC_BEFORE_TABLE) {
      if (!Object.hasOwn(stored, "sync") && issueSyncBeforeTable(stored[key]) === null) refuse(`${key}, now the sync setting, must be open, all or off, got ${JSON.stringify(stored[key])}`, [key]);
      continue;
    }
    try {
      if (name === "repos") validateRepoPolicies(settings.repos, () => true);
      else validateSetting(name as SettingName, SETTING_NAMES.includes(name as SettingName) ? settings[name as SettingName] : stored[key]);
    } catch (error) {
      if (!(error instanceof SettingError)) throw error;
      refuse(error.message, [...where, ...(error.keyPath ?? [key])]);
    }
  }
  try {
    if (settings.sync !== null) validateSyncAccount(settings.sync, settings.account);
    validateRepoSyncs(settings);
    if (settings.host_billing !== null) validateBilledHosts(settings.host_billing, Object.keys(settings.host_roles ?? {}));
  } catch (error) {
    if (!(error instanceof SettingError)) throw error;
    refuse(error.message, error.keyPath!);
  }
}

function parseConfigFile(file: string, text: string): Record<string, unknown> {
  try {
    return Bun.TOML.parse(text) as Record<string, unknown>;
  } catch (error) {
    const line = parseErrorLine(file);
    throw new SettingError(`${file} does not parse as TOML${line === null ? "" : ` at line ${line}`}: ${parseReason((error as Error).message)}; fix that line, or ask the user to`);
  }
}

/** The model settings a native hook can enforce independently of unrelated settings. */
export function readConfigRoleModels(folder: string): HostRoleModels | null {
  const text = configFileText(folder);
  if (text === null) return null;
  const file = configFilePath(folder);
  let storedFile: Record<string, unknown>;
  try {
    storedFile = parseConfigFile(file, text);
  } catch (error) {
    const lineOf = tomlKeyLines(text, { recover: true });
    if (lineOf(["role_models"]) !== null || lineOf([REPO_DEFAULTS_KEY, "role_models"]) !== null) throw error;
    return null;
  }
  const { flat, inDefaults } = withRepoDefaults(storedFile);
  const refuse = refuserOf(file, text);
  if (inDefaults.has("role_models")) refuse(`${REPO_DEFAULTS_KEY} takes ${REPO_DEFAULT_NAMES.join(", ")}, not role_models`, [REPO_DEFAULTS_KEY, "role_models"]);
  if (!Object.hasOwn(flat, "role_models")) return null;
  const keyed = keyShapeRefusal(flat.role_models, ["role_models"]);
  if (keyed !== null) refuse(keyed.message, keyed.keyPath!);
  try {
    return validateSetting("role_models", hostRoleModelsRead(flat.role_models));
  } catch (error) {
    if (!(error instanceof SettingError)) throw error;
    return refuse(error.message, error.keyPath ?? ["role_models"]);
  }
}

/** The settings in the config file in `folder`, every key null when the file is missing. Throws as settingsOfConfigText does. */
export function readConfigFile(folder: string): Settings {
  const text = configFileText(folder);
  return text === null ? defaultSettings() : settingsOfConfigText(folder, text);
}

/**
 * The settings in `text`, the config file's in `folder`. Throws
 * SettingError naming the file and the line when the file does not parse, when it holds the shape of a key, or when a key breaks the
 * rule a write would check it by: there is no fallback.
 */
export function settingsOfConfigText(folder: string, text: string): Settings {
  const file = configFilePath(folder);
  const stored = parseConfigFile(file, text);
  // The file as it stands: every key in it, a list's own rule, an old name and an ignored key included.
  const keyed = keyShapeRefusal(stored);
  if (keyed !== null) refuserOf(file, text)(keyed.message, keyed.keyPath!);
  const settings = normalisedSettings(stored);
  checkStoredSettings(file, text, stored, settings);
  // After the check, which names the line of a key as the file has it.
  return {
    ...settings,
    sync: settings.sync === null ? null : settledSync(settings.sync),
    repos: settings.repos === null ? null : Object.fromEntries(Object.entries(settings.repos).map(([name, policy]) => [name, policy.sync === undefined ? policy : { ...policy, sync: settledSync(policy.sync) }])),
  };
}

/**
 * The settings of the project in `projectDir`, read from its config file alone: for a reader that
 * cannot open the record (CONFIG.md, Example 1). A missing file disables BoToB, as it cannot show
 * whether the user had turned it off. Throws SettingError when the file does not parse.
 */
export function readProjectSettings(projectDir: string): Settings {
  const folder = path.join(projectDir, PROJECT_DIR_NAME);
  const text = configFileText(folder);
  return text === null ? { ...defaultSettings(), botob: { enabled: false } } : settingsOfConfigText(folder, text);
}

/** Whether the config file in `folder`, which holds `settings`, is missing or lacks the line of a setting left unset. */
export function configFileLacksLines(folder: string, settings: Settings): boolean {
  const text = configFileText(folder);
  return text === null || lacksUnsetLines(text, settings);
}

/** Writes `settings` as the config file in `folder`, as configFileContents words it, with the old file's ignored keys. Atomic: a temp file renamed over the old one. */
export function writeConfigFile(folder: string, settings: Settings): void {
  const old = configFileText(folder);
  writeAtomically(configFilePath(folder), configFileContents(settings, old === null ? undefined : ignoredLines(old)));
}

function writeAtomically(file: string, text: string): void {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}

/** Puts the config file in `folder` back as `text`, or removes it when `text` is null. */
export function restoreConfigFile(folder: string, text: string | null): void {
  const file = configFilePath(folder);
  if (text === null) rmSync(file, { force: true });
  else writeAtomically(file, text);
}

/** The config file's text in `folder`, null when it is missing. */
export function configFileText(folder: string): string | null {
  const file = configFilePath(folder);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

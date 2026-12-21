// The project's settings in force: `config.toml` in the folder that holds the record
// (CONFIG.md, "Project settings live in a config file"; trustmybot/tmb#305). tmb reads every setting
// from this file and writes it whole; the record keeps only the history of the writes.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";
import { CONFIG_FILE_NAME } from "./project.ts";
import { LEGACY_HOST_KEY, RESOLUTION_KEY_BEFORE_RENAME, repoPolicyRenamed, resolutionRenamed, STRATEGY_KEY_BEFORE_RENAME, strategyRenamed } from "./setting-renames.ts";
import { DEFAULT_HOST_ROLE, type HostRoles, SETTING_NAMES, type SettingName, type Settings } from "./setting-types.ts";
import { SettingError, validateLegacyHost, validateSetting } from "./setting-validation.ts";
import { emitToml, type TomlTable, tomlKeyLines } from "./toml.ts";

/** The file's first line: the only fence around it (CONFIG.md, Example 6). */
export const CONFIG_FILE_HEADER = "# Only the Human edits this file, or an agent with the Human's approval.";

/** The config file in `folder`, the folder that holds the record. */
export function configFilePath(folder: string): string {
  return path.join(folder, CONFIG_FILE_NAME);
}

/**
 * Today's names for values stored under older ones: issue sync on reads as all, and the old keys and
 * values of the resolution strategy and the branching strategy (review_mode agile or truest) read
 * as the new ones, for the workspace and each repo.
 */
export function normalisedSettings(stored: Record<string, unknown>): Settings {
  const settings: Record<string, unknown> = {};
  for (const name of SETTING_NAMES) settings[name] = stored[name] ?? null;
  if (settings.graph_resolution === null) settings.graph_resolution = stored[RESOLUTION_KEY_BEFORE_RENAME] ?? null;
  if (settings.branching_strategy === null) settings.branching_strategy = strategyRenamed(stored[STRATEGY_KEY_BEFORE_RENAME] ?? null);
  if (typeof stored[LEGACY_HOST_KEY] === "string" && stored[LEGACY_HOST_KEY].trim() !== "") {
    const host = stored[LEGACY_HOST_KEY].trim();
    const roles = (settings.host_roles ?? {}) as HostRoles;
    settings.host_roles = { [host]: roles[host] ?? DEFAULT_HOST_ROLE, ...roles };
  }
  if (settings.issue_sync === "on") settings.issue_sync = "all";
  settings.graph_resolution = resolutionRenamed(settings.graph_resolution);
  if (settings.repos !== null) {
    const repos = settings.repos as Record<string, Record<string, unknown>>;
    settings.repos = Object.fromEntries(Object.entries(repos).map(([name, policy]) => [name, repoPolicyRenamed(policy)]));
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

/** The old name a key read under its new one may sit at in the file. */
const KEYS_BEFORE_RENAME: Readonly<Record<string, string>> = { graph_resolution: RESOLUTION_KEY_BEFORE_RENAME, branching_strategy: STRATEGY_KEY_BEFORE_RENAME };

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

/**
 * Checks each key the file sets, in the file's order, by the rules a write is checked by, on the
 * value as normalisedSettings reads it (CONFIG.md, Example 9). `labels` is left to its own rule: a
 * list that breaks it reads as the default (Edge case 2). Throws SettingError naming the file, the
 * key's line and the rule.
 */
function checkStoredSettings(file: string, text: string, stored: Record<string, unknown>, settings: Settings): void {
  let lineOf: ((path: readonly string[]) => number | null) | null = null;
  for (const key of Object.keys(stored)) {
    // An old key is read only when the new one is not set; then its value is the new one's.
    const renamedTo = Object.keys(KEYS_BEFORE_RENAME).find((now) => KEYS_BEFORE_RENAME[now] === key);
    const name = renamedTo !== undefined && !Object.hasOwn(stored, renamedTo) ? renamedTo : key;
    if (name === LEGACY_HOST_KEY) {
      try {
        validateLegacyHost(stored[key]);
      } catch (error) {
        if (!(error instanceof SettingError)) throw error;
        const line = (lineOf ??= tomlKeyLines(text))([key]);
        throw new SettingError(line === null ? `${file}: ${key}: ${error.message}` : `${file}:${line}: ${error.message}`, [key]);
      }
      continue;
    }
    if (name === RESOLUTION_KEY_BEFORE_RENAME || name === STRATEGY_KEY_BEFORE_RENAME || name === "labels") continue;
    try {
      validateSetting(name as SettingName, SETTING_NAMES.includes(name as SettingName) ? settings[name as SettingName] : stored[key]);
    } catch (error) {
      if (!(error instanceof SettingError)) throw error;
      const keyPath = error.keyPath ?? [key];
      lineOf ??= tomlKeyLines(text);
      const line = keyLine(lineOf, keyPath);
      throw new SettingError(line === null ? `${file}: ${keyPath.join(".")}: ${error.message}` : `${file}:${line}: ${error.message}`, keyPath);
    }
  }
}

/**
 * The settings in the config file in `folder`, every key null when the file is missing. Throws
 * SettingError naming the file and the line when the file does not parse, or when a key breaks the
 * rule a write would check it by: there is no fallback.
 */
export function readConfigFile(folder: string): Settings {
  const file = configFilePath(folder);
  if (!existsSync(file)) return defaultSettings();
  const text = readFileSync(file, "utf8");
  let stored: Record<string, unknown>;
  try {
    stored = Bun.TOML.parse(text) as Record<string, unknown>;
  } catch (error) {
    const line = parseErrorLine(file);
    const reason = (error as Error).message.replace(/^TOML Parse error: /, "");
    throw new SettingError(`${file} does not parse as TOML${line === null ? "" : ` at line ${line}`}: ${reason}; fix that line, or ask the Human to`);
  }
  const settings = normalisedSettings(stored);
  checkStoredSettings(file, text, stored, settings);
  return settings;
}

/**
 * The settings of the project in `projectDir`, read from its config file alone: for a reader that
 * cannot open the record (CONFIG.md, Example 1). Throws SettingError when the file does not parse.
 */
export function readProjectSettings(projectDir: string): Settings {
  return readConfigFile(path.join(projectDir, PROJECT_DIR_NAME));
}

/**
 * The config file's text for `settings`: the header line, then each set key in SETTING_NAMES
 * order, unset keys left out.
 */
export function configFileContents(settings: Partial<Settings>): string {
  const table: TomlTable = {};
  for (const name of SETTING_NAMES) {
    const value = settings[name];
    if (value !== null && value !== undefined) table[name] = value as TomlTable[string];
  }
  return `${CONFIG_FILE_HEADER}\n${emitToml(table)}`;
}

/** Writes `settings` as the config file in `folder`, as configFileContents words it. Atomic: a temp file renamed over the old one. */
export function writeConfigFile(folder: string, settings: Settings): void {
  writeAtomically(configFilePath(folder), configFileContents(settings));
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

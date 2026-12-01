// The project's settings in force: `config.toml` in the folder that holds the record
// (CONFIG.md, "Project settings live in a config file"; trustmybot/tmb#305). tmb reads every setting
// from this file and writes it whole; the record keeps only the history of the writes.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";
import { CONFIG_FILE_NAME } from "./project.ts";
import { RESOLUTION_KEY_BEFORE_RENAME, repoPolicyRenamed, resolutionRenamed } from "./setting-renames.ts";
import { SETTING_NAMES, type Settings } from "./setting-types.ts";
import { SettingError } from "./setting-validation.ts";
import { emitToml, type TomlTable } from "./toml.ts";

/** The file's first line: the only fence around it (CONFIG.md, Example 6). */
export const CONFIG_FILE_HEADER = "# Only the Human edits this file, or an agent with the Human's approval.";

/** The config file in `folder`, the folder that holds the record. */
export function configFilePath(folder: string): string {
  return path.join(folder, CONFIG_FILE_NAME);
}

/**
 * Today's names for values stored under older ones: issue sync on reads as all, and the resolution
 * strategy's old key and values read as the new ones, for the workspace and each repo.
 */
export function normalisedSettings(stored: Record<string, unknown>): Settings {
  const settings: Record<string, unknown> = {};
  for (const name of SETTING_NAMES) settings[name] = stored[name] ?? null;
  if (settings.graph_resolution === null) settings.graph_resolution = stored[RESOLUTION_KEY_BEFORE_RENAME] ?? null;
  if (settings.issue_sync === "on") settings.issue_sync = "all";
  settings.graph_resolution = resolutionRenamed(settings.graph_resolution);
  if (settings.repos !== null) {
    const repos = settings.repos as Record<string, Record<string, unknown>>;
    settings.repos = Object.fromEntries(Object.entries(repos).map(([name, policy]) => [name, repoPolicyRenamed(policy)]));
  }
  return settings as Settings;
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
 * The settings in the config file in `folder`, every key null when the file is missing. Throws
 * SettingError naming the file and the line when the file does not parse: there is no fallback.
 */
export function readConfigFile(folder: string): Settings {
  const file = configFilePath(folder);
  if (!existsSync(file)) return normalisedSettings({});
  const text = readFileSync(file, "utf8");
  let stored: Record<string, unknown>;
  try {
    stored = Bun.TOML.parse(text) as Record<string, unknown>;
  } catch (error) {
    const line = parseErrorLine(file);
    const reason = (error as Error).message.replace(/^TOML Parse error: /, "");
    throw new SettingError(`${file} does not parse as TOML${line === null ? "" : ` at line ${line}`}: ${reason}; fix that line, or ask the Human to`);
  }
  return normalisedSettings(stored);
}

/**
 * The settings of the project in `projectDir`, read from its config file alone: for a reader that
 * cannot open the record (CONFIG.md, Example 1). Throws SettingError when the file does not parse.
 */
export function readProjectSettings(projectDir: string): Settings {
  return readConfigFile(path.join(projectDir, PROJECT_DIR_NAME));
}

/**
 * Writes `settings` as the config file in `folder`: the header line, then each set key in
 * SETTING_NAMES order, unset keys left out. Atomic: a temp file renamed over the old one.
 */
export function writeConfigFile(folder: string, settings: Settings): void {
  const table: TomlTable = {};
  for (const name of SETTING_NAMES) {
    const value = settings[name];
    if (value !== null && value !== undefined) table[name] = value as TomlTable[string];
  }
  writeAtomically(configFilePath(folder), `${CONFIG_FILE_HEADER}\n${emitToml(table)}`);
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

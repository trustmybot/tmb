// How `config.toml` is written for a person to read and grep: the settings in fixed groups, each
// under a comment heading, with the options of a setting that takes one of a fixed set listed
// above it (CONFIG.md, "The file's layout").
import { RESOLUTION_STRATEGIES } from "../graph/index.ts";
import { THEME_SETTING_NAMES, THEME_SETTINGS } from "../../theme-settings.ts";
import type { IgnoredLines } from "./retired-keys.ts";
import { HOST_ROLES, PR_MERGERS, REPO_DEFAULT_NAMES, REPO_DEFAULTS_KEY, REPO_POLICY_FIELDS, type SettingName, type Settings, isSyncList, SYNC_KINDS, SYNC_OWN_VALUES, SYNC_VALUES, type SyncSettings, TMB_FILES_VALUES } from "./setting-types.ts";
import { type TomlTable, type TomlValue, tomlInlineTableBlock, tomlLines, tomlTableBlock } from "./toml.ts";

/** The file's first line: the only fence around it (CONFIG.md, Example 6). */
export const CONFIG_FILE_HEADER = "# Only the Human edits this file, or an agent with the Human's approval.";

/** The lines after the first: where to ask, and where every key is explained. */
const CONFIG_FILE_POINTERS = [
  '# For what a setting does and which value to pick, ask your planner: "explain my config.toml"',
  "# Every key: CONFIG.md, in tmb's repository",
];

/** The values a setting may take, for the settings that take one of a fixed set; the lists are the code's own. */
const OPTIONS: Partial<Record<SettingName, readonly string[]>> = {
  pr_merger: PR_MERGERS,
  tmb_files: TMB_FILES_VALUES,
  graph_resolution: RESOLUTION_STRATEGIES,
};

/** What stands above `attribution`: what it does, its values and the risk of turning it off. */
const ATTRIBUTION_COMMENT = [
  "# Ends each issue, comment and pull request body posted to the remote",
  "# with a line saying whose decision it was. Valid values: true, false.",
  "# RISK when false: the Human and the planner share one remote account,",
  "# so a reader cannot tell which of them a post speaks for.",
];

/** The comment above a setting: its options, for host_roles the roles each host takes, for attribution its own. */
function optionsComment(name: SettingName): string[] {
  if (name === "attribution") return ATTRIBUTION_COMMENT;
  if (name === "host_roles") return [`# each host: ${HOST_ROLES.join(" | ")}`];
  const options = OPTIONS[name];
  return options === undefined ? [] : [`# ${options.join(" | ")}`];
}

/** The scalar settings by group, in the file's order; a group with no key set is left out. */
const GROUPS: readonly { heading: string; names: readonly SettingName[] }[] = [
  { heading: "Workflow", names: ["pr_merger", "base_branch", "checks", "shared_folders"] },
  { heading: "Issues", names: ["account", "attribution"] },
  { heading: "Hosts", names: ["tmb_files", "host_roles", "role_hosts", "role_models"] },
];

/** The settings a group writes as tables after its scalar keys, so no key after them lands inside one. */
const TABLED: readonly SettingName[] = ["role_models"];

const isSet = (value: unknown): boolean => value !== null && value !== undefined;
const asToml = (value: unknown): TomlValue => value as TomlValue;

/** The lines of each setting of `names` that is set, each under its options comment; a tabled setting is left to tableBlocks. */
function settingBlock(settings: Partial<Settings>, names: readonly SettingName[]): string[] {
  return names.filter((name) => isSet(settings[name]) && !TABLED.includes(name)).flatMap((name) => [...optionsComment(name), ...tomlLines({ [name]: asToml(settings[name]) })]);
}

/** One `[role_models.<host>]` table per host, in the host's id order, each role's pair an inline table; a host with no role has its header alone. */
function roleModelBlocks(settings: Partial<Settings>): string[][] {
  if (!isSet(settings.role_models)) return [];
  const hosts = settings.role_models as Record<string, Record<string, unknown>>;
  return Object.keys(hosts)
    .sort()
    .map((host) => tomlInlineTableBlock(["role_models", host], hosts[host] as TomlTable));
}

/** One repo's policy as a table: its fields in a fixed order. */
function repoBlock(name: string, policy: Record<string, unknown>, ignored: readonly string[] = []): string[] {
  const table: TomlTable = {};
  for (const field of REPO_POLICY_FIELDS) if (isSet(policy[field])) table[field] = asToml(policy[field]);
  return [...tomlTableBlock(["repos", name], table), ...ignored];
}

/** The `[dashboard]` table: each Theme setting the project sets, under its options comment. */
function dashboardBlock(dashboard: NonNullable<Settings["dashboard"]>): string[] {
  const set = THEME_SETTING_NAMES.filter((name) => isSet(dashboard[name]));
  return ["[dashboard]", ...set.flatMap((name) => [`# ${THEME_SETTINGS[name].values.join(" | ")}`, ...tomlLines({ [name]: asToml(dashboard[name]) })])];
}

/** The `[sync]` table's own keys first, as TOML needs them before any table inside it, then one `[sync.<kind>]` table per kind set, each key under its values; an empty setting is its header alone. */
function syncBlocks(sync: SyncSettings): string[][] {
  const own = (Object.keys(SYNC_OWN_VALUES) as (keyof typeof SYNC_OWN_VALUES)[]).filter((key) => isSet(sync[key])).flatMap((key) => [`# ${SYNC_OWN_VALUES[key].join(" | ")}`, ...tomlLines({ [key]: asToml(sync[key]) })]);
  const blocks = SYNC_KINDS.flatMap((kind) => {
    const table = sync[kind] as Record<string, unknown> | undefined;
    if (table === undefined) return [];
    const values: Readonly<Record<string, readonly string[]>> = SYNC_VALUES[kind];
    const comment = (key: string): string => (key === "enabled" ? "# true | false" : `# ${isSyncList(key) ? "a list of " : ""}${values[key]!.join(" | ")}`);
    const lines = ["enabled", ...Object.keys(values)].filter((key) => isSet(table[key])).flatMap((key) => [comment(key), ...tomlLines({ [key]: asToml(table[key]) })]);
    return [[`[sync.${kind}]`, ...lines]];
  });
  return own.length > 0 || blocks.length === 0 ? [["[sync]", ...own], ...blocks] : blocks;
}

/**
 * The config file's text for `settings`: the header, then each set key in its group, scalar keys
 * first, a group's tables (one `[role_models.<host>]` per host) after its keys, then the `[sync]` keys and the `[sync.<kind>]` tables, the `[dashboard]` table, the `[repo_defaults]` table and one `[repos.<name>]` table per repo in name order.
 * Unset keys are left out. `ignored` is the old file's ignored keys, each written back in its table.
 */
export function configFileContents(settings: Partial<Settings>, ignored: IgnoredLines = { top: [], defaults: [], repos: {} }): string {
  const sections: string[][] = [[CONFIG_FILE_HEADER, ...CONFIG_FILE_POINTERS]];
  // Before any table header, so they stay top-level keys.
  if (ignored.top.length > 0) sections.push(ignored.top);
  for (const group of GROUPS) {
    const block = settingBlock(settings, group.names);
    const tables = group.names.includes("role_models") ? roleModelBlocks(settings) : [];
    // An empty role_models has no host table to hold it, so it stays one key before the tables.
    const empty = group.names.includes("role_models") && isSet(settings.role_models) && tables.length === 0 ? ["role_models = {}"] : [];
    const lines = [...block, ...empty, ...tables.flatMap((table, at) => [...(at === 0 && block.length + empty.length === 0 ? [] : [""]), ...table])];
    if (lines.length > 0) sections.push([`# ${group.heading}`, ...lines]);
  }
  if (isSet(settings.sync)) sections.push(["# Sync: what comes in from the remote, one table per kind", ...syncBlocks(settings.sync!).flatMap((block, at) => [...(at === 0 ? [] : [""]), ...block])]);
  if (isSet(settings.dashboard)) sections.push(["# Dashboard: its Theme settings", ...dashboardBlock(settings.dashboard!)]);
  const defaults = [...settingBlock(settings, REPO_DEFAULT_NAMES), ...ignored.defaults];
  if (defaults.length > 0) sections.push(["# Repo defaults: what a repo follows when it sets none", `[${REPO_DEFAULTS_KEY}]`, ...defaults]);
  if (isSet(settings.repos)) {
    const repos = settings.repos as Record<string, Record<string, unknown>>;
    const names = Object.keys(repos).sort();
    sections.push(["# Repos", ...(names.length === 0 ? ["[repos]"] : names.flatMap((name, at) => [...(at === 0 ? [] : [""]), ...repoBlock(name, repos[name]!, ignored.repos[name])]))]);
  }
  return `${sections.map((section) => section.join("\n")).join("\n\n")}\n`;
}

/** Every setting in the order the file writes them; CONFIG.md's key headings follow it. */
export const CONFIG_FILE_SETTING_ORDER: readonly SettingName[] = [...GROUPS.flatMap((group) => group.names), "sync", "dashboard", ...REPO_DEFAULT_NAMES, "repos"];

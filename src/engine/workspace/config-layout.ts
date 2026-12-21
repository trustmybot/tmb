// How `config.toml` is written for a person to read and grep: the settings in fixed groups, each
// under a comment heading, with the options of a setting that takes one of a fixed set listed
// above it (CONFIG.md, "The file's layout").
import { RESOLUTION_STRATEGIES } from "../graph/index.ts";
import { BRANCHING_STRATEGIES, HOST_ROLES, ISSUE_SYNC_MODES, PR_MERGERS, REPO_DEFAULT_NAMES, REPO_DEFAULTS_KEY, REPO_POLICY_FIELDS, type SettingName, type Settings } from "./setting-types.ts";
import { type TomlTable, type TomlValue, tomlLines, tomlTableBlock } from "./toml.ts";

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
  issue_sync: ISSUE_SYNC_MODES,
  branching_strategy: BRANCHING_STRATEGIES,
  graph_resolution: RESOLUTION_STRATEGIES,
};

/** The comment line above a setting: its options, and for host_roles the roles each host takes. */
function optionsComment(name: SettingName): string[] {
  if (name === "host_roles") return [`# each host: ${HOST_ROLES.join(" | ")}`];
  const options = OPTIONS[name];
  return options === undefined ? [] : [`# ${options.join(" | ")}`];
}

/** The scalar settings by group, in the file's order; a group with no key set is left out. */
const GROUPS: readonly { heading: string; names: readonly SettingName[] }[] = [
  { heading: "Workflow", names: ["pr_merger", "base_branch", "checks", "shared_folders"] },
  { heading: "Issues", names: ["issue_sync", "account"] },
  { heading: "Hosts", names: ["host_roles", "role_models"] },
  { heading: "Labels", names: ["labels"] },
];

const isSet = (value: unknown): boolean => value !== null && value !== undefined;
const asToml = (value: unknown): TomlValue => value as TomlValue;

/** The lines of each setting of `names` that is set, each under its options comment. */
function settingBlock(settings: Partial<Settings>, names: readonly SettingName[]): string[] {
  return names.filter((name) => isSet(settings[name])).flatMap((name) => [...optionsComment(name), ...tomlLines({ [name]: asToml(settings[name]) })]);
}

/** One repo's policy as a table: its fields in a fixed order. */
function repoBlock(name: string, policy: Record<string, unknown>): string[] {
  const table: TomlTable = {};
  for (const field of REPO_POLICY_FIELDS) if (isSet(policy[field])) table[field] = asToml(policy[field]);
  return tomlTableBlock(["repos", name], table);
}

/**
 * The config file's text for `settings`: the header, then each set key in its group, scalar keys
 * first, then the `[repo_defaults]` table and one `[repos.<name>]` table per repo in name order.
 * Unset keys are left out.
 */
export function configFileContents(settings: Partial<Settings>): string {
  const sections: string[][] = [[CONFIG_FILE_HEADER, ...CONFIG_FILE_POINTERS]];
  for (const group of GROUPS) {
    const block = settingBlock(settings, group.names);
    if (block.length > 0) sections.push([`# ${group.heading}`, ...block]);
  }
  const defaults = settingBlock(settings, REPO_DEFAULT_NAMES);
  if (defaults.length > 0) sections.push(["# Repo defaults: what a repo follows when it sets none", `[${REPO_DEFAULTS_KEY}]`, ...defaults]);
  if (isSet(settings.repos)) {
    const repos = settings.repos as Record<string, Record<string, unknown>>;
    const names = Object.keys(repos).sort();
    sections.push(["# Repos", ...(names.length === 0 ? ["[repos]"] : names.flatMap((name, at) => [...(at === 0 ? [] : [""]), ...repoBlock(name, repos[name]!)]))]);
  }
  return `${sections.map((section) => section.join("\n")).join("\n\n")}\n`;
}

/** Every setting in the order the file writes them; CONFIG.md's key headings follow it. */
export const CONFIG_FILE_SETTING_ORDER: readonly SettingName[] = [...GROUPS.flatMap((group) => group.names), ...REPO_DEFAULT_NAMES, "repos"];

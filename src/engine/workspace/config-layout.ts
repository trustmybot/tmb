// How `config.toml` is written for a person to read and grep: the settings in fixed groups, each
// under a comment heading, and each key with a comment that names its values or says what it
// takes (CONFIG.md, "Project settings live in a config file").
import { RESOLUTION_STRATEGIES } from "../graph/index.ts";
import { THEME_SETTING_NAMES, THEME_SETTINGS } from "../../theme-settings.ts";
import type { IgnoredLines } from "./retired-keys.ts";
import { FROM_REMOTE, HOST_ROLES, PR_MERGERS, type PrTests, REPO_DEFAULT_NAMES, REPO_DEFAULTS_KEY, REPO_POLICY_FIELDS, type RepoPolicy, type SettingName, type Settings, SYNC_KINDS, SYNC_OWN_VALUES, SYNC_VALUES, type SyncSettings, TMB_FILES_VALUES } from "./setting-types.ts";
import { COVERED_KINDS } from "./sync-preset.ts";
import { type TomlTable, type TomlValue, tomlInlineTableBlock, tomlLines, tomlTableBlock } from "./toml.ts";

/** The file's first line: the only fence around it (CONFIG.md, Example 6). */
export const CONFIG_FILE_HEADER = "# Only the Human edits this file, or an agent with the Human's approval.";

/** The lines after the first: where to ask, and where every key is explained. */
const CONFIG_FILE_POINTERS = [
  '# For what a setting does and which value to pick, ask your planner: "explain my config.toml"',
  "# Every key: CONFIG.md, in tmb's repository",
];

/** The longest line that still takes its comment behind the value, in characters. */
const LINE_WIDTH = 80;

const oneOf = (values: readonly string[]): string => values.join(" | ");
const ON_OR_OFF = oneOf(["true", "false"]);

/** The settings written key by key, each key under its own comment. */
type KeyedSetting = "sync" | "dashboard" | "repos" | "pr_tests";

/**
 * What each setting and repo policy field takes, as its comment says it: the values of a fixed set,
 * from the code's own lists, else a few words, which CONFIG.md's Type line of the key repeats.
 */
export const VALUE_COMMENTS: Readonly<Record<Exclude<SettingName | keyof RepoPolicy, KeyedSetting>, string>> = {
  pr_merger: oneOf(PR_MERGERS),
  base_branch: "a branch name",
  checks: "commands run at each task's close",
  shared_folders: "folders inside the repo",
  account: "your logins on the remote",
  attribution: ON_OR_OFF,
  tmb_files: oneOf(TMB_FILES_VALUES),
  host_roles: `each host: ${oneOf(HOST_ROLES)}`,
  role_hosts: "each role: the id of the host that runs it",
  role_models: "each role: a model, and an effort or none",
  graph_resolution: oneOf(RESOLUTION_STRATEGIES),
  issue_remote: "a git remote's name, or an owner/name",
  labels: `groups of labels, each label with a description, or "${FROM_REMOTE}"`,
  types: `each issue type with what it means, or "${FROM_REMOTE}"`,
  fields: `each issue field with the values it allows, or "${FROM_REMOTE}"`,
  required: `${ON_OR_OFF}; labels and fields also take names`,
  // A policy holds each of these only as the one value.
  exempt: "true",
  git: "false",
};

/** The same for the two keys of `pr_tests`. */
export const PR_TESTS_COMMENTS: Readonly<Record<keyof PrTests, string>> = {
  command: "the command that runs the full test suite",
  report: "the path of the JUnit XML report it writes",
};

/** What stands above `attribution`: what it does and the risk of turning it off. */
const ATTRIBUTION_RISK = [
  "# Ends each issue, comment and pull request body posted to the remote",
  "# with a line saying whose decision it was.",
  "# RISK when false: the Human and the planner share one remote account,",
  "# so a reader cannot tell which of them a post speaks for.",
];

/** What stands above `sync.preset`: the keys it decides, and those it leaves alone. */
const PRESET_SCOPE = [
  `# Sets enabled and filter of ${COVERED_KINDS.slice(0, -1).join(", ")} and ${COVERED_KINDS.at(-1)};`,
  "# change one of those and the preset becomes custom. The other sync keys",
  "# still apply, except under ignore, which turns all of sync off.",
];

/** A key's lines with its comment: behind the value when that one line fits, else on the line above the first. */
function commented(comment: string, lines: readonly string[]): string[] {
  const behind = `${lines[0]} # ${comment}`;
  // Spread, so a character outside the BMP counts as one.
  return lines.length === 1 && [...behind].length <= LINE_WIDTH ? [behind] : [`# ${comment}`, ...lines];
}

/** The settings by group, in the file's order; a group with no key set is left out. */
const GROUPS: readonly { heading: string; names: readonly SettingName[] }[] = [
  { heading: "Workflow", names: ["pr_merger", "base_branch", "checks", "shared_folders"] },
  { heading: "Remote", names: ["account", "attribution", "sync"] },
  { heading: "Hosts", names: ["tmb_files", "host_roles", "role_hosts", "role_models"] },
];

/** The settings a group writes as tables after its scalar keys, so no key after them lands inside one. */
const TABLED: readonly SettingName[] = ["role_models"];

const isSet = (value: unknown): boolean => value !== null && value !== undefined;
const asToml = (value: unknown): TomlValue => value as TomlValue;

/**
 * `sync` as dotted keys, so the keys after it stay top-level ones: its own keys first, then each
 * kind's in the kinds' order, each key with its values. An empty setting, or an empty kind, is one
 * empty inline table, so it reads back as set.
 */
function syncLines(sync: SyncSettings): string[] {
  const own = (Object.keys(SYNC_OWN_VALUES) as (keyof typeof SYNC_OWN_VALUES)[]).filter((key) => isSet(sync[key])).flatMap((key) => [...(key === "preset" ? PRESET_SCOPE : []), ...commented(oneOf(SYNC_OWN_VALUES[key]), tomlLines({ sync: { [key]: asToml(sync[key]) } }))]);
  const kinds = SYNC_KINDS.flatMap((kind) => {
    const table = sync[kind] as Record<string, unknown> | undefined;
    if (!isSet(table)) return [];
    const comments: Record<string, string> = { enabled: ON_OR_OFF };
    for (const [key, values] of Object.entries<readonly string[]>(SYNC_VALUES[kind])) comments[key] = oneOf(values);
    const lines = Object.keys(comments).filter((key) => isSet(table![key])).flatMap((key) => commented(comments[key]!, tomlLines({ sync: { [kind]: { [key]: asToml(table![key]) } } })));
    return lines.length > 0 ? lines : commented(`its keys: ${Object.keys(comments).join(", ")}`, tomlLines({ sync: { [kind]: {} } }));
  });
  const lines = [...own, ...kinds];
  return lines.length > 0 ? lines : commented(`its keys: ${[...Object.keys(SYNC_OWN_VALUES), ...SYNC_KINDS].join(", ")}`, tomlLines({ sync: {} }));
}

/** The lines of one setting or repo policy field with its comment; `pr_tests` has one for each of its two keys. */
function keyLines(name: Exclude<SettingName | keyof RepoPolicy, "sync" | "dashboard" | "repos">, value: unknown): string[] {
  if (name === "pr_tests") return (Object.keys(PR_TESTS_COMMENTS) as (keyof PrTests)[]).flatMap((key) => commented(PR_TESTS_COMMENTS[key], tomlLines({ pr_tests: { [key]: (value as PrTests)[key] } })));
  return [...(name === "attribution" ? ATTRIBUTION_RISK : []), ...commented(VALUE_COMMENTS[name], tomlLines({ [name]: asToml(value) }))];
}

/** The lines of each setting of `names` that is set, each with its comment; a tabled setting is left to roleModelBlocks. */
function settingBlock(settings: Partial<Settings>, names: readonly SettingName[]): string[] {
  return names.filter((name) => isSet(settings[name]) && !TABLED.includes(name)).flatMap((name) => (name === "sync" ? syncLines(settings.sync!) : keyLines(name as Parameters<typeof keyLines>[0], settings[name])));
}

/** One `[role_models.<host>]` table per host, in the host's id order, each role's pair an inline table; a host with no role has its header alone. The setting's comment stands above the first. */
function roleModelBlocks(settings: Partial<Settings>): string[][] {
  if (!isSet(settings.role_models)) return [];
  const hosts = settings.role_models as Record<string, Record<string, unknown>>;
  return Object.keys(hosts)
    .sort()
    .map((host) => tomlInlineTableBlock(["role_models", host], hosts[host] as TomlTable))
    .map((table, at) => (at === 0 ? [`# ${VALUE_COMMENTS.role_models}`, ...table] : table));
}

/** One repo's policy as a table: its fields in a fixed order, each with its comment. */
function repoBlock(name: string, policy: Record<string, unknown>, ignored: readonly string[] = []): string[] {
  const fields = REPO_POLICY_FIELDS.filter((field) => isSet(policy[field])).flatMap((field) => keyLines(field, policy[field]));
  return [...tomlTableBlock(["repos", name], {}), ...fields, ...ignored];
}

/** The `[dashboard]` table: each Theme setting the project sets, with its values. */
function dashboardBlock(dashboard: NonNullable<Settings["dashboard"]>): string[] {
  const set = THEME_SETTING_NAMES.filter((name) => isSet(dashboard[name]));
  return ["[dashboard]", ...set.flatMap((name) => commented(oneOf(THEME_SETTINGS[name].values), tomlLines({ [name]: asToml(dashboard[name]) })))];
}

/**
 * The config file's text for `settings`: the header, then each set key in its group, a group's
 * tables (one `[role_models.<host>]` per host) after its keys, then the `[dashboard]` table, the
 * `[repo_defaults]` table and one `[repos.<name>]` table per repo in name order.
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
    const empty = group.names.includes("role_models") && isSet(settings.role_models) && tables.length === 0 ? commented(VALUE_COMMENTS.role_models, tomlLines({ role_models: {} })) : [];
    const lines = [...block, ...empty, ...tables.flatMap((table, at) => [...(at === 0 && block.length + empty.length === 0 ? [] : [""]), ...table])];
    if (lines.length > 0) sections.push([`# ${group.heading}`, ...lines]);
  }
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
export const CONFIG_FILE_SETTING_ORDER: readonly SettingName[] = [...GROUPS.flatMap((group) => group.names), "dashboard", ...REPO_DEFAULT_NAMES, "repos"];

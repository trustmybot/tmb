// How `config.toml` is written for a person to read and grep: the settings in fixed groups, each
// under a comment heading, and each key with a comment that names its values or says what it
// takes (CONFIG.md, "Project settings live in a config file").
import { DEFAULT_RESOLUTION_STRATEGY, RESOLUTION_STRATEGIES } from "../graph/index.ts";
import { THEME_SETTING_NAMES, THEME_SETTINGS } from "../../theme-settings.ts";
import type { IgnoredLines } from "./retired-keys.ts";
import { DEFAULT_ATTRIBUTION, DEFAULT_BOTOB, DEFAULT_PR_MERGER, DEFAULT_TMB_FILES, FROM_REMOTE, HOST_BILLINGS, HOST_ROLES, PR_MERGERS, PR_TESTS_PARTS, type PrTests, type PrTestsPart, type TestSuite, REPO_DEFAULT_NAMES, REPO_DEFAULTS_KEY, REPO_POLICY_FIELDS, type RepoPolicy, type SettingName, type Settings, type SettingValues, SYNC_DEFAULTS, SYNC_KINDS, SYNC_OWN_VALUES, SYNC_VALUES, type SyncSettings, TMB_FILES_VALUES } from "./setting-types.ts";
import { presetCovers, presetValues, syncPresetOf } from "./sync-preset.ts";
import { type TomlTable, type TomlValue, tomlComments, tomlInlineTableBlock, tomlLines, tomlTableBlock } from "./toml.ts";

/** The file's first line: the only fence around it (CONFIG.md, Example 6). */
export const CONFIG_FILE_HEADER = "# Only the user edits this file, or an agent with the user's approval.";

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
type KeyedSetting = "sync" | "dashboard" | "botob" | "repos" | "pr_tests";

/**
 * What each setting and repo policy field takes, as its comment says it: the values of a fixed set,
 * from the code's own lists, else a few words, which CONFIG.md's Type line of the key repeats.
 * `graph_resolution` takes code-graph's list, so it has no comment while code-graph is not loaded.
 */
export const VALUE_COMMENTS: Readonly<Record<Exclude<SettingName | keyof RepoPolicy, KeyedSetting | "graph_resolution">, string> & { graph_resolution: string | null }> = {
  pr_merger: oneOf(PR_MERGERS),
  base_branch: "a branch name",
  checks: "commands run at each task's close",
  shared_folders: "folders inside the repo",
  account: "your logins on the remote",
  wake_from: "logins whose comments may wake a session",
  attribution: ON_OR_OFF,
  tmb_files: oneOf(TMB_FILES_VALUES),
  host_roles: `each host: ${oneOf(HOST_ROLES)}`,
  host_billing: `each host: ${oneOf(HOST_BILLINGS)}`,
  role_hosts: "each role: the id of the host that runs it",
  role_models: "each role: a model, and an effort, server or billing if any",
  // Read when a line is written, not as this module loads: the list is undefined when code-graph did not
  // load, and tmb must still start to say so.
  get graph_resolution() {
    return RESOLUTION_STRATEGIES === undefined ? null : oneOf(RESOLUTION_STRATEGIES);
  },
  issue_remote: "a git remote's name, or an owner/name",
  labels: `groups of labels, each label with a description, or "${FROM_REMOTE}"`,
  types: `each issue type with what it means, or "${FROM_REMOTE}"`,
  fields: `each issue field with the values it allows, or "${FROM_REMOTE}"`,
  required: `${ON_OR_OFF}; labels and fields also take names`,
  // A policy holds each of these only as the one value.
  exempt: "true",
  git: "false",
};

/** The same for the keys of `pr_tests`, by their path in it. */
const REPORT_COMMENT = "the path of the JUnit XML report it writes";
const RETRY_COMMENT = "the command that runs only the failed tests' files again";
export const PR_TESTS_COMMENTS: Readonly<Record<keyof TestSuite | `${PrTestsPart}.${keyof TestSuite}`, string>> = {
  command: "the command that runs the tests of every review",
  report: REPORT_COMMENT,
  retry: RETRY_COMMENT,
  "deep.command": "the command that runs the tests a deep review adds",
  "deep.report": REPORT_COMMENT,
  "deep.retry": RETRY_COMMENT,
  "panel.command": "the command that runs the tests a panel adds",
  "panel.report": REPORT_COMMENT,
  "panel.retry": RETRY_COMMENT,
};

/** `pr_tests` as dotted keys: its own command, report and retry, then each part's. */
function prTestsLines(tests: PrTests): string[] {
  const suiteLines = (suite: Partial<TestSuite> | undefined, part?: PrTestsPart): string[] =>
    (["command", "report", "retry"] as const).flatMap((key) => {
      const text = suite?.[key];
      if (text === undefined) return [];
      const table = { [key]: text };
      return commented(PR_TESTS_COMMENTS[part === undefined ? key : (`${part}.${key}` as const)], tomlLines({ pr_tests: part === undefined ? table : { [part]: table } }));
    });
  return [...suiteLines(tests), ...PR_TESTS_PARTS.flatMap((part) => suiteLines(tests[part], part))];
}

/** What stands above `attribution`: what it does and the risk of turning it off. */
const ATTRIBUTION_RISK = [
  "# Ends each issue, comment and pull request body posted to the remote",
  "# with a line saying whose decision it was.",
  "# RISK when false: the user and the planner share one remote account,",
  "# so a reader cannot tell which of them a post speaks for.",
];

/** What stands above `deliver_requests`: what it lets tmb do. */
const COMMENT_WAKES = ["# Lets the syncer wake this project's planners through BoToB, for GitHub", "# comments that wake_from allows."];

/** What stands above `sync.issues.push`: what its values send, and the risk of the ones that post. */
const PUSH_RISK = [
  "# fields: your change to a remote issue's labels, type, assignees or priority.",
  "# issues, notes, decisions: each one written in tmb from then on, by you or",
  "# by an agent in its own words, is posted under the account gh is signed",
  "# in as. An issue not queued, as an older one, only when you edit it, whole.",
  "# RISK: a public repo shows them to anyone at once, and an @name in one",
  "# notifies that person.",
];

/** What stands above each group of sync keys: whether a preset sets them. */
const PRESET_SETS = ["# The preset sets the keys in this group.", "# Change one of them and the preset becomes custom.", "# ignore still brings in your own pull requests and the issues tmb works on."];
const PRESET_NEVER_SETS = ["# The preset never changes the keys in this group."];

/** A key's lines with its comment, if it has one: behind the value when that one line fits, else on the line above the first. */
function commented(comment: string | null, lines: readonly string[]): string[] {
  if (comment === null) return [...lines];
  const behind = `${lines[0]} # ${comment}`;
  // Spread, so a character outside the BMP counts as one.
  return lines.length === 1 && [...behind].length <= LINE_WIDTH ? [behind] : [`# ${comment}`, ...lines];
}

/** The words that mark a commented-out line: tmb reads its setting as unset. */
const NOT_SET = "not set";

/** `line` commented out and marked as not set, with what it takes. */
function notSetLines(comment: string | null, line: string): string[] {
  return commented(comment === null ? NOT_SET : `${NOT_SET}: ${comment}`, [`# ${line}`]);
}

/** The settings by group, in the file's order. */
const GROUPS: readonly { heading: string; names: readonly SettingName[] }[] = [
  { heading: "Workflow", names: ["pr_merger", "base_branch", "checks", "shared_folders"] },
  { heading: "Remote", names: ["account", "wake_from", "attribution", "sync"] },
  { heading: "Hosts", names: ["tmb_files", "host_roles", "host_billing", "role_hosts", "role_models"] },
];

/** The settings a group writes as tables after its scalar keys, so no key after them lands inside one. */
const TABLED: readonly SettingName[] = ["role_models"];

const isSet = (value: unknown): boolean => value !== null && value !== undefined;
const asToml = (value: unknown): TomlValue => value as TomlValue;

/**
 * `sync` as dotted keys, so the keys after it stay top-level ones, in up to three parts, each after
 * a blank line: `enabled`, the keys a preset sets, then those it never changes, each kind's in the
 * kinds' order. With `everyKey`, a key left out is a commented-out line with the value in force, as
 * nobody set it; else it is left out, and so is a part with nothing to hold. An empty setting, or an
 * empty kind, is one empty inline table, so it reads back as set; no commented-out key stands beside
 * it, as TOML refuses a key added to an inline table. An empty kind stands where its `enabled` would.
 */
function syncLines(sync: SyncSettings | null, everyKey: boolean): string[] {
  const ownKeys = Object.keys(SYNC_OWN_VALUES) as (keyof typeof SYNC_OWN_VALUES)[];
  if (sync !== null && ![...ownKeys, ...SYNC_KINDS].some((key) => isSet(sync[key]))) return ["", ...commented(`its keys: ${[...ownKeys, ...SYNC_KINDS].join(", ")}`, tomlLines({ sync: {} }))];
  const preset = syncPresetOf(sync);
  const keyLine = (comment: string, value: unknown, inForce: unknown, tableOf: (value: TomlValue) => TomlTable, above: readonly string[] = []): string[] => {
    if (isSet(value)) return [...above, ...commented(comment, tomlLines({ sync: tableOf(asToml(value)) }))];
    return everyKey ? [...above, ...notSetLines(comment, tomlLines({ sync: tableOf(asToml(inForce)) })[0]!)] : [];
  };
  const ownInForce = { enabled: true, preset, mentions_from: SYNC_DEFAULTS.mentions_from };
  const own = (key: keyof typeof SYNC_OWN_VALUES): string[] => keyLine(oneOf(SYNC_OWN_VALUES[key].map(String)), sync?.[key], ownInForce[key], (value) => ({ [key]: value }));
  const kinds = (covered: boolean): string[] =>
    SYNC_KINDS.flatMap((kind) => {
      const table = sync?.[kind] as Record<string, unknown> | undefined;
      const comments: Record<string, string> = { enabled: ON_OR_OFF };
      for (const [key, values] of Object.entries<readonly string[]>(SYNC_VALUES[kind])) comments[key] = oneOf(values);
      const keys = Object.keys(comments);
      if (isSet(table) && !keys.some((key) => isSet(table![key]))) return presetCovers(kind, "enabled") === covered ? commented(`its keys: ${keys.join(", ")}`, tomlLines({ sync: { [kind]: {} } })) : [];
      const inForce: Record<string, unknown> = { ...SYNC_DEFAULTS[kind], ...presetValues(preset, kind) };
      return keys.filter((key) => presetCovers(kind, key) === covered).flatMap((key) => keyLine(comments[key]!, table?.[key], inForce[key], (value) => ({ [kind]: { [key]: value } }), key === "push" ? PUSH_RISK : []));
    });
  const headed = (heading: readonly string[], lines: readonly string[]): string[] => (lines.length === 0 ? [] : [...heading, ...lines]);
  const parts = [own("enabled"), headed(PRESET_SETS, [...own("preset"), ...kinds(true)]), headed(PRESET_NEVER_SETS, [...own("mentions_from"), ...kinds(false)])];
  return parts.filter((part) => part.length > 0).flatMap((part) => ["", ...part]);
}

/** `pr_tests` commented out: its own keys, and the parts that take the same ones. */
function prTestsNotSet(): string[] {
  const keys = (["command", "report", "retry"] as const).flatMap((key) => notSetLines(PR_TESTS_COMMENTS[key], tomlLines({ pr_tests: { [key]: "" } })[0]!));
  return [`# pr_tests needs command and report; its parts ${PR_TESTS_PARTS.join(" and ")} take the same keys.`, ...keys];
}

/** The keys of `[botob]`, each commented out with the value in force when `botob` leaves it out. */
const botobKeyLines = (botob: NonNullable<Settings["botob"]>): string[] =>
  (["enabled", "deliver_requests"] as const).flatMap((key) => [
    ...(key === "deliver_requests" ? COMMENT_WAKES : []),
    ...(botob[key] === undefined ? notSetLines(ON_OR_OFF, tomlLines({ [key]: DEFAULT_BOTOB[key] })[0]!) : commented(ON_OR_OFF, tomlLines({ [key]: botob[key] }))),
  ]);

/** One commented-out line for a setting, holding `example`. */
const notSetAs = (name: Exclude<SettingName, KeyedSetting>, example: TomlValue) => ({ notSet: () => notSetLines(VALUE_COMMENTS[name], tomlLines({ [name]: example })[0]!) });

/**
 * How the file shows each setting while it is unset: written with its default, where unset and the
 * default behave alike everywhere, else as commented-out lines, as unset also says "not answered yet",
 * "follow the remote" or "tmb has no list" there. A default is read when a line is written: code-graph's is
 * undefined while code-graph is not loaded.
 */
const WHEN_UNSET: { readonly [N in SettingName]: { readonly written: () => SettingValues[N] | undefined } | { readonly notSet: () => string[] } } = {
  pr_merger: { written: () => DEFAULT_PR_MERGER },
  base_branch: notSetAs("base_branch", ""),
  checks: notSetAs("checks", []),
  shared_folders: notSetAs("shared_folders", []),
  account: notSetAs("account", []),
  wake_from: { written: () => [] },
  attribution: { written: () => DEFAULT_ATTRIBUTION },
  sync: { notSet: () => syncLines(null, true) },
  tmb_files: { written: () => DEFAULT_TMB_FILES },
  host_roles: notSetAs("host_roles", {}),
  host_billing: notSetAs("host_billing", {}),
  role_hosts: { written: () => ({}) },
  role_models: notSetAs("role_models", {}),
  dashboard: { written: () => Object.fromEntries(THEME_SETTING_NAMES.map((name) => [name, THEME_SETTINGS[name].fallback])) },
  botob: { notSet: () => [...notSetLines(null, "[botob]"), ...botobKeyLines({})] },
  graph_resolution: { written: () => DEFAULT_RESOLUTION_STRATEGY },
  issue_remote: notSetAs("issue_remote", ""),
  pr_tests: { notSet: prTestsNotSet },
  labels: notSetAs("labels", FROM_REMOTE),
  types: notSetAs("types", FROM_REMOTE),
  fields: notSetAs("fields", FROM_REMOTE),
  required: notSetAs("required", {}),
  repos: { notSet: () => notSetLines("a workspace's repo, with its own base_branch and settings", "[repos.<name>]") },
};

/** `settings` with the default of each unset setting the file writes one for, the keys `dashboard` leaves out included. */
function withWrittenDefaults(settings: Partial<Settings>): Partial<Settings> {
  const written: Record<string, unknown> = { ...settings };
  for (const [name, row] of Object.entries(WHEN_UNSET)) if ("written" in row && !isSet(written[name])) written[name] = row.written() ?? null;
  return { ...written, dashboard: { ...(WHEN_UNSET.dashboard as { written: () => object }).written(), ...settings.dashboard } };
}

/** The lines of a setting the file does not set. */
function unsetLines(name: SettingName): string[] {
  const row = WHEN_UNSET[name];
  return "notSet" in row ? row.notSet() : notSetLines(null, tomlLines({ [name]: "" })[0]!);
}

/** The lines of one setting or repo policy field with its comment; `pr_tests` has one for each of its keys. */
function keyLines(name: Exclude<SettingName | keyof RepoPolicy, "sync" | "dashboard" | "botob" | "repos">, value: unknown): string[] {
  if (name === "pr_tests") return prTestsLines(value as PrTests);
  return [...(name === "attribution" ? ATTRIBUTION_RISK : []), ...commented(VALUE_COMMENTS[name], tomlLines({ [name]: asToml(value) }))];
}

/** The lines of each setting of `names`, each with its comment, commented out when it is unset; a tabled setting that is set is left to roleModelBlocks. */
function settingBlock(settings: Partial<Settings>, names: readonly SettingName[]): string[] {
  return names.flatMap((name) => {
    if (!isSet(settings[name])) return unsetLines(name);
    if (TABLED.includes(name)) return [];
    return name === "sync" ? syncLines(settings.sync!, true) : keyLines(name as Parameters<typeof keyLines>[0], settings[name]);
  });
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

/** One repo's policy as a table: its fields in a fixed order, each with its comment, `sync` last, as its parts have headings no other key belongs under. */
function repoBlock(name: string, policy: Record<string, unknown>, ignored: readonly string[] = []): string[] {
  const fields = REPO_POLICY_FIELDS.flatMap((field) => (field === "sync" || !isSet(policy[field]) ? [] : keyLines(field, policy[field])));
  return [...tomlTableBlock(["repos", name], {}), ...fields, ...ignored, ...(isSet(policy.sync) ? syncLines(policy.sync as SyncSettings, false) : [])];
}

/** The `[dashboard]` table: each Theme setting, with its values. */
function dashboardBlock(dashboard: NonNullable<Settings["dashboard"]>): string[] {
  return ["[dashboard]", ...THEME_SETTING_NAMES.flatMap((name) => commented(oneOf(THEME_SETTINGS[name].values), tomlLines({ [name]: asToml(dashboard[name]) })))];
}

/**
 * The config file's text for `settings`: the header, then each setting in its group, a group's
 * tables (one `[role_models.<host>]` per host) after its keys, then the `[dashboard]` table, the
 * `[botob]` table, the `[repo_defaults]` table and one `[repos.<name>]` table per repo in name order.
 * An unset setting is shown as WHEN_UNSET says; a repo's table holds only what the repo sets.
 * `ignored` is the old file's ignored keys, each written back in its table.
 */
export function configFileContents(settings: Partial<Settings>, ignored: IgnoredLines = { top: [], defaults: [], repos: {} }): string {
  const shown = withWrittenDefaults(settings);
  const sections: string[][] = [[CONFIG_FILE_HEADER, ...CONFIG_FILE_POINTERS]];
  // Before any table header, so they stay top-level keys.
  if (ignored.top.length > 0) sections.push(ignored.top);
  for (const group of GROUPS) {
    const block = settingBlock(shown, group.names);
    const tables = group.names.includes("role_models") ? roleModelBlocks(shown) : [];
    // An empty role_models has no host table to hold it, so it stays one key before the tables.
    const empty = group.names.includes("role_models") && isSet(shown.role_models) && tables.length === 0 ? commented(VALUE_COMMENTS.role_models, tomlLines({ role_models: {} })) : [];
    sections.push([`# ${group.heading}`, ...block, ...empty, ...tables.flatMap((table) => ["", ...table])]);
  }
  sections.push(["# Dashboard: its Theme settings", ...dashboardBlock(shown.dashboard!)]);
  sections.push(["# BoToB: a local messenger planner sessions may join", ...(isSet(shown.botob) ? ["[botob]", ...botobKeyLines(shown.botob!)] : unsetLines("botob"))]);
  sections.push(["# Repo defaults: what a repo follows when it sets none", `[${REPO_DEFAULTS_KEY}]`, ...settingBlock(shown, REPO_DEFAULT_NAMES), ...ignored.defaults]);
  const repos = (shown.repos ?? {}) as Record<string, Record<string, unknown>>;
  const names = Object.keys(repos).sort();
  const tables = names.flatMap((name, at) => [...(at === 0 ? [] : [""]), ...repoBlock(name, repos[name]!, ignored.repos[name])]);
  sections.push(["# Repos", ...(!isSet(shown.repos) ? unsetLines("repos") : names.length === 0 ? ["[repos]"] : tables)]);
  return `${sections.map((section) => section.join("\n")).join("\n\n")}\n`;
}

/** The commented-out lines of a config file's text, without what stands before the key. */
const notSetIn = (text: string): string[] => tomlComments(text).map((comment) => comment.text.trim()).filter((comment) => /^(?:[a-z_.]+ = |\[repos\.|\[botob\])/.test(comment));

/** Whether `text`, the config file that holds `settings`, lacks a line configFileContents writes for a setting or key left unset. A line that sets a key counts however it is written. */
export function lacksUnsetLines(text: string, settings: Settings): boolean {
  if (!Bun.deepEquals(withWrittenDefaults(settings), settings)) return true;
  const held = new Set(notSetIn(text));
  return notSetIn(configFileContents(settings)).some((line) => !held.has(line));
}

/** Every setting in the order the file writes them; CONFIG.md's key headings follow it. */
export const CONFIG_FILE_SETTING_ORDER: readonly SettingName[] = [...GROUPS.flatMap((group) => group.names), "dashboard", "botob", ...REPO_DEFAULT_NAMES, "repos"];

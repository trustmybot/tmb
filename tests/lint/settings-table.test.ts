// The settings half of trustmybot/tmb#440: CONFIG.md's key headings and repos policy table are
// checked against the code, in both directions, so neither can drift unseen. It checks that each
// name in SETTING_NAMES has exactly one `### `name`` heading, in the order the config file writes the
// keys, the repos policy table's fields against REPO_POLICY_FIELDS, the choices each key's Type
// bullet lists for graph_resolution, pr_merger, host_roles and dashboard against their constants,
// the sync key table's keys, values and defaults, each key's comment in the file against its Type bullet,
// each TOML sample in the docs against the file tmb writes for its values, the retired keys' table
// against RETIRED_KEYS, every name tmb ever wrote in the file against the settings and that list, and the defaults of graph_resolution and pr_merger. It reads only a
// key's own section, so prose elsewhere in the file cannot match. A check, not a generator: the Set by
// and Effect bullets are prose, and only the values named here are compared.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_RESOLUTION_STRATEGY, RESOLUTION_STRATEGIES } from "../../src/engine/graph/index.ts";
import { CONFIG_FILE_SETTING_ORDER, configFileContents, PR_TESTS_COMMENTS, VALUE_COMMENTS } from "../../src/engine/workspace/config-layout.ts";
import { RETIRED_KEYS, type RetiredPlace } from "../../src/engine/workspace/retired-keys.ts";
import { SUBAGENT_ROLES } from "../../src/engine/team/index.ts";
import { DEFAULT_PR_MERGER, HOST_ROLES, PR_MERGERS, REPO_DEFAULT_NAMES, REPO_DEFAULTS_KEY, REPO_POLICY_FIELDS, SETTING_NAMES, type Settings, SYNC_DEFAULTS, SYNC_KINDS, SYNC_OWN_VALUES, SYNC_VALUES } from "../../src/engine/workspace/setting-types.ts";
import { syncPresetOf } from "../../src/engine/workspace/sync-preset.ts";
import { THEME_SETTINGS } from "../../src/theme-settings.ts";
import { backticked, section, tablesIn } from "./schema-doc.ts";

setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const DOC = "docs/architecture/CONFIG.md";
const REPOS_HEADING = "### The `repos` policy";

/** A key's heading: the key in backticks, as a person greps for it. */
const keyHeading = (key: string): string => `### \`${key}\``;

/** A key's section as bullets: each `- **Label:** text` by its label; the key's heading must be there. */
function keyBullets(markdown: string, key: string): Record<string, string> {
  const bullets: Record<string, string> = {};
  for (const line of section(markdown, keyHeading(key), DOC).split("\n")) {
    const match = /^- \*\*([^:*]+):\*\* (.*)$/.exec(line);
    if (match !== null) bullets[match[1]!] = match[2]!;
  }
  return bullets;
}

/** A bullet of a key's section, or an error naming the key and the bullet it lacks. */
function bulletOf(markdown: string, key: string, label: string): string {
  const text = keyBullets(markdown, key)[label];
  if (text === undefined) throw new Error(`${DOC}'s heading ${keyHeading(key)} has no "${label}" bullet`);
  return text;
}

/** The key headings in the file, in order: each line that is a level-3 heading of one backticked word. */
const headingKeys = (markdown: string): string[] => markdown.split("\n").flatMap((line) => /^### `([A-Za-z0-9_]+)`$/.exec(line)?.[1] ?? []);

/** The repos policy table's rows by backticked field, each by its column's header. */
type Rows = Map<string, Record<string, string>>;
function repoRows(markdown: string): Rows {
  const table = tablesIn(section(markdown, REPOS_HEADING, DOC)).find((t) => t.header[0] === "Field");
  if (table === undefined) throw new Error(`${DOC}'s "${REPOS_HEADING}" has no table whose first column is Field`);
  const rows: Rows = new Map();
  for (const row of table.rows) {
    const name = backticked(row[0] ?? "")[0];
    if (name === undefined) throw new Error(`${DOC}'s "${REPOS_HEADING}" has a row with no backticked name: | ${row.join(" | ")} |`);
    rows.set(name, Object.fromEntries(table.header.map((column, i) => [column, row[i] ?? ""])));
  }
  return rows;
}

/** The sync key table's rows as `key: values; default`, each word backticked. */
function syncRows(markdown: string): string[] {
  const table = tablesIn(section(markdown, keyHeading("sync"), DOC)).find((t) => t.header[0] === "Key");
  if (table === undefined) throw new Error(`${DOC}'s ${keyHeading("sync")} has no table whose first column is Key`);
  return table.rows.map((row) => `${backticked(row[0]!)[0]}: ${backticked(row[1]!).join(", ")}; ${backticked(row[2]!)[0]}`);
}

/** The same rows as the code has them. */
const SYNC_ROWS = [`sync.enabled: ${SYNC_OWN_VALUES.enabled.join(", ")}; true`, `sync.preset: ${SYNC_OWN_VALUES.preset.join(", ")}; ${syncPresetOf(null)}`, `sync.mentions_from: ${SYNC_OWN_VALUES.mentions_from.join(", ")}; ${SYNC_DEFAULTS.mentions_from}`, ...SYNC_KINDS.flatMap((kind) => {
  const values: Readonly<Record<string, readonly string[]>> = { enabled: ["true", "false"], ...SYNC_VALUES[kind] };
  const defaults: Readonly<Record<string, unknown>> = SYNC_DEFAULTS[kind];
  return Object.entries(values).map(([key, allowed]) => `sync.${kind}.${key}: ${allowed.join(", ")}; ${key === "direction" || key === "state" ? defaults[key] : JSON.stringify(defaults[key])}`);
})];

/** Each name in only one of the two lists, said as what is missing where; none when they hold the same names. */
function drifts(what: string, inDoc: readonly string[], inCode: readonly string[], codeName: string): string[] {
  const doc = new Set(inDoc);
  const code = new Set(inCode);
  return [
    ...[...code].filter((name) => !doc.has(name)).map((name) => `${what}: \`${name}\` is in ${codeName} but missing in ${DOC}`),
    ...[...doc].filter((name) => !code.has(name)).map((name) => `${what}: \`${name}\` is in ${DOC} but missing in ${codeName}`),
  ];
}

/** The quoted words in a Type cell, such as planner in `{"<host id>": "planner" | "reviewer"}`; a quoted placeholder in angle brackets is no value. */
const quotedValues = (cell: string): string[] =>
  backticked(cell).flatMap((code) => [...code.matchAll(/"([^"]+)"/g)].map((m) => m[1] as string)).filter((value) => !value.startsWith("<"));

/** Every drift between CONFIG.md's key headings and repos policy table and the code, by check; an empty list is in step. */
function settingsDrifts(markdown: string) {
  const repos = repoRows(markdown);
  const reposTable = "repos policy table";
  const type = (key: string): string => bulletOf(markdown, key, "Type");
  const graphDefault = backticked(bulletOf(markdown, "graph_resolution", "Default"))[0];
  const prMergerDefault = /read as `([^`]+)`/.exec(bulletOf(markdown, "pr_merger", "Default"))?.[1];
  const found = headingKeys(markdown);
  const counts = new Map<string, number>();
  for (const key of found) counts.set(key, (counts.get(key) ?? 0) + 1);
  return {
    keys: drifts("key heading", [...counts.keys()], SETTING_NAMES, "SETTING_NAMES"),
    twice: [...counts].filter(([, n]) => n > 1).map(([key, n]) => `key heading: \`${key}\` has ${n} headings in ${DOC}, not one`),
    order: found.join() === CONFIG_FILE_SETTING_ORDER.join() ? [] : [`key heading order: ${DOC} lists ${found.join(", ")}; the config file writes ${CONFIG_FILE_SETTING_ORDER.join(", ")}`],
    repoFields: drifts("repos policy field", [...repos.keys()], REPO_POLICY_FIELDS, "REPO_POLICY_FIELDS"),
    choices: [
      ...drifts("graph_resolution choice", backticked(type("graph_resolution")), RESOLUTION_STRATEGIES, "RESOLUTION_STRATEGIES"),
      ...drifts("sync key, values and default", syncRows(markdown), SYNC_ROWS, "SYNC_VALUES and SYNC_DEFAULTS"),
      ...drifts("pr_merger choice", backticked(type("pr_merger")), PR_MERGERS, "PR_MERGERS"),
      ...drifts("host_roles role", quotedValues(type("host_roles")), HOST_ROLES, "HOST_ROLES"),
      ...drifts("dashboard key or value", quotedValues(type("dashboard")), Object.entries(THEME_SETTINGS).flatMap(([name, { values }]) => [name, ...values]), "THEME_SETTINGS"),
      ...drifts("repos policy graph_resolution choice", backticked(repos.get("graph_resolution")?.Type ?? ""), RESOLUTION_STRATEGIES, "RESOLUTION_STRATEGIES"),
    ],
    defaults: [
      ...(graphDefault === DEFAULT_RESOLUTION_STRATEGY ? [] : [`graph_resolution default: ${DOC} names ${graphDefault === undefined ? "none" : `\`${graphDefault}\``}, DEFAULT_RESOLUTION_STRATEGY is \`${DEFAULT_RESOLUTION_STRATEGY}\``]),
      ...(prMergerDefault === DEFAULT_PR_MERGER ? [] : [`pr_merger default: ${DOC} says it reads as ${prMergerDefault === undefined ? "nothing" : `\`${prMergerDefault}\``}, DEFAULT_PR_MERGER is \`${DEFAULT_PR_MERGER}\``]),
    ],
  };
}

const markdown = readFileSync(path.join(ROOT, DOC), "utf8");

describe(`${DOC}'s key headings and repos policy table match the code`, () => {
  const found = settingsDrifts(markdown);
  test("every name in SETTING_NAMES has a heading, and no heading names another key", () => expect(found.keys).toEqual([]));
  test("every setting name has exactly one heading", () => expect(found.twice).toEqual([]));
  test("the headings come in the order the config file writes the keys", () => expect(found.order).toEqual([]));
  test("the repos policy table lists exactly REPO_POLICY_FIELDS", () => expect(found.repoFields).toEqual([]));
  test("each listed choice set equals its constant", () => expect(found.choices).toEqual([]));
  test("the graph_resolution and pr_merger defaults are the code's", () => expect(found.defaults).toEqual([]));
});

/** Each TOML sample of a page, without the indentation of a list it stands in. */
const tomlSamples = (page: string): string[] =>
  [...page.matchAll(/^( *)```toml\n([\s\S]*?)^ *```$/gm)].map((match) => match[2]!.split("\n").map((line) => line.slice(match[1]!.length)).join("\n"));

/** The file tmb writes for the settings a sample holds. */
function asWritten(sample: string): string {
  const { [REPO_DEFAULTS_KEY]: defaults, ...top } = Bun.TOML.parse(sample) as Record<string, object>;
  return configFileContents({ ...top, ...defaults } as Partial<Settings>);
}

describe("the comments tmb writes in the file match the docs", () => {
  test("the words of each key's comment stand in its Type bullet", () => {
    const comments = [...Object.entries(VALUE_COMMENTS).filter(([name]) => (SETTING_NAMES as readonly string[]).includes(name)), ...Object.values(PR_TESTS_COMMENTS).map((comment) => ["pr_tests", comment] as const)];
    // Null is graph_resolution's while code-graph is not loaded, which this test needs: it would fail here.
    for (const [name, comment] of comments) expect(bulletOf(markdown, name, "Type").replaceAll("`", "")).toContain(comment!);
  });

  test("CONFIG.md's first sample is a whole file as tmb writes it, and every sample in the docs is lines of one", () => {
    expect(asWritten(tomlSamples(markdown)[0]!)).toBe(tomlSamples(markdown)[0]!);
    const pages = [...new Bun.Glob("docs/**/*.md").scanSync(ROOT)];
    const samples = pages.flatMap((page) => tomlSamples(readFileSync(path.join(ROOT, page), "utf8")));
    expect(samples.length).toBeGreaterThanOrEqual(5);
    for (const sample of samples) expect(asWritten(sample).split("\n")).toEqual(expect.arrayContaining(sample.trimEnd().split("\n")));
  });
});

describe("the check names each drift", () => {
  test("a key with no heading is named as missing in the doc", () => {
    const without = markdown.replace(keyHeading("labels"), "### Labels");
    expect(settingsDrifts(without).keys).toEqual([`key heading: \`labels\` is in SETTING_NAMES but missing in ${DOC}`]);
  });

  test("a heading for a key the code lacks is named as missing in the code", () => {
    const extra = markdown.replace(keyHeading("labels"), `${keyHeading("review_mode")}\n\n${keyHeading("labels")}`);
    expect(settingsDrifts(extra).keys).toEqual([`key heading: \`review_mode\` is in ${DOC} but missing in SETTING_NAMES`]);
  });

  test("a key with two headings is named", () => {
    const twice = `${markdown}\n${keyHeading("checks")}\n\n- **Type:** x\n`;
    expect(settingsDrifts(twice).twice).toEqual([`key heading: \`checks\` has 2 headings in ${DOC}, not one`]);
  });

  test("headings out of the file's order are named", () => {
    const swapped = markdown.replace(keyHeading("checks"), "### X").replace(keyHeading("base_branch"), keyHeading("checks")).replace("### X", keyHeading("base_branch"));
    expect(settingsDrifts(swapped).order).toHaveLength(1);
  });

  test("a repos policy field the code lacks, and one the doc lacks, are both named", () => {
    const doc = markdown.replace("| `exempt` | `true` |", "| `exempted` | `true` |");
    expect(settingsDrifts(doc).repoFields).toEqual([
      `repos policy field: \`exempt\` is in REPO_POLICY_FIELDS but missing in ${DOC}`,
      `repos policy field: \`exempted\` is in ${DOC} but missing in REPO_POLICY_FIELDS`,
    ]);
  });

  test("a sync value and default that drift are named", () => {
    const row = "| `sync.issues.state` | `open`, `closed`, `all` | `open` |";
    const doc = markdown.replace(row, "| `sync.issues.state` | `open`, `all` | `all` |");
    expect(settingsDrifts(doc).choices).toEqual([
      `sync key, values and default: \`sync.issues.state: open, closed, all; open\` is in SYNC_VALUES and SYNC_DEFAULTS but missing in ${DOC}`,
      `sync key, values and default: \`sync.issues.state: open, all; all\` is in ${DOC} but missing in SYNC_VALUES and SYNC_DEFAULTS`,
    ]);
  });

  test("a heading outside the key headings does not count", () => {
    expect(settingsDrifts(`${markdown}\n\n### The \`review_mode\` note\n`).keys).toEqual([]);
  });
});

/**
 * Every name tmb ever wrote in config.toml, by where it stood. A new name joins here; one taken out
 * of the code stays here and joins RETIRED_KEYS.
 */
const EVER_WRITTEN: Readonly<Record<RetiredPlace, readonly string[]>> = {
  "top level": [
    "account", "attribution", "base_branch", "botob", "branching_strategy", "checks", "dashboard", "fields", "graph_links", "graph_resolution", "host", "host_billing", "host_roles",
    "issue_remote", "issue_sync", "labels", "pr_merger", "pr_tests", "quota_balancer", "repos", "required", "review_mode", "role_hosts", "role_models", "shared_folders", "sync", "tmb_files", "types", "wake_from", "work_balancer",
  ],
  repo_defaults: ["branching_strategy", "fields", "graph_resolution", "issue_remote", "labels", "pr_tests", "required", "types"],
  repos: [
    "account", "attribution", "base_branch", "branching_strategy", "checks", "exempt", "fields", "git", "graph_links", "graph_resolution", "issue_remote", "labels", "pr_merger", "pr_tests",
    "required", "review_mode", "shared_folders", "sync", "types",
  ],
  role_models: ["curator", "reviewer", "worker"],
  role_hosts: ["curator", "reviewer", "worker"],
};

const IN_USE: Readonly<Record<RetiredPlace, readonly string[]>> = {
  "top level": SETTING_NAMES,
  repo_defaults: REPO_DEFAULT_NAMES,
  repos: REPO_POLICY_FIELDS,
  role_models: SUBAGENT_ROLES.map(({ name }) => name),
  role_hosts: SUBAGENT_ROLES.map(({ name }) => name),
};

/** Each name tmb once wrote that is now neither in use nor retired there, and each in use that is not pinned. */
function unlisted(inUse: typeof IN_USE, retired: readonly Pick<(typeof RETIRED_KEYS)[number], "key" | "places">[]): string[] {
  return (Object.keys(EVER_WRITTEN) as RetiredPlace[]).flatMap((place) => [
    ...EVER_WRITTEN[place].filter((name) => !inUse[place].includes(name) && !retired.some(({ key, places }) => key === name && places.includes(place))).map((name) => `${place}: ${name} left the code; add it to RETIRED_KEYS`),
    ...inUse[place].filter((name) => !EVER_WRITTEN[place].includes(name)).map((name) => `${place}: ${name} is new; add it to EVER_WRITTEN`),
  ]);
}

describe("the retired keys", () => {
  test("every name tmb ever wrote in the file is in use or in RETIRED_KEYS", () => {
    expect(unlisted(IN_USE, RETIRED_KEYS)).toEqual([]);
  });

  test("a name that leaves the code without joining the list is named, and so is a new one that is not pinned", () => {
    expect(unlisted({ ...IN_USE, repos: REPO_POLICY_FIELDS.filter((name) => name !== "checks") }, RETIRED_KEYS)).toEqual(["repos: checks left the code; add it to RETIRED_KEYS"]);
    expect(unlisted(IN_USE, RETIRED_KEYS.filter(({ key }) => key !== "curator"))).toEqual(["role_models: curator left the code; add it to RETIRED_KEYS", "role_hosts: curator left the code; add it to RETIRED_KEYS"]);
    expect(unlisted({ ...IN_USE, "top level": [...SETTING_NAMES, "fresh"] }, RETIRED_KEYS)).toEqual(["top level: fresh is new; add it to EVER_WRITTEN"]);
  });

  test("no retired key is in use where it is retired", () => {
    for (const { key, places } of RETIRED_KEYS) for (const place of places) expect(IN_USE[place]).not.toContain(key);
  });

  test("CONFIG.md's table matches the list, row by row", () => {
    const table = tablesIn(section(readFileSync(path.join(ROOT, DOC), "utf8"), "## Retired keys", DOC)).find(({ header }) => header[0] === "Key")!;
    const plain = (cell: string): string => cell.split("<!--")[0]!.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replaceAll("`", "").trim();
    expect(table.rows.map((row) => row.map(plain))).toEqual(RETIRED_KEYS.map(({ key, places, replacement, why }) => [key, places.join(", "), replacement ?? "nothing", `${why}.`]));
  });
});

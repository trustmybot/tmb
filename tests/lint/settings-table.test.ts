// The settings half of trustmybot/tmb#440: CONFIG.md's key headings and repos policy table are
// checked against the code, in both directions, so neither can drift unseen. It checks that each
// name in SETTING_NAMES has exactly one `### `name`` heading, in the order the config file writes the
// keys, the repos policy table's fields against REPO_POLICY_FIELDS, the choices each key's Type
// bullet lists for branching_strategy, graph_resolution, issue_sync, pr_merger, host_roles and dashboard against
// their constants, and the defaults of graph_resolution, issue_sync and pr_merger. It reads only a
// key's own section, so prose elsewhere in the file cannot match. A check, not a generator: the Set by
// and Effect bullets are prose, and only the values named here are compared.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_RESOLUTION_STRATEGY, RESOLUTION_STRATEGIES } from "../../src/engine/graph/index.ts";
import { CONFIG_FILE_SETTING_ORDER } from "../../src/engine/workspace/config-layout.ts";
import { BRANCHING_STRATEGIES, DEFAULT_ISSUE_SYNC, DEFAULT_PR_MERGER, HOST_ROLES, ISSUE_SYNC_MODES, PR_MERGERS, REPO_POLICY_FIELDS, SETTING_NAMES } from "../../src/engine/workspace/setting-types.ts";
import { THEME_SETTINGS } from "../../src/theme-settings.ts";
import { backticked, section, tablesIn } from "./schema-doc.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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
  const issueSyncDefault = /read as `([^`]+)`/.exec(bulletOf(markdown, "issue_sync", "Default"))?.[1];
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
      ...drifts("branching_strategy choice", backticked(type("branching_strategy")), BRANCHING_STRATEGIES, "BRANCHING_STRATEGIES"),
      ...drifts("graph_resolution choice", backticked(type("graph_resolution")), RESOLUTION_STRATEGIES, "RESOLUTION_STRATEGIES"),
      ...drifts("issue_sync choice", backticked(type("issue_sync")), ISSUE_SYNC_MODES, "ISSUE_SYNC_MODES"),
      ...drifts("pr_merger choice", backticked(type("pr_merger")), PR_MERGERS, "PR_MERGERS"),
      ...drifts("host_roles role", quotedValues(type("host_roles")), HOST_ROLES, "HOST_ROLES"),
      ...drifts("dashboard key or value", quotedValues(type("dashboard")), Object.entries(THEME_SETTINGS).flatMap(([name, { values }]) => [name, ...values]), "THEME_SETTINGS"),
      ...drifts("repos policy graph_resolution choice", backticked(repos.get("graph_resolution")?.Type ?? ""), RESOLUTION_STRATEGIES, "RESOLUTION_STRATEGIES"),
    ],
    defaults: [
      ...(graphDefault === DEFAULT_RESOLUTION_STRATEGY ? [] : [`graph_resolution default: ${DOC} names ${graphDefault === undefined ? "none" : `\`${graphDefault}\``}, DEFAULT_RESOLUTION_STRATEGY is \`${DEFAULT_RESOLUTION_STRATEGY}\``]),
      ...(issueSyncDefault === DEFAULT_ISSUE_SYNC ? [] : [`issue_sync default: ${DOC} says it reads as ${issueSyncDefault === undefined ? "nothing" : `\`${issueSyncDefault}\``}, DEFAULT_ISSUE_SYNC is \`${DEFAULT_ISSUE_SYNC}\``]),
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
  test("the graph_resolution, issue_sync and pr_merger defaults are the code's", () => expect(found.defaults).toEqual([]));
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

  test("a choice and a default that drift are named", () => {
    const issueSync = markdown.split("\n").find((line) => line.startsWith("- **Type:** string: `open` | `all` | `off`")) as string;
    const doc = markdown.replace(issueSync, issueSync.replace(" | `off`", "")).replace("read as `open`. A record", "read as `all`. A record");
    const found = settingsDrifts(doc);
    expect(found.choices).toEqual([`issue_sync choice: \`off\` is in ISSUE_SYNC_MODES but missing in ${DOC}`]);
    expect(found.defaults).toEqual([`issue_sync default: ${DOC} says it reads as \`all\`, DEFAULT_ISSUE_SYNC is \`open\``]);
  });

  test("a heading outside the key headings does not count", () => {
    expect(settingsDrifts(`${markdown}\n\n### The \`review_mode\` note\n`).keys).toEqual([]);
  });
});

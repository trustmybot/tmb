// The settings half of trustmybot/tmb#440: CONFIG.md's settings tables are checked against the
// code, in both directions, so neither can drift unseen. It checks the "Keys" table's keys against
// SETTING_NAMES, the repos policy table's fields against REPO_POLICY_FIELDS, the choices each Type
// cell lists for branching_strategy, graph_resolution, issue_sync, pr_merger and host_roles against their
// constants, and the defaults of graph_resolution, issue_sync and pr_merger. It reads the tables cell by cell,
// so prose elsewhere in the file cannot match. A check, not a generator: the Default, Set by and
// Effect columns are prose, and only the values named here are compared.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_RESOLUTION_STRATEGY, RESOLUTION_STRATEGIES } from "../../src/engine/graph/index.ts";
import { BRANCHING_STRATEGIES, DEFAULT_ISSUE_SYNC, DEFAULT_PR_MERGER, HOST_ROLES, ISSUE_SYNC_MODES, PR_MERGERS, REPO_POLICY_FIELDS, SETTING_NAMES } from "../../src/engine/workspace/setting-types.ts";
import { backticked, section, tablesIn } from "./schema-doc.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const DOC = "docs/architecture/CONFIG.md";
const KEYS_HEADING = "## Keys";
const REPOS_HEADING = "### The `repos` policy";

/** A table's rows by the backticked name in their first cell, each row's cells by its column's header. */
type Rows = Map<string, Record<string, string>>;

/** The table under `heading` whose first column is headed `firstColumn`, its rows keyed by their backticked name. */
function tableRows(markdown: string, heading: string, firstColumn: string): Rows {
  const table = tablesIn(section(markdown, heading, DOC)).find((t) => t.header[0] === firstColumn);
  if (table === undefined) throw new Error(`${DOC}'s "${heading}" has no table whose first column is ${firstColumn}`);
  const rows: Rows = new Map();
  for (const row of table.rows) {
    const name = backticked(row[0] ?? "")[0];
    if (name === undefined) throw new Error(`${DOC}'s "${heading}" has a row with no backticked name: | ${row.join(" | ")} |`);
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

/** A row's cell in `column`, or an error naming the row and the column it lacks. */
function cellOf(rows: Rows, name: string, column: string, table: string): string {
  const row = rows.get(name);
  if (row === undefined) throw new Error(`${DOC}'s ${table} has no \`${name}\` row`);
  const cell = row[column];
  if (cell === undefined) throw new Error(`${DOC}'s ${table} has no ${column} column`);
  return cell;
}

/** The quoted role values in host_roles' Type cell, such as planner in `{"<host id>": "planner" | "reviewer"}`; a quoted placeholder in angle brackets is no value. */
const quotedValues = (cell: string): string[] =>
  backticked(cell).flatMap((code) => [...code.matchAll(/"([^"]+)"/g)].map((m) => m[1] as string)).filter((value) => !value.startsWith("<"));

/** Every drift between CONFIG.md's settings tables and the code, by check; an empty list is in step. */
function settingsDrifts(markdown: string) {
  const keys = tableRows(markdown, KEYS_HEADING, "Key");
  const repos = tableRows(markdown, REPOS_HEADING, "Field");
  const keysTable = "Keys table";
  const reposTable = "repos policy table";
  const graphDefault = backticked(cellOf(keys, "graph_resolution", "Default", keysTable))[0];
  const issueSyncDefault = /read as `([^`]+)`/.exec(cellOf(keys, "issue_sync", "Default", keysTable))?.[1];
  const prMergerDefault = /read as `([^`]+)`/.exec(cellOf(keys, "pr_merger", "Default", keysTable))?.[1];
  return {
    keys: drifts("Keys table key", [...keys.keys()], SETTING_NAMES, "SETTING_NAMES"),
    repoFields: drifts("repos policy field", [...repos.keys()], REPO_POLICY_FIELDS, "REPO_POLICY_FIELDS"),
    choices: [
      ...drifts("branching_strategy choice", backticked(cellOf(keys, "branching_strategy", "Type", keysTable)), BRANCHING_STRATEGIES, "BRANCHING_STRATEGIES"),
      ...drifts("graph_resolution choice", backticked(cellOf(keys, "graph_resolution", "Type", keysTable)), RESOLUTION_STRATEGIES, "RESOLUTION_STRATEGIES"),
      ...drifts("issue_sync choice", backticked(cellOf(keys, "issue_sync", "Type", keysTable)), ISSUE_SYNC_MODES, "ISSUE_SYNC_MODES"),
      ...drifts("pr_merger choice", backticked(cellOf(keys, "pr_merger", "Type", keysTable)), PR_MERGERS, "PR_MERGERS"),
      ...drifts("host_roles role", quotedValues(cellOf(keys, "host_roles", "Type", keysTable)), HOST_ROLES, "HOST_ROLES"),
      ...drifts("repos policy graph_resolution choice", backticked(cellOf(repos, "graph_resolution", "Type", reposTable)), RESOLUTION_STRATEGIES, "RESOLUTION_STRATEGIES"),
    ],
    defaults: [
      ...(graphDefault === DEFAULT_RESOLUTION_STRATEGY ? [] : [`graph_resolution default: ${DOC} names ${graphDefault === undefined ? "none" : `\`${graphDefault}\``}, DEFAULT_RESOLUTION_STRATEGY is \`${DEFAULT_RESOLUTION_STRATEGY}\``]),
      ...(issueSyncDefault === DEFAULT_ISSUE_SYNC ? [] : [`issue_sync default: ${DOC} says it reads as ${issueSyncDefault === undefined ? "nothing" : `\`${issueSyncDefault}\``}, DEFAULT_ISSUE_SYNC is \`${DEFAULT_ISSUE_SYNC}\``]),
      ...(prMergerDefault === DEFAULT_PR_MERGER ? [] : [`pr_merger default: ${DOC} says it reads as ${prMergerDefault === undefined ? "nothing" : `\`${prMergerDefault}\``}, DEFAULT_PR_MERGER is \`${DEFAULT_PR_MERGER}\``]),
    ],
  };
}

const markdown = readFileSync(path.join(ROOT, DOC), "utf8");

describe(`${DOC}'s settings tables match the code`, () => {
  const found = settingsDrifts(markdown);
  test("the Keys table lists exactly SETTING_NAMES", () => expect(found.keys).toEqual([]));
  test("the repos policy table lists exactly REPO_POLICY_FIELDS", () => expect(found.repoFields).toEqual([]));
  test("each listed choice set equals its constant", () => expect(found.choices).toEqual([]));
  test("the graph_resolution, issue_sync and pr_merger defaults are the code's", () => expect(found.defaults).toEqual([]));
});

describe("the check names each drift", () => {
  const keyRow = (key: string) => markdown.split("\n").find((line) => line.startsWith(`| \`${key}\` |`)) as string;

  test("a key in SETTING_NAMES with no row is named as missing in the doc", () => {
    const withoutLabels = markdown.replace(`${keyRow("labels")}\n`, "");
    expect(settingsDrifts(withoutLabels).keys).toEqual([`Keys table key: \`labels\` is in SETTING_NAMES but missing in ${DOC}`]);
  });

  test("a row whose key the code lacks is named as missing in the code", () => {
    const extra = markdown.replace(keyRow("labels"), `${keyRow("labels")}\n| \`review_mode\` | string | unset | the planner | Gone. |`);
    expect(settingsDrifts(extra).keys).toEqual([`Keys table key: \`review_mode\` is in ${DOC} but missing in SETTING_NAMES`]);
  });

  test("a repos policy field the code lacks, and one the doc lacks, are both named", () => {
    const doc = markdown.replace("| `exempt` | `true` |", "| `exempted` | `true` |");
    expect(settingsDrifts(doc).repoFields).toEqual([
      `repos policy field: \`exempt\` is in REPO_POLICY_FIELDS but missing in ${DOC}`,
      `repos policy field: \`exempted\` is in ${DOC} but missing in REPO_POLICY_FIELDS`,
    ]);
  });

  test("a choice and a default that drift are named", () => {
    const doc = markdown.replace(keyRow("issue_sync"), keyRow("issue_sync").replace("`open` \\| `all` \\| `off`", "`open` \\| `all`").replace("read as `open`", "read as `all`"));
    const found = settingsDrifts(doc);
    expect(found.choices).toEqual([`issue_sync choice: \`off\` is in ISSUE_SYNC_MODES but missing in ${DOC}`]);
    expect(found.defaults).toEqual([`issue_sync default: ${DOC} says it reads as \`all\`, DEFAULT_ISSUE_SYNC is \`open\``]);
  });

  test("prose outside the tables does not count as a row", () => {
    expect(settingsDrifts(`${markdown}\n\n| \`review_mode\` | not in a settings table |\n`).keys).toEqual([]);
  });
});

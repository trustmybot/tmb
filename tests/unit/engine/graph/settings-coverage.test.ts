// The coverage test of each settings format (trustmybot/tmb#155): the keys the graph finds in a
// fixture with the awkward cases, one to one by name, against a second parser written apart from
// tmb's: Bun's own `.env` loader, run in a child process in an empty environment, and Python's
// configparser. Where the second parser and the graph's rule part, the cases are left out of the
// fixtures and pinned in settings-keys.test.ts: for `.env`, the bash grammar decides what a key is.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractFile } from "../../../../src/engine/graph/extract.ts";
import { NODE_LABELS } from "../../../../src/engine/graph/languages/contract.ts";
import { settingName } from "../../../../src/engine/graph/languages/settings/keys.ts";
import { loadParsers, type Parsers } from "../../../../src/engine/graph/loader.ts";

setDefaultTimeout(30_000);

let parsers: Parsers;
let dir: string;
beforeAll(async () => {
  parsers = await loadParsers(["dotenv"]);
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-settings-coverage-")));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const lines = (...l: string[]): string => `${l.join("\n")}\n`;

/** The names and lines of a file's setting nodes, by the graph. */
function graphKeys(file: string, lang: string, text: string): { names: string[]; lines: Map<string, number> } {
  const keys = extractFile(parsers, file, lang, text).symbols.filter((s) => s.kind === NODE_LABELS.setting);
  return { names: keys.map((s) => s.qualified_name).sort(), lines: new Map(keys.map((s) => [s.qualified_name, s.start_line])) };
}

function written(name: string, text: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, text);
  return file;
}

describe(".env against Bun's own loader", () => {
  const ENV = lines(
    "# Ferry settings, with a key commented out: OLD_HARBOUR=retired",
    "HARBOUR=north",
    "export FERRY_LINE=blue",
    "EMPTY_SLOT=",
    'EMPTY_QUOTED=""',
    'QUOTED="two words # not a comment"',
    "SINGLE='single quoted'",
    'MULTI="first line',
    'second line"',
    "EXPANDED=${HARBOUR}/tail",
    "INLINE=kept # a trailing note",
    "  INDENTED=yes",
    "lower_case=small",
    "1LEADING_DIGIT=digit",
    "EQUALS_IN=left=right",
    "BACKTICK=`not run`",
    "# COMMENTED_OUT=gone",
    "HARBOUR=second write",
    "WINDOWS=crlf\r",
    "UNICODE=été",
  );

  /** The names Bun's loader sets from the file, in an environment holding nothing else. */
  function bunKeys(file: string): string[] {
    const run = spawnSync(process.execPath, ["--no-env-file", `--env-file=${file}`, "-e", "console.log(JSON.stringify(Object.keys(process.env)))"], {
      env: {},
      encoding: "utf8",
    });
    if (run.status !== 0) throw new Error(`bun's loader failed: ${run.stderr}`);
    return (JSON.parse(run.stdout) as string[]).map((key) => settingName([key])).sort();
  }

  test("every key Bun's loader sets is one node, one to one by name", () => {
    const file = written(".env", ENV);
    const graph = graphKeys(".env", "dotenv", ENV);
    const reference = bunKeys(file);
    expect(reference.length).toBe(16);
    expect(graph.names).toEqual(reference);
  });

  test("each key is at the line it is first written on", () => {
    const { lines: at } = graphKeys(".env", "dotenv", ENV);
    expect(Object.fromEntries(["HARBOUR", "FERRY_LINE", "MULTI", "EXPANDED", "INDENTED", "BACKTICK", "UNICODE"].map((k) => [k, at.get(k)]))).toEqual({
      HARBOUR: 2,
      FERRY_LINE: 3,
      MULTI: 8,
      EXPANDED: 10,
      INDENTED: 12,
      BACKTICK: 16,
      UNICODE: 20,
    });
  });
});

const hasPython = spawnSync("python3", ["-I", "-c", "pass"]).status === 0;

describe("INI against Python's configparser", () => {
  if (!hasPython) {
    console.warn("skipped: INI coverage against configparser: no python3 on PATH");
    test.skip("INI coverage against configparser (skipped: no python3 on PATH)", () => {});
    return;
  }

  const INI = lines(
    "; Dock settings, with a key commented out: old_berth = retired",
    "top_level = at the top",
    "[harbour]",
    "berth = east",
    "crane: tall",
    "gate = a:b",
    "lock: a=b",
    "note = first",
    "  continued = not a key",
    "",
    "  after_blank = not a key either",
    "# a comment",
    "  ; an indented comment",
    "my key = spaced",
    "empty =",
    "unicode_é = yes",
    "log.level = dotted",
    "Mixed_Case = kept",
    "[server.http] ; a trailing comment",
    "port = 8080",
    "[harbour]",
    "berth = west",
    "tide = high",
  );

  // configparser keeps a key's case when told to, merges a section written twice when not strict, and
  // reads a key before any section under a head the script adds, whose own name it leaves out.
  const SCRIPT = [
    "import configparser, json, sys",
    "TOP = 'tmb: keys before any section'",
    "parser = configparser.RawConfigParser(strict=False)",
    "parser.optionxform = str",
    "with open(sys.argv[1], encoding='utf-8') as f:",
    "    parser.read_string('[' + TOP + ']\\n' + f.read())",
    "paths = []",
    "for section in parser.sections():",
    "    if section != TOP:",
    "        paths.append([section])",
    "    for key in parser.options(section):",
    "        paths.append([key] if section == TOP else [section, key])",
    "print(json.dumps(paths))",
  ].join("\n");

  function configparserKeys(file: string): string[] {
    const run = spawnSync("python3", ["-I", "-c", SCRIPT, file], { encoding: "utf8" });
    if (run.status !== 0) throw new Error(`configparser failed: ${run.stderr}`);
    return (JSON.parse(run.stdout) as string[][]).map(settingName).sort();
  }

  test("every section and key configparser reads is one node, one to one by name", () => {
    const file = written("dock.ini", INI);
    const graph = graphKeys("dock.ini", "ini", INI);
    const reference = configparserKeys(file);
    expect(reference.length).toBe(15);
    expect(graph.names).toEqual(reference);
  });

  test("each key is at the line it is first written on", () => {
    const { lines: at } = graphKeys("dock.ini", "ini", INI);
    expect(Object.fromEntries(["top_level", "harbour", "harbour.berth", "harbour.tide", '"server.http"', '"server.http".port', 'harbour."log.level"'].map((k) => [k, at.get(k)]))).toEqual({
      top_level: 2,
      harbour: 3,
      "harbour.berth": 4,
      "harbour.tide": 23,
      '"server.http"': 19,
      '"server.http".port': 20,
      'harbour."log.level"': 17,
    });
  });
});

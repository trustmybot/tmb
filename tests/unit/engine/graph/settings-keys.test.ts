// Settings keys as nodes of the code graph (trustmybot/tmb#155; CODE_GRAPH.md, "Settings keys"): each
// key of a `.env` or INI file is one `setting` node, named by its path in the file, with its line and
// the key above it as its parent. No value is ever stored: not in a node, not in the file's summary,
// nowhere in the graph's database file.
import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildLayer } from "../../../../src/engine/graph/build.ts";
import { graphDbPath, openGraphDb } from "../../../../src/engine/graph/database/db.ts";
import { extractFile } from "../../../../src/engine/graph/extract.ts";
import { NODE_LABELS } from "../../../../src/engine/graph/languages/contract.ts";
import { readIni } from "../../../../src/engine/graph/languages/settings/ini-reader.ts";
import { settingName } from "../../../../src/engine/graph/languages/settings/keys.ts";
import { loadParsers, type Parsers } from "../../../../src/engine/graph/loader.ts";
import { git } from "../../../lib/git.ts";
import { commitFiles, RECORD_IGNORE } from "../../../lib/project.ts";

setDefaultTimeout(30_000);

const LAYER = "base";
const lines = (...l: string[]): string => `${l.join("\n")}\n`;

let parsers: Parsers;
beforeAll(async () => {
  parsers = await loadParsers(["dotenv"]);
});

/** The setting nodes of one file: each one's name, line and the name of its parent ('' for the file). */
function settings(file: string, lang: string, text: string): { name: string; line: number; parent: string }[] {
  const { symbols } = extractFile(parsers, file, lang, text);
  return symbols
    .filter((s) => s.kind === NODE_LABELS.setting)
    .map((s) => ({ name: s.qualified_name, line: s.start_line, parent: s.parent === 0 ? "" : symbols[s.parent!]!.qualified_name }));
}

describe("a key's name", () => {
  test("is its path, parts joined by a dot", () => {
    expect(settingName(["server", "port"])).toBe("server.port");
    expect(settingName(["PORT"])).toBe("PORT");
  });

  test("quotes a part that holds a dot or a quote, so two paths never share a name", () => {
    expect(settingName(["a.b", "c"])).toBe('"a.b".c');
    expect(settingName(["a", "b.c"])).toBe('a."b.c"');
    expect(settingName(["a", "b", "c"])).toBe("a.b.c");
    expect(settingName(['say "hi"'])).toBe('"say \\"hi\\""');
    expect(settingName([""])).toBe('""');
    const paths = [["a.b", "c"], ["a", "b.c"], ["a", "b", "c"], ['"a', "b"], ['"a.b"'], ["a.b.c"]];
    expect(new Set(paths.map(settingName)).size).toBe(paths.length);
  });
});

describe("the INI reader", () => {
  test("gives sections, keys and lines as pytest's iniconfig reads them", () => {
    const ini = readIni(lines("top = 1", "[pytest]", "addopts = -q", "  -x", "; note", "python_files: check_*.py", "[broken", "k = v", "[tool:pytest] # c", "a = b"));
    expect(ini.sections).toEqual([
      { name: "pytest", line: 2 },
      { name: null, line: 7 },
      { name: "tool:pytest", line: 9 },
    ]);
    expect(ini.keys.map((k) => [k.section?.name, k.key, k.value, k.line])).toEqual([
      [undefined, "top", "1", 1],
      ["pytest", "addopts", "-q\n-x", 3],
      ["pytest", "python_files", "check_*.py", 6],
      [null, "k", "v", 8],
      ["tool:pytest", "a", "b", 10],
    ]);
  });
});

describe(".env keys", () => {
  test("each name the file assigns at its top is a key at its line, its parent the file", () => {
    const text = lines("# Ferry settings", "HARBOUR=north", "export FERRY_LINE=blue", "EMPTY_SLOT=", 'QUOTED="two words"', "  INDENTED=yes", "HARBOUR=again");
    expect(settings("deploy/.env", "dotenv", text)).toEqual([
      { name: "HARBOUR", line: 2, parent: "" },
      { name: "FERRY_LINE", line: 3, parent: "" },
      { name: "EMPTY_SLOT", line: 4, parent: "" },
      { name: "QUOTED", line: 5, parent: "" },
      { name: "INDENTED", line: 6, parent: "" },
    ]);
  });

  test("a line bash does not read as an assignment at the file's top is no key", () => {
    const text = lines("SPACED = no", "DOTTED.KEY=no", "COLON: no", "PREFIX=no command", "if true; then INSIDE=no; fi", "export ONLY_NAME", "# OLD=no", "KEPT=yes");
    expect(settings(".env", "dotenv", text).map((s) => s.name)).toEqual(["KEPT"]);
  });

  // Bun's loader reads `PAIR_A` alone, its value "1 PAIR_B=2": the bash grammar decides.
  test("each assignment of a line of several is a key, as bash reads it", () => {
    expect(settings(".env", "dotenv", lines("export PAIR_C=3 PAIR_D=4", "PAIR_A=1 PAIR_B=2", "NEXT=5")).map((s) => s.name)).toEqual(["PAIR_C", "PAIR_D", "PAIR_A", "PAIR_B", "NEXT"]);
  });
});

describe("INI keys", () => {
  test("each section is a key, each key in it `section.key`, a key before any section a key at the top", () => {
    const text = lines("top = 1", "[harbour]", "berth = east", "crane: tall", "[server.http]", "port = 80", "log.level = info", "[harbour]", "berth = west", "tide = high");
    expect(settings("dock.ini", "ini", text)).toEqual([
      { name: "top", line: 1, parent: "" },
      { name: "harbour", line: 2, parent: "" },
      { name: '"server.http"', line: 5, parent: "" },
      { name: "harbour.berth", line: 3, parent: "harbour" },
      { name: "harbour.crane", line: 4, parent: "harbour" },
      { name: '"server.http".port', line: 6, parent: '"server.http"' },
      { name: '"server.http"."log.level"', line: 7, parent: '"server.http"' },
      { name: "harbour.tide", line: 10, parent: "harbour" },
    ]);
  });

  test("a head that does not close, or names nothing, is no section, and the keys under it are none", () => {
    const text = lines("[open", "lost = 1", "[]", "gone = 2", "[kept]", "found = 3", "= nameless");
    expect(settings("x.cfg", "ini", text).map((s) => s.name)).toEqual(["kept", "kept.found"]);
  });

  test("an indented line continues the key above, and is no key of its own", () => {
    const text = lines("[s]", "  first = 1", "a = 1", "  b = 2");
    expect(settings("x.ini", "ini", text).map((s) => s.name)).toEqual(["s", "s.a"]);
  });
});

describe("settings in the graph", () => {
  let project: string;
  beforeEach(() => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-settings-")));
    git(project, "init", "-q", "-b", "main");
  });
  afterEach(() => {
    rmSync(project, { recursive: true, force: true });
  });

  // Every value is a word found nowhere else, so finding it in the database file means it was stored.
  const VALUES = ["quokka-north", "quokka-blue", "quokka-two words", "quokka-commented", "quokka-header", "quokka-berth", "quokka-crane", "quokka-port", "quokka-generated"];
  const FILES: Record<string, string> = {
    ".gitignore": RECORD_IGNORE,
    ".gitattributes": "config/made.env linguist-generated\n",
    "config/.env": lines("# OLD_HARBOUR=quokka-header", "HARBOUR=quokka-north", "export FERRY_LINE=quokka-blue", 'QUOTED="quokka-two words"', "# RETIRED=quokka-commented"),
    "config/dock.ini": lines("; berth = quokka-header", "type = quokka-crane", "[harbour]", "berth = quokka-berth", "[server.http]", "port = quokka-port"),
    "config/made.env": lines("MADE=quokka-generated"),
    "src/use.py": lines("def kind_of(x):", "    return type(x)"),
  };

  async function built(): Promise<Database> {
    const sha = commitFiles(project, FILES);
    const db = openGraphDb(project, null);
    await buildLayer(db, project, sha, LAYER, { force: true });
    return db;
  }

  // A file `.gitattributes` marks generated stays out of the graph, as any file the graph leaves out.
  test("each key is a setting node with an empty signature and doc, and its file's summary is empty", async () => {
    const db = await built();
    const rows = db
      .query("SELECT path, qualified_name, signature, doc, start_line, exported FROM symbols WHERE layer = ? AND kind = 'setting' ORDER BY path, start_line")
      .all(LAYER) as { path: string; qualified_name: string; signature: string; doc: string; start_line: number; exported: number }[];
    expect(rows.map((r) => [r.path, r.qualified_name, r.start_line])).toEqual([
      ["config/.env", "HARBOUR", 2],
      ["config/.env", "FERRY_LINE", 3],
      ["config/.env", "QUOTED", 4],
      ["config/dock.ini", "type", 2],
      ["config/dock.ini", "harbour", 3],
      ["config/dock.ini", "harbour.berth", 4],
      ["config/dock.ini", '"server.http"', 5],
      ["config/dock.ini", '"server.http".port', 6],
    ]);
    expect(rows.every((r) => r.signature === "" && r.doc === "" && r.exported === 0)).toBe(true);
    const files = db.query("SELECT path, lang, summary FROM files WHERE layer = ? AND path LIKE 'config/%' ORDER BY path").all(LAYER) as { path: string; lang: string | null; summary: string }[];
    expect(files).toEqual([
      { path: "config/.env", lang: "dotenv", summary: "" },
      { path: "config/dock.ini", lang: "ini", summary: "" },
    ]);
    db.close();
  });

  test("no value of a settings file appears anywhere in the graph's database file", async () => {
    (await built()).close();
    const file = graphDbPath(project, null);
    const stored = [file, `${file}-wal`].filter(existsSync).map((f) => readFileSync(f).toString("latin1")).join("");
    expect(stored).toContain("FERRY_LINE");
    expect(VALUES.filter((value) => stored.includes(value))).toEqual([]);
  });

  test("a key never hides a builtin of the same name: a call of `type` stays external", async () => {
    const db = await built();
    const states = db.query("SELECT call_state FROM edges WHERE layer = ? AND dst_name = 'type'").all(LAYER) as { call_state: string }[];
    expect(states).toEqual([{ call_state: "external" }]);
    db.close();
  });
});

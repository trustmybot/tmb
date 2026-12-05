// SQL in a TypeScript or JavaScript string reads a same-file constant's value (trustmybot/tmb#309): an
// interpolation `${name}`, or an operand of a `+` join, whose name a `const` of the file binds once to
// a string, a template string or a `+` join of those is replaced by that value, read by the same rule,
// so a constant inside a constant resolves too. Every other interpolation stays a hole, as before:
// a `let`, a parameter, a call, an imported name, a name a nearer scope binds again, a const bound to
// no string, a name bound twice. The edges are read from the stored graph, and on tmb's own repo a
// scope anchored on code that reads a table lists the file whose schema constant creates it.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildLayer } from "../../../../../src/engine/graph/build.ts";
import { BASE_LAYER, openGraphDb } from "../../../../../src/engine/graph/database/db.ts";
import { resolveCommit } from "../../../../../src/engine/graph/git-source.ts";
import { CREATING_WRITE } from "../../../../../src/engine/graph/languages/contract.ts";
import { scope } from "../../../../../src/engine/graph/lookups.ts";
import { REPO_ROOT } from "../../../../lib/paths.ts";
import { gitRepo } from "../../../../lib/project.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// A whole repo's graph: a few seconds for tmb.
const REPO_TIMEOUT = 180_000;

const C = CREATING_WRITE;

const FILES: Record<string, string> = {
  // A schema built from a constant of whole statements, then its own statements after it.
  "src/store.ts": [
    "declare const db: { exec(s: string): unknown };",
    "const LEDGER_TABLE = `",
    "CREATE TABLE IF NOT EXISTS ledgers (id INTEGER PRIMARY KEY);",
    "`;",
    "const STATEMENTS = `",
    "${LEDGER_TABLE}",
    "CREATE TABLE IF NOT EXISTS shelves (id INTEGER);",
    "CREATE TABLE IF NOT EXISTS bins (id INTEGER);",
    "`;",
    "export function migrate() {",
    "  db.exec(STATEMENTS);",
    "}",
    "",
  ].join("\n"),
  // A constant inside a constant inside a constant, an exported one among them.
  "src/nested.ts": [
    'export const CORE = "CREATE TABLE IF NOT EXISTS cogs (id INTEGER);";',
    "const MIDDLE = `${CORE}\nCREATE TABLE IF NOT EXISTS gears (id INTEGER);`;",
    "const OUTER = `${MIDDLE}\nCREATE TABLE IF NOT EXISTS wheels (id INTEGER);`;",
    "",
  ].join("\n"),
  // A `+` join with a constant operand, and a constant that is a join itself.
  "src/joined.ts": [
    "declare const db: { query(s: string): unknown };",
    'const PICK = "SELECT id " + "FROM ";',
    "export function pickCrates() {",
    '  return db.query(PICK + "crates WHERE id = 1");',
    "}",
    "",
  ].join("\n"),
  // A constant whose value leaves the statement unreadable beside a hole: the string's edges as before.
  "src/listed.ts": [
    "declare const db: { query(s: string): unknown };",
    'const CRATES_FROM = "crates LEFT JOIN pallets ON pallets.id = crates.pallet_id";',
    "export function listCrates(where: string) {",
    "  return db.query(`SELECT crates.id FROM ${CRATES_FROM} ${where} ORDER BY crates.id`);",
    "}",
    "",
  ].join("\n"),
  // Two constants that name each other: the cycle stops, and each stays what it reads alone.
  "src/cycle.ts": ["const LOOP_A = `${LOOP_B}\nCREATE TABLE IF NOT EXISTS loop_a (id INTEGER);`;", "const LOOP_B = `${LOOP_A}`;", ""].join("\n"),
  "src/shared.ts": 'export const SHARED = "CREATE TABLE IF NOT EXISTS shared_t (id INTEGER);";\n',
  // Each interpolation here stays a hole, so a string that starts with it gives nothing, as before.
  "src/holes.ts": [
    'import { SHARED } from "./shared";',
    "declare const db: { exec(s: string): unknown };",
    "declare function make(): string;",
    'let LOOSE = "CREATE TABLE IF NOT EXISTS loose_t (id INTEGER);";',
    "const COUNT = 3;",
    'const SHADOWED = "CREATE TABLE IF NOT EXISTS outer_t (id INTEGER);";',
    "export const FROM_LET = `${LOOSE}\nCREATE TABLE IF NOT EXISTS after_let (id INTEGER);`;",
    "export const FROM_IMPORT = `${SHARED}\nCREATE TABLE IF NOT EXISTS after_import (id INTEGER);`;",
    "export const FROM_CALL = `${make()}\nCREATE TABLE IF NOT EXISTS after_call (id INTEGER);`;",
    "export const FROM_NUMBER = `${COUNT}\nCREATE TABLE IF NOT EXISTS after_number (id INTEGER);`;",
    "export function fromParameter(ddl: string) {",
    "  return db.exec(`${ddl}\nCREATE TABLE IF NOT EXISTS after_parameter (id INTEGER);`);",
    "}",
    "export function fromShadow() {",
    "  const SHADOWED = make();",
    "  return db.exec(`${SHADOWED}\nCREATE TABLE IF NOT EXISTS after_shadow (id INTEGER);`);",
    "}",
    "export function fromShadowParameter(SHADOWED: string) {",
    "  return db.exec(SHADOWED + `\nCREATE TABLE IF NOT EXISTS after_shadow_parameter (id INTEGER);`);",
    "}",
    "export function purge(table: string) {",
    "  return db.exec(`DELETE FROM ${table} WHERE stale = 1`);",
    "}",
    "",
  ].join("\n"),
  // A name the file binds twice is no constant's value.
  "src/twice.js": [
    'const TWICE = "CREATE TABLE IF NOT EXISTS twice_t (id INTEGER);";',
    "function TWICE() {}",
    "export const FROM_TWICE = `${TWICE}\nCREATE TABLE IF NOT EXISTS after_twice (id INTEGER);`;",
    "",
  ].join("\n"),
};

let fixture: string;
/** Every edge to a data source, as `src kind name hint`. */
let dataEdges: string[];
/** Every edge to a data source, as `src kind name line`. */
let dataLines: string[];

beforeAll(async () => {
  fixture = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-graph-sql-constants-")));
  gitRepo(fixture, FILES);
  const db = openGraphDb(path.join(fixture, "scratch"));
  try {
    await buildLayer(db, fixture, resolveCommit(fixture, "HEAD")!, BASE_LAYER, { force: true });
    const rows = db
      .query(
        `SELECT s.qualified_name AS src, e.kind AS kind, d.qualified_name AS name, e.hint AS hint, e.line AS line
           FROM edges e JOIN symbols s ON s.id = e.src_id JOIN symbols d ON d.id = e.dst_id
          WHERE e.layer = ? AND d.kind = 'data_source'`,
      )
      .all(BASE_LAYER) as { src: string; kind: string; name: string; hint: string | null; line: number }[];
    dataEdges = rows.map((r) => `${r.src} ${r.kind} ${r.name} ${r.hint ?? "-"}`).sort();
    dataLines = rows.map((r) => `${r.src} ${r.kind} ${r.name} ${r.line}`).sort();
  } finally {
    db.close();
  }
});

afterAll(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true });
});

const edgesFrom = (src: string) => dataEdges.filter((e) => e.startsWith(`${src} `));

describe("an interpolated same-file constant of a string is read as its value", () => {
  test("a template string that starts with a constant of whole statements gives the creating writes of the constant and of its own statements", () => {
    expect(edgesFrom("STATEMENTS")).toEqual([`STATEMENTS writes_data bins ${C}`, `STATEMENTS writes_data ledgers ${C}`, `STATEMENTS writes_data shelves ${C}`]);
    expect(edgesFrom("LEDGER_TABLE")).toEqual([`LEDGER_TABLE writes_data ledgers ${C}`]);
  });

  test("the edges keep the lines of the string handed over", () => {
    for (const line of dataLines.filter((e) => e.startsWith("STATEMENTS "))) {
      const at = Number(line.split(" ")[3]);
      expect(at).toBeGreaterThanOrEqual(5);
      expect(at).toBeLessThanOrEqual(9);
    }
  });

  test("a constant inside a constant resolves too", () => {
    expect(edgesFrom("OUTER")).toEqual([`OUTER writes_data cogs ${C}`, `OUTER writes_data gears ${C}`, `OUTER writes_data wheels ${C}`]);
    expect(edgesFrom("MIDDLE")).toEqual([`MIDDLE writes_data cogs ${C}`, `MIDDLE writes_data gears ${C}`]);
  });

  test("an operand of a `+` join that is a constant, itself a join, is its value", () => {
    expect(edgesFrom("pickCrates")).toEqual(["pickCrates reads_data crates -"]);
  });

  test("a value that leaves the statement unreadable keeps the edges the string gave with the hole", () => {
    expect(edgesFrom("listCrates")).toEqual(["listCrates reads_data  -"]);
  });

  test("two constants that name each other stop at the cycle and give no table", () => {
    expect(edgesFrom("LOOP_A")).toEqual([]);
    expect(edgesFrom("LOOP_B")).toEqual([]);
  });
});

describe("every other interpolation stays a hole, as before", () => {
  test.each([
    ["a `let`", "FROM_LET"],
    ["an imported name", "FROM_IMPORT"],
    ["a call", "FROM_CALL"],
    ["a const bound to no string", "FROM_NUMBER"],
    ["a parameter", "fromParameter"],
    ["a name a nearer `const` binds again", "fromShadow"],
    ["a `+` operand a parameter of the same name shadows", "fromShadowParameter"],
    ["a name the file binds twice", "FROM_TWICE"],
  ])("%s: the string gives no edge", (_, src) => {
    expect(edgesFrom(src)).toEqual([]);
  });

  test("a hole where a table's name would be is the store alone, as before", () => {
    expect(edgesFrom("purge")).toEqual(["purge writes_data  -"]);
  });

  test("the constants the holes name give their own edges only", () => {
    expect(edgesFrom("SHARED")).toEqual([`SHARED writes_data shared_t ${C}`]);
    expect(edgesFrom("SHADOWED")).toEqual([`SHADOWED writes_data outer_t ${C}`]);
    expect(edgesFrom("TWICE")).toEqual([`TWICE writes_data twice_t ${C}`]);
    expect(dataEdges.filter((e) => /after_/.test(e))).toEqual([]);
  });
});

describe("tmb's own repo", () => {
  test(
    "a scope anchored on the areas code lists the file whose schema constant creates the areas table",
    async () => {
      const scratch = mkdtempSync(path.join(tmpdir(), "tmb-graph-sql-constants-own-"));
      try {
        const db = openGraphDb(scratch);
        try {
          await buildLayer(db, REPO_ROOT, resolveCommit(REPO_ROOT, "HEAD")!, BASE_LAYER, { force: true });
          const result = scope(db, BASE_LAYER, { objective: "", anchors: ["src/engine/graph/knowledge/areas.ts"] });
          const definer = [...result.files, ...result.tests].find((f) => f.path === "src/engine/graph/database/db.ts");
          expect(definer?.via).toContain("defines:areas");
        } finally {
          db.close();
        }
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    REPO_TIMEOUT,
  );
});

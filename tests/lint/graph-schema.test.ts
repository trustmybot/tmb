// CODE_GRAPH.md's "Schema" is the one schema the code graph's file is built to (trustmybot/tmb#440).
// This test reads its tables, columns, search indexes and indexes and compares them, in both
// directions, with a fresh graph file opened through the graph's own entry point, so the doc and the code
// cannot drift apart unseen. Each drift is named: the table, the column, what the doc says and what
// the code has. The Diagram and Foreign keys sections are not compared.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { graphDbPath, openGraphDb } from "../../src/engine/graph/database/index.ts";
import { GRAPH_SCHEMA_VERSION } from "../../src/engine/graph/database/db.ts";
import { backticked, cells, type PragmaColumn, type PragmaIndex, type PragmaSchema, readSchema, section, tablesIn } from "./schema-doc.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const DOC = "docs/architecture/CODE_GRAPH.md";

/** Tables the code makes that "#### Tables" does not document, each with why. */
const INTERNAL_TABLES: ReadonlyArray<{ match: (name: string) => boolean; why: string }> = [
  { match: (name) => name.startsWith("sqlite_"), why: "SQLite's own tables" },
  { match: (name) => /_fts_(config|content|data|docsize|idx)$/.test(name), why: "the shadow tables FTS5 makes for each search index" },
  { match: (name) => name.endsWith("_fts"), why: "the FTS5 tables, documented in Search indexes and checked by their own test below" },
];

/** Indexes the code holds that "#### Indexes" does not list, each with why. */
const INTERNAL_INDEXES: ReadonlyArray<{ match: (name: string) => boolean; why: string }> = [
  { match: (name) => name.startsWith("sqlite_autoindex_"), why: "made by SQLite for a PRIMARY KEY or UNIQUE, which the column tables document" },
];

type NullDoc = "NOT NULL" | "nullable";
type DocColumn = { name: string; type: string; nullness: NullDoc; default: string | null; pk: boolean };
type DocTable = { name: string; columns: DocColumn[]; primaryKey: string[] | null };
type DocIndex = { name: string; table: string; columns: string; unique: boolean };
type DocSearch = { name: string; indexed: string[]; unindexed: string[] };

/** A Null cell; a column of a one-column primary key reads nullable, as SQLite keeps it, its PK in Constraints. */
function nullOf(cell: string, where: string): NullDoc {
  if (cell === "NOT NULL" || cell === "nullable") return cell;
  throw new Error(`${where}: the Null cell must be NOT NULL or nullable, got "${cell}"`);
}

/** The tables of "#### Tables": one per `##### \`name\`` heading, its columns, and the PRIMARY KEY its Table constraints name. */
function parseTables(markdown: string): DocTable[] {
  const body = section(markdown, "#### Tables", DOC);
  const tables: DocTable[] = [];
  for (const part of body.split(/^##### /m).slice(1)) {
    const [heading = "", ...rest] = part.split("\n");
    const own = /^`([a-z_]+)`$/.exec(heading.trim());
    if (own === null) throw new Error(`${DOC} heading "##### ${heading}" names no table in backticks`);
    const text = rest.join("\n");
    const table: DocTable = { name: own[1] as string, columns: [], primaryKey: null };
    const block = tablesIn(text).find((t) => t.header[0] === "Column");
    if (block === undefined) throw new Error(`${DOC} ##### \`${table.name}\` has no table whose first column is Column`);
    for (const row of block.rows) {
      const where = `${DOC} \`${table.name}\` row "${row[0]}"`;
      const defaultCell = row[3] ?? "";
      const value = defaultCell === "" ? null : (backticked(defaultCell)[0] ?? defaultCell);
      for (const name of backticked(row[0] as string)) {
        table.columns.push({ name, type: row[1] as string, nullness: nullOf(row[2] as string, where), default: value, pk: /\bPK\b/.test(row[4] ?? "") });
      }
    }
    const key = /^- PRIMARY KEY `\(([^)]+)\)`/m.exec(text);
    if (key !== null) table.primaryKey = (key[1] as string).split(",").map((c) => c.trim());
    tables.push(table);
  }
  return tables;
}

/** The rows of "#### Indexes": the index, its table, its columns as written (a collation included) and whether it is unique. */
function parseIndexes(markdown: string): DocIndex[] {
  const rows = section(markdown, "#### Indexes", DOC).split("\n").map(cells).filter((row): row is string[] => row !== null);
  rows.shift();
  return rows.map((row) => ({
    name: backticked(row[0] as string)[0] ?? (row[0] as string),
    table: backticked(row[1] as string)[0] ?? (row[1] as string),
    columns: normalColumns(backticked(row[2] as string)[0] ?? (row[2] as string)),
    unique: row[3] === "yes",
  }));
}

/** "a,b  COLLATE NOCASE" as "a, b COLLATE NOCASE", so spacing is no drift. */
const normalColumns = (text: string): string => text.split(",").map((c) => c.trim().replace(/\s+/g, " ")).join(", ");

/** The rows of "#### Search indexes": each FTS5 table and the columns it indexes and does not. */
function parseSearch(markdown: string): DocSearch[] {
  const block = tablesIn(section(markdown, "#### Search indexes", DOC)).find((t) => t.header[0] === "Index");
  if (block === undefined) throw new Error(`${DOC} #### Search indexes has no table whose first column is Index`);
  const indexed = block.header.indexOf("Indexed columns");
  const unindexed = block.header.indexOf("Unindexed columns");
  if (indexed < 0 || unindexed < 0) throw new Error(`${DOC} #### Search indexes needs the columns "Indexed columns" and "Unindexed columns"`);
  return block.rows.map((row) => ({ name: backticked(row[0] as string)[0] ?? (row[0] as string), indexed: backticked(row[indexed] ?? ""), unindexed: backticked(row[unindexed] ?? "") }));
}

/** The graph's schema version the doc names, as "`GRAPH_SCHEMA_VERSION = 16`"; null when it names none. */
function parseVersion(markdown: string): number | null {
  const match = /`GRAPH_SCHEMA_VERSION = (\d+)`/.exec(markdown);
  return match === null ? null : Number(match[1]);
}

const isInternalTable = (name: string): boolean => INTERNAL_TABLES.some((rule) => rule.match(name));
const isInternalIndex = (name: string): boolean => INTERNAL_INDEXES.some((rule) => rule.match(name));

const nullOfCode = (column: PragmaColumn): NullDoc => (column.notnull ? "NOT NULL" : "nullable");
const primaryKeyOf = (columns: readonly PragmaColumn[]): string[] => columns.filter((c) => c.pk).sort((a, b) => a.pkOrder - b.pkOrder).map((c) => c.name);
const shown = (value: string | null): string => (value === null ? "none" : `\`${value}\``);

/** Every drift between the doc's tables and the code's, one line each. */
function tableDrifts(docTables: readonly DocTable[], code: PragmaSchema): string[] {
  const drifts: string[] = [];
  const documented = new Set(docTables.map((t) => t.name));
  for (const table of docTables) {
    const columns = code.tables.get(table.name);
    if (columns === undefined) {
      drifts.push(`table ${table.name}: the doc documents it, the code has no such table`);
      continue;
    }
    const key = primaryKeyOf(columns);
    const byName = new Map(columns.map((c) => [c.name, c]));
    const docNames = new Set<string>();
    for (const column of table.columns) {
      docNames.add(column.name);
      const actual = byName.get(column.name);
      if (actual === undefined) {
        drifts.push(`${table.name}.${column.name}: the doc says it exists, the code has no such column`);
        continue;
      }
      if (actual.type !== column.type) drifts.push(`${table.name}.${column.name}: the doc says type ${column.type}, the code has ${actual.type || "(none)"}`);
      if (nullOfCode(actual) !== column.nullness) drifts.push(`${table.name}.${column.name}: the doc says ${column.nullness}, the code has ${nullOfCode(actual)}`);
      if (actual.default !== column.default) drifts.push(`${table.name}.${column.name}: the doc says default ${shown(column.default)}, the code has ${shown(actual.default)}`);
      const pk = key.length === 1 && key[0] === column.name;
      if (pk !== column.pk) drifts.push(`${table.name}.${column.name}: the doc says ${column.pk ? "PK" : "no PK"}, the code has ${pk ? "PK" : "no PK"}`);
    }
    for (const actual of columns) {
      if (!docNames.has(actual.name)) drifts.push(`${table.name}.${actual.name}: the code has it (${actual.type} ${nullOfCode(actual)}), the doc does not document it`);
    }
    const keyText = (columns: readonly string[] | null): string => (columns === null ? "no PRIMARY KEY of several columns" : `PRIMARY KEY (${columns.join(", ")})`);
    const docKey = keyText(table.primaryKey);
    const codeKey = keyText(key.length > 1 ? key : null);
    if (codeKey !== docKey) drifts.push(`table ${table.name}: the doc says ${docKey}, the code has ${codeKey}`);
  }
  for (const name of code.tables.keys()) if (!documented.has(name) && !isInternalTable(name)) drifts.push(`table ${name}: the code has it, the doc does not document it`);
  return drifts;
}

/** An index's key columns as the doc writes them: a collation other than SQLite's default named after its column. */
const columnsOf = (index: PragmaIndex): string => index.columns.map((c, i) => (index.collations[i] === "BINARY" ? c : `${c} COLLATE ${index.collations[i]}`)).join(", ");

/** Every drift between the doc's Indexes table and the code's indexes. */
function indexDrifts(docIndexes: readonly DocIndex[], code: PragmaSchema): string[] {
  const drifts: string[] = [];
  const listed = new Set(docIndexes.map((i) => i.name));
  for (const index of docIndexes) {
    const actual = code.indexes.get(index.name);
    if (actual === undefined) {
      drifts.push(`index ${index.name}: the doc lists it, the code has no such index`);
      continue;
    }
    if (index.table !== actual.table) drifts.push(`index ${index.name}: the doc says table ${index.table}, the code has ${actual.table}`);
    if (index.columns !== columnsOf(actual)) drifts.push(`index ${index.name}: the doc says columns ${index.columns}, the code has ${columnsOf(actual)}`);
    if (index.unique !== actual.unique) drifts.push(`index ${index.name}: the doc says unique ${index.unique ? "yes" : "no"}, the code has ${actual.unique ? "yes" : "no"}`);
  }
  for (const actual of code.indexes.values()) {
    if (!listed.has(actual.name) && !isInternalIndex(actual.name)) drifts.push(`index ${actual.name} on ${actual.table} (${columnsOf(actual)}): the code has it, the doc does not list it`);
  }
  return drifts;
}

/** The columns of an FTS5 table's CREATE statement, each indexed or not; null when the table is no FTS5 table. */
function ftsColumns(create: string): { indexed: string[]; unindexed: string[] } | null {
  const match = /USING\s+fts5\s*\(([\s\S]*)\)\s*$/i.exec(create);
  if (match === null) return null;
  const indexed: string[] = [];
  const unindexed: string[] = [];
  for (const arg of (match[1] as string).split(",").map((a) => a.trim())) {
    if (arg === "" || arg.includes("=")) continue; // an option such as tokenize = '…', no column
    const [name = "", ...flags] = arg.split(/\s+/);
    (flags.some((f) => f.toUpperCase() === "UNINDEXED") ? unindexed : indexed).push(name);
  }
  return { indexed, unindexed };
}

/** Every drift between the doc's Search indexes table and the code's FTS5 tables. */
function searchDrifts(docSearch: readonly DocSearch[], code: PragmaSchema): string[] {
  const drifts: string[] = [];
  const listed = new Set(docSearch.map((s) => s.name));
  for (const search of docSearch) {
    const create = code.sql.get(search.name);
    const actual = create === undefined ? null : ftsColumns(create);
    if (create === undefined) {
      drifts.push(`search index ${search.name}: the doc lists it, the code has no such table`);
      continue;
    }
    if (actual === null) {
      drifts.push(`search index ${search.name}: the doc says an FTS5 table, the code has another kind of table`);
      continue;
    }
    const docWay = new Map([...search.indexed.map((c) => [c, "indexed"] as const), ...search.unindexed.map((c) => [c, "unindexed"] as const)]);
    const codeWay = new Map([...actual.indexed.map((c) => [c, "indexed"] as const), ...actual.unindexed.map((c) => [c, "unindexed"] as const)]);
    for (const [column, way] of docWay) {
      const codeHas = codeWay.get(column);
      if (codeHas === undefined) drifts.push(`${search.name}.${column}: the doc says ${way}, the code has no such column`);
      else if (codeHas !== way) drifts.push(`${search.name}.${column}: the doc says ${way}, the code has ${codeHas}`);
    }
    for (const [column, way] of codeWay) if (!docWay.has(column)) drifts.push(`${search.name}.${column}: the code has it ${way}, the doc does not name it`);
  }
  for (const [name, create] of code.sql) {
    if (!listed.has(name) && ftsColumns(create) !== null) drifts.push(`search index ${name}: the code has it, the doc does not list it`);
  }
  return drifts;
}

describe("CODE_GRAPH.md's schema matches a fresh graph file", () => {
  const markdown = readFileSync(path.join(ROOT, DOC), "utf8");
  let dir: string;
  let code: PragmaSchema;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "tmb-graph-schema-"));
    openGraphDb(dir).close();
    const db = new Database(graphDbPath(dir), { readonly: true });
    try {
      code = readSchema(db);
    } finally {
      db.close();
    }
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("the fresh file is at GRAPH_SCHEMA_VERSION, and the doc's version, if it names one, is that too", () => {
    const docs = parseVersion(markdown);
    expect({ docs: docs ?? GRAPH_SCHEMA_VERSION, file: code.version }).toEqual({ docs: GRAPH_SCHEMA_VERSION, file: GRAPH_SCHEMA_VERSION });
  });

  test("every table and column, with its type, null-ness, default and PK, matches in both directions", () => {
    const tables = parseTables(markdown);
    expect(tables.length).toBeGreaterThan(5);
    expect(tableDrifts(tables, code)).toEqual([]);
  });

  test("every index, with its table, columns and uniqueness, matches in both directions", () => {
    const indexes = parseIndexes(markdown);
    expect(indexes.length).toBeGreaterThan(5);
    expect(indexDrifts(indexes, code)).toEqual([]);
  });

  test("every search index, with its indexed and unindexed columns, matches in both directions", () => {
    const search = parseSearch(markdown);
    expect(search.length).toBeGreaterThan(0);
    expect(searchDrifts(search, code)).toEqual([]);
  });
});

describe("the graph-schema comparison names each drift", () => {
  const column = (name: string, type: string, notnull: boolean, pkOrder = 0, dflt: string | null = null): PragmaColumn => ({ name, type, notnull, pk: pkOrder > 0, pkOrder, default: dflt });
  const code: PragmaSchema = {
    version: 4,
    tables: new Map([
      ["things", [
        column("id", "INTEGER", false, 1),
        column("title", "TEXT", false),
        column("count", "INTEGER", true, 0, "1"),
        column("extra", "TEXT", true),
      ]],
      ["pairs", [column("a", "TEXT", true, 1), column("b", "TEXT", true, 2), column("c", "TEXT", true)]],
      ["undocumented", [column("id", "TEXT", false, 1)]],
      ["things_fts", [column("terms", "", false), column("thing_id", "", false), column("note", "", false)]],
      ["things_fts_data", [column("id", "INTEGER", false, 1)]],
      ["loose_fts", [column("terms", "", false)]],
    ]),
    indexes: new Map([
      ["things_title", { name: "things_title", table: "things", columns: ["title"], collations: ["NOCASE"], unique: false }],
      ["things_count", { name: "things_count", table: "things", columns: ["count"], collations: ["BINARY"], unique: true }],
      ["things_extra", { name: "things_extra", table: "things", columns: ["extra"], collations: ["BINARY"], unique: false }],
      ["sqlite_autoindex_pairs_1", { name: "sqlite_autoindex_pairs_1", table: "pairs", columns: ["a", "b"], collations: ["BINARY", "BINARY"], unique: true }],
    ]),
    sql: new Map([
      ["things", "CREATE TABLE things (…)"],
      ["things_fts", "CREATE VIRTUAL TABLE things_fts USING fts5(thing_id UNINDEXED, terms, note, tokenize = 'porter')"],
      ["loose_fts", "CREATE VIRTUAL TABLE loose_fts USING fts5(terms)"],
    ]),
  };
  const doc = [
    "Its version is `GRAPH_SCHEMA_VERSION = 4`.",
    "### Schema",
    "#### Tables",
    "##### `things`",
    "| Column | Type | Null | Default | Constraints |",
    "|---|---|---|---|---|",
    "| `id` | TEXT | nullable |  | PK |",
    "| `title` | TEXT | NOT NULL |  |  |",
    "| `count` | INTEGER | NOT NULL | `0` | PK |",
    "| `gone` | TEXT | nullable |  |  |",
    "##### `pairs`",
    "| Column | Type | Null | Default | Constraints |",
    "|---|---|---|---|---|",
    "| `a`, `b` | TEXT | NOT NULL |  |  |",
    "| `c` | TEXT | NOT NULL |  |  |",
    "Table constraints:",
    "",
    "- PRIMARY KEY `(a, c)`",
    "##### `wished`",
    "| Column | Type | Null | Default | Constraints |",
    "|---|---|---|---|---|",
    "| `id` | TEXT | nullable |  | PK |",
    "#### Foreign keys",
    "#### Search indexes",
    "| Index | File | Indexed columns | Unindexed columns | Tokenizer |",
    "|---|---|---|---|---|",
    "| `things_fts` | graph | `terms`, `thing_id` | `note`, `layer` | default |",
    "| `things` | graph | `terms` |  | default |",
    "| `missing_fts` | graph | `terms` |  | default |",
    "#### Indexes",
    "| Index | Table | Columns | Unique |",
    "|---|---|---|---|",
    "| `things_title` | `things` | `title COLLATE NOCASE` | no |",
    "| `things_count` | `pairs` | `count,id` | no |",
    "| `things_missing` | `things` | `gone` | no |",
  ].join("\n");

  test("a grouped row counts for each column, and Table constraints give a primary key of several columns", () => {
    const tables = parseTables(doc);
    expect(tables.map((t) => [t.name, t.columns.map((c) => c.name), t.primaryKey])).toEqual([
      ["things", ["id", "title", "count", "gone"], null],
      ["pairs", ["a", "b", "c"], ["a", "c"]],
      ["wished", ["id"], null],
    ]);
    expect(parseVersion(doc)).toBe(4);
    expect(parseVersion("no version here")).toBeNull();
  });

  test("each table and column drift names the table, the column, the doc and the code, in both directions", () => {
    expect(tableDrifts(parseTables(doc), code)).toEqual([
      "things.id: the doc says type TEXT, the code has INTEGER",
      "things.title: the doc says NOT NULL, the code has nullable",
      "things.count: the doc says default `0`, the code has `1`",
      "things.count: the doc says PK, the code has no PK",
      "things.gone: the doc says it exists, the code has no such column",
      "things.extra: the code has it (TEXT NOT NULL), the doc does not document it",
      "table pairs: the doc says PRIMARY KEY (a, c), the code has PRIMARY KEY (a, b)",
      "table wished: the doc documents it, the code has no such table",
      "table undocumented: the code has it, the doc does not document it",
    ]);
  });

  test("each index drift is named, a collation included, and SQLite's own indexes are left out", () => {
    expect(indexDrifts(parseIndexes(doc), code)).toEqual([
      "index things_count: the doc says table pairs, the code has things",
      "index things_count: the doc says columns count, id, the code has count",
      "index things_count: the doc says unique no, the code has yes",
      "index things_missing: the doc lists it, the code has no such index",
      "index things_extra on things (extra): the code has it, the doc does not list it",
    ]);
  });

  test("each search index drift is named: a column's way, a missing column, a table that is no FTS5 table, in both directions", () => {
    expect(searchDrifts(parseSearch(doc), code)).toEqual([
      "things_fts.thing_id: the doc says indexed, the code has unindexed",
      "things_fts.note: the doc says unindexed, the code has indexed",
      "things_fts.layer: the doc says unindexed, the code has no such column",
      "search index things: the doc says an FTS5 table, the code has another kind of table",
      "search index missing_fts: the doc lists it, the code has no such table",
      "search index loose_fts: the code has it, the doc does not list it",
    ]);
  });

  test("the internal tables are left out of the table drifts with a reason each", () => {
    for (const rule of INTERNAL_TABLES) expect(rule.why.length).toBeGreaterThan(0);
    expect(["sqlite_stat1", "things_fts", "things_fts_data"].every(isInternalTable)).toBe(true);
    expect(isInternalTable("things")).toBe(false);
  });
});

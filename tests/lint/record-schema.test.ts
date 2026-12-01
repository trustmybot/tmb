// TRAJECTORY.md's "Details: schema" is the one schema the record is built to (trustmybot/tmb#440).
// This test reads its tables, columns, indexes and SCHEMA_VERSION and compares them, in both
// directions, with a fresh store opened at the current SCHEMA_VERSION, so the docs and the code
// cannot drift apart unseen. Each drift is named: the table, the column, what the docs say and
// what the code has.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openStore } from "../../src/engine/record/index.ts";
import { SCHEMA_VERSION } from "../../src/engine/record/schema.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const DOC = "docs/architecture/TRAJECTORY.md";

/** Tables the code makes that the "Tables" section does not document, each with why. */
const INTERNAL_TABLES: ReadonlyArray<{ match: (name: string) => boolean; why: string }> = [
  { match: (name) => name.startsWith("sqlite_"), why: "SQLite's own tables" },
  { match: (name) => /^search_(config|content|data|docsize|idx)$/.test(name), why: "the shadow tables FTS5 makes for the search table" },
  { match: (name) => name === "search", why: "the FTS5 table, documented in the Search section and checked by its own test below" },
];

/** Indexes the code holds that the Indexes table does not list, each with why. */
const INTERNAL_INDEXES: ReadonlyArray<{ match: (name: string) => boolean; why: string }> = [
  { match: (name) => name.startsWith("sqlite_autoindex_"), why: "made by SQLite for a PRIMARY KEY or UNIQUE, which the column tables document" },
];

type NullDoc = "PK" | "NOT NULL" | "nullable";
type Mark = "built" | "goes" | "planned";
type DocColumn = { name: string; type: string; nullness: NullDoc; mark: Mark };
type DocTable = { name: string; planned: boolean; columns: DocColumn[] };
type DocIndex = { name: string; table: string | null; columns: string[] | null; unique: boolean };

type CodeColumn = { name: string; type: string; notnull: boolean; pk: boolean };
type CodeIndex = { name: string; table: string; columns: string[]; unique: boolean };
type CodeSchema = { version: number; tables: Map<string, CodeColumn[]>; indexes: Map<string, CodeIndex> };

/** The lines from a heading (exact text) to the next heading of the same or a higher level. */
function section(markdown: string, heading: string): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line === heading);
  if (start < 0) throw new Error(`${DOC} has no heading "${heading}"`);
  const level = heading.indexOf(" ");
  const end = lines.findIndex((line, i) => i > start && /^#+ /.test(line) && line.indexOf(" ") <= level);
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

/** The cells of a Markdown table row, trimmed; null for a line that is no row or is the divider. */
function cells(line: string): string[] | null {
  if (!line.startsWith("|") || /^\|[-| ]+\|$/.test(line)) return null;
  return line.slice(1, -1).split("|").map((cell) => cell.trim());
}

/** Every name in backticks in a cell, such as each column of "`remote`, `remote_id`". */
const backticked = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);

/** A Planned cell: empty is built, "Goes…" is built and will be removed, anything else names the issue that builds it. */
function markOf(cell: string | undefined): Mark {
  if (cell === undefined || cell === "") return "built";
  return /^goes\b/i.test(cell) ? "goes" : "planned";
}

function nullOf(cell: string, where: string): NullDoc {
  if (cell === "PK" || cell === "NOT NULL" || cell === "nullable") return cell;
  throw new Error(`${where}: the Null cell must be PK, NOT NULL or nullable, got "${cell}"`);
}

/** The columns a sentence of the combined section gives each of its tables, as "also has `id` (PK), `created_by` and `created_at`". */
const SHARED_COLUMNS: DocColumn[] = [
  { name: "id", type: "TEXT", nullness: "PK", mark: "built" },
  { name: "created_by", type: "TEXT", nullness: "NOT NULL", mark: "built" },
  { name: "created_at", type: "TEXT", nullness: "NOT NULL", mark: "built" },
];
const SHARED_SENTENCE = "also has `id` (PK), `created_by` and `created_at`";

/** Each Markdown table in a block of text: its header and its rows, the divider left out. */
function tablesIn(text: string): Array<{ header: string[]; rows: string[][] }> {
  const blocks: Array<{ header: string[]; rows: string[][] }> = [];
  let current: { header: string[]; rows: string[][] } | null = null;
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) {
      current = null;
      continue;
    }
    const row = cells(line);
    if (row === null) continue;
    if (current === null) {
      current = { header: row, rows: [] };
      blocks.push(current);
    } else current.rows.push(row);
  }
  return blocks;
}

/** The tables of the "### Tables" section: one per `#### \`name\`` heading, and the tables of a combined section. */
function parseTables(markdown: string): DocTable[] {
  const body = section(markdown, "### Tables");
  const tables = new Map<string, DocTable>();
  for (const part of body.split(/^#### /m).slice(1)) {
    const [heading = "", ...rest] = part.split("\n");
    const text = rest.join("\n");
    const own = /^`([a-z_]+)`$/.exec(heading.trim());
    if (own !== null) {
      const prose = rest.filter((line) => line.trim() !== "" && !line.startsWith("|") && !line.startsWith("- "));
      const table: DocTable = { name: own[1] as string, planned: /^Planned \(/.test(prose[0] ?? ""), columns: [] };
      const block = tablesIn(text).find((t) => t.header[0] === "Column");
      if (block === undefined) throw new Error(`${DOC} #### \`${table.name}\` has no table whose first column is Column`);
      for (const row of block.rows) {
        const where = `${DOC} \`${table.name}\` row "${row[0]}"`;
        for (const name of backticked(row[0] as string)) table.columns.push({ name, type: row[1] as string, nullness: nullOf(row[2] as string, where), mark: markOf(row[4]) });
      }
      tables.set(table.name, table);
      continue;
    }
    // A combined section: a table whose first columns are Table and Column, a blank Table cell continuing the table above.
    const shared = text.includes(SHARED_SENTENCE);
    for (const block of tablesIn(text).filter((t) => t.header[0] === "Table" && t.header[1] === "Column")) {
      let current: DocTable | null = null;
      for (const row of block.rows) {
        const tableName = backticked(row[0] as string)[0];
        if (tableName !== undefined) {
          current = tables.get(tableName) ?? { name: tableName, planned: false, columns: shared ? [...SHARED_COLUMNS] : [] };
          tables.set(tableName, current);
        }
        if (current === null) continue;
        const where = `${DOC} \`${current.name}\` row "${row[1]}"`;
        for (const name of backticked(row[1] as string)) current.columns.push({ name, type: row[2] as string, nullness: nullOf(row[3] as string, where), mark: markOf(row[5]) });
      }
    }
  }
  return [...tables.values()];
}

/** The rows of the Indexes table; a Table or Columns cell that is not one plain value is not compared. */
function parseIndexes(markdown: string): DocIndex[] {
  const rows = section(markdown, "### Indexes").split("\n").map(cells).filter((row): row is string[] => row !== null);
  rows.shift();
  return rows.flatMap((row) => {
    const names = backticked(row[0] as string);
    const tables = backticked(row[1] as string);
    const columns = /^`[^`]+`$/.test(row[2] as string) ? (backticked(row[2] as string)[0] as string).split(",").map((c) => c.trim()) : null;
    return names.map((name, i) => ({
      name,
      table: tables.length === names.length ? (tables[i] as string) : tables.length === 1 && !/\beach\b/.test(row[1] as string) ? (tables[0] as string) : null,
      columns,
      unique: row[3] === "yes",
    }));
  });
}

/** The SCHEMA_VERSION the docs name, as "`SCHEMA_VERSION = 28`". */
function parseVersion(markdown: string): number | null {
  const match = /`SCHEMA_VERSION = (\d+)`/.exec(markdown);
  return match === null ? null : Number(match[1]);
}

/** The Search section's FTS table and the columns it names, indexed and not. */
function parseSearch(markdown: string): { name: string; columns: string[] } | null {
  const rows = section(markdown, "### Search").split("\n").map(cells).filter((row): row is string[] => row !== null);
  const row = rows[1];
  if (row === undefined) return null;
  return { name: backticked(row[0] as string)[0] as string, columns: [...backticked(row[1] as string), ...backticked(row[2] as string)] };
}

/** The schema a fresh store has, read with PRAGMA table_info and index_list. */
function readSchema(db: Database): CodeSchema {
  const tables = new Map<string, CodeColumn[]>();
  const indexes = new Map<string, CodeIndex>();
  const names = db.query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[];
  for (const { name } of names) {
    const columns = db.query(`SELECT name, type, "notnull", pk FROM pragma_table_info(?)`).all(name) as { name: string; type: string; notnull: number; pk: number }[];
    tables.set(name, columns.map((c) => ({ name: c.name, type: c.type, notnull: c.notnull === 1, pk: c.pk > 0 })));
    const list = db.query("SELECT name, \"unique\" FROM pragma_index_list(?)").all(name) as { name: string; unique: number }[];
    for (const index of list) {
      const info = db.query("SELECT name FROM pragma_index_info(?) ORDER BY seqno").all(index.name) as { name: string }[];
      indexes.set(index.name, { name: index.name, table: name, columns: info.map((c) => c.name), unique: index.unique === 1 });
    }
  }
  const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
  return { version, tables, indexes };
}

const isInternalTable = (name: string): boolean => INTERNAL_TABLES.some((rule) => rule.match(name));
const isInternalIndex = (name: string): boolean => INTERNAL_INDEXES.some((rule) => rule.match(name));

/** A one-column primary key reads PK; a column of a primary key of several, as sync_state's, reads NOT NULL, its key named in its Holds cell. */
function nullOfCode(column: CodeColumn, columns: readonly CodeColumn[]): NullDoc {
  if (column.pk && columns.filter((c) => c.pk).length === 1) return "PK";
  return column.notnull || column.pk ? "NOT NULL" : "nullable";
}

/** Every drift between the docs' tables and the code's, one line each. */
function tableDrifts(docTables: readonly DocTable[], code: CodeSchema): string[] {
  const drifts: string[] = [];
  const documented = new Set(docTables.map((t) => t.name));
  for (const table of docTables) {
    const columns = code.tables.get(table.name);
    if (table.planned) {
      if (columns !== undefined) drifts.push(`table ${table.name}: the docs mark it Planned, the code has it`);
      continue;
    }
    if (columns === undefined) {
      drifts.push(`table ${table.name}: the docs document it, the code has no such table`);
      continue;
    }
    const byName = new Map(columns.map((c) => [c.name, c]));
    const docNames = new Set<string>();
    for (const column of table.columns) {
      docNames.add(column.name);
      const actual = byName.get(column.name);
      if (column.mark === "planned") {
        if (actual !== undefined) drifts.push(`${table.name}.${column.name}: the docs mark it Planned, the code has it`);
        continue;
      }
      if (actual === undefined) {
        drifts.push(`${table.name}.${column.name}: the docs say ${column.mark === "goes" ? "it still exists (Goes)" : "it exists"}, the code has no such column`);
        continue;
      }
      if (actual.type !== column.type) drifts.push(`${table.name}.${column.name}: the docs say type ${column.type}, the code has ${actual.type || "(none)"}`);
      const nullness = nullOfCode(actual, columns);
      if (nullness !== column.nullness) drifts.push(`${table.name}.${column.name}: the docs say ${column.nullness}, the code has ${nullness}`);
    }
    for (const actual of columns) if (!docNames.has(actual.name)) drifts.push(`${table.name}.${actual.name}: the code has it (${actual.type} ${nullOfCode(actual, columns)}), the docs do not document it`);
  }
  for (const name of code.tables.keys()) if (!documented.has(name) && !isInternalTable(name)) drifts.push(`table ${name}: the code has it, the docs do not document it`);
  return drifts;
}

/** Every drift between the docs' Indexes table and the code's indexes. */
function indexDrifts(docIndexes: readonly DocIndex[], code: CodeSchema): string[] {
  const drifts: string[] = [];
  const listed = new Set(docIndexes.map((i) => i.name));
  for (const index of docIndexes) {
    const actual = code.indexes.get(index.name);
    if (actual === undefined) {
      drifts.push(`index ${index.name}: the docs list it, the code has no such index`);
      continue;
    }
    if (index.table !== null && index.table !== actual.table) drifts.push(`index ${index.name}: the docs say table ${index.table}, the code has ${actual.table}`);
    if (index.columns !== null && index.columns.join(", ") !== actual.columns.join(", ")) drifts.push(`index ${index.name}: the docs say columns ${index.columns.join(", ")}, the code has ${actual.columns.join(", ")}`);
    if (index.unique !== actual.unique) drifts.push(`index ${index.name}: the docs say unique ${index.unique ? "yes" : "no"}, the code has ${actual.unique ? "yes" : "no"}`);
  }
  for (const actual of code.indexes.values()) if (!listed.has(actual.name) && !isInternalIndex(actual.name)) drifts.push(`index ${actual.name} on ${actual.table} (${actual.columns.join(", ")}): the code has it, the docs do not list it`);
  return drifts;
}

describe("TRAJECTORY.md's record schema matches a fresh store", () => {
  const markdown = readFileSync(path.join(ROOT, DOC), "utf8");
  let dir: string;
  let code: CodeSchema;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "tmb-record-schema-"));
    const dbPath = path.join(dir, "trajectory.db");
    const opened = openStore(dbPath, { create: true });
    if (!opened.ok) throw opened.error;
    opened.store.close();
    const db = new Database(dbPath, { readonly: true });
    try {
      code = readSchema(db);
    } finally {
      db.close();
    }
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("the docs' SCHEMA_VERSION is the code's, and the fresh store is at it", () => {
    expect({ docs: parseVersion(markdown), store: code.version }).toEqual({ docs: SCHEMA_VERSION, store: SCHEMA_VERSION });
  });

  test("every table and column, with its type and null-ness, matches in both directions", () => {
    const tables = parseTables(markdown);
    expect(tables.length).toBeGreaterThan(20);
    expect(tableDrifts(tables, code)).toEqual([]);
  });

  test("every index matches in both directions", () => {
    const indexes = parseIndexes(markdown);
    expect(indexes.length).toBeGreaterThan(20);
    expect(indexDrifts(indexes, code)).toEqual([]);
  });

  test("the Search section's FTS table has the columns it names", () => {
    const search = parseSearch(markdown);
    expect(search).not.toBeNull();
    const columns = code.tables.get(search?.name ?? "")?.map((c) => c.name) ?? [];
    expect(columns.sort()).toEqual([...(search?.columns ?? [])].sort());
  });
});

describe("the record-schema comparison names each drift", () => {
  const code: CodeSchema = {
    version: 3,
    tables: new Map([
      ["things", [
        { name: "id", type: "TEXT", notnull: false, pk: true },
        { name: "title", type: "TEXT", notnull: false, pk: false },
        { name: "old", type: "TEXT", notnull: false, pk: false },
        { name: "later", type: "TEXT", notnull: false, pk: false },
        { name: "extra", type: "INTEGER", notnull: true, pk: false },
      ]],
      ["undocumented", [{ name: "id", type: "TEXT", notnull: false, pk: true }]],
      ["search_data", [{ name: "id", type: "INTEGER", notnull: false, pk: true }]],
    ]),
    indexes: new Map([
      ["idx_things_title", { name: "idx_things_title", table: "things", columns: ["title", "id"], unique: false }],
      ["idx_things_extra", { name: "idx_things_extra", table: "things", columns: ["extra"], unique: true }],
      ["sqlite_autoindex_things_1", { name: "sqlite_autoindex_things_1", table: "things", columns: ["id"], unique: true }],
    ]),
  };
  const doc = [
    "Its schema is at `SCHEMA_VERSION = 3`.",
    "### Tables",
    "#### `things`",
    "| Column | Type | Null | Holds and constraints | Planned |",
    "|---|---|---|---|---|",
    "| `id` | TEXT | PK |  |  |",
    "| `title`, `gone` | TEXT | NOT NULL |  |  |",
    "| `old` | TEXT | nullable |  | Goes, for `title` |",
    "| `later` | TEXT | nullable |  | trustmybot/tmb#1 |",
    "#### `wished`",
    "Planned (trustmybot/tmb#2). One row per wish.",
    "| Column | Type | Null | Holds and constraints |",
    "|---|---|---|---|",
    "| `id` | TEXT | PK |  |",
    "### Indexes",
    "| Index | Table | Columns | Unique |",
    "|---|---|---|---|",
    "| `idx_things_title` | `things` | `title` | no |",
    "| `idx_things_missing` | `things` | `old, id` | no |",
    "### Search",
  ].join("\n");

  test("a grouped row counts for each column it names, and a Planned table is not looked for", () => {
    const tables = parseTables(doc);
    expect(tables.map((t) => [t.name, t.planned, t.columns.map((c) => `${c.name}:${c.mark}`)])).toEqual([
      ["things", false, ["id:built", "title:built", "gone:built", "old:goes", "later:planned"]],
      ["wished", true, ["id:built"]],
    ]);
    expect(parseVersion(doc)).toBe(3);
  });

  test("each table and column drift names the table, the column, the docs and the code", () => {
    expect(tableDrifts(parseTables(doc), code)).toEqual([
      "things.title: the docs say NOT NULL, the code has nullable",
      "things.gone: the docs say it exists, the code has no such column",
      "things.later: the docs mark it Planned, the code has it",
      "things.extra: the code has it (INTEGER NOT NULL), the docs do not document it",
      "table undocumented: the code has it, the docs do not document it",
    ]);
  });

  test("each index drift is named, and SQLite's own indexes are left out", () => {
    expect(indexDrifts(parseIndexes(doc), code)).toEqual([
      "index idx_things_title: the docs say columns title, the code has title, id",
      "index idx_things_missing: the docs list it, the code has no such index",
      "index idx_things_extra on things (extra): the code has it, the docs do not list it",
    ]);
  });
});

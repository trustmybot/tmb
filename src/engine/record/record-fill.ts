// What fills the record's file, by table. It scans the file, so ask only for a record already known to be large.
import type { Database } from "bun:sqlite";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { currentRecordKind } from "./projections.ts";

/** Bytes that go by one name. */
export type NamedBytes = { name: string; bytes: number };

export type RecordFill = {
  /** The tables' bytes come from the length of their data, not from the pages they take. */
  estimated: boolean;
  /** Each table with its indexes, the largest first; the full-text search's own tables are one, `search`. */
  tables: NamedBytes[];
  /** The data of the events by their record kind, as kinds are named today, the largest first. */
  eventKinds: NamedBytes[];
  /** The pages that hold nothing now, which new entries fill or a later open gives back to the disk. */
  freeBytes: number;
  /** The copies of the record in its folder, whoever made them, each with its `-wal` and `-shm`, the largest first. */
  copies: NamedBytes[];
};

/** Whether the running SQLite was built with `dbstat`, which tells the pages of each table. */
function hasDbstat(db: Database): boolean {
  return db.query("SELECT 1 FROM pragma_module_list WHERE name = 'dbstat'").get() !== null;
}

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** The length of a row's values in bytes, in SQL an older SQLite knows too, each column as many times as `times` says. Columns are read from the table, so one added later counts. */
function rowLength(db: Database, table: string, times: (column: string) => number = () => 1): string {
  const columns = db.query("SELECT name FROM pragma_table_info(?)").all(table) as { name: string }[];
  return columns.map(({ name }) => `${times(name)} * coalesce(length(CAST(${quoted(name)} AS BLOB)), 0)`).join(" + ");
}

function tablePages(db: Database): NamedBytes[] {
  return db.query("SELECT s.tbl_name AS name, sum(d.pgsize) AS bytes FROM dbstat AS d JOIN sqlite_schema AS s ON s.name = d.name WHERE d.aggregate = TRUE GROUP BY s.tbl_name").all() as NamedBytes[];
}

/** Each table's data, a column counted again for each index that holds it. */
function tableLengths(db: Database): NamedBytes[] {
  // A virtual table keeps its data in tables of its own, which are listed too.
  const tables = db.query("SELECT name, wr FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'shadow') AND name NOT LIKE 'sqlite_%'").all() as { name: string; wr: number }[];
  return tables.map(({ name, wr }) => {
    // A partial index holds few rows, and the primary key of a table without row ids is the table itself.
    const indexed = db.query("SELECT i.name AS name FROM pragma_index_list(?) AS l, pragma_index_info(l.name) AS i WHERE l.partial = 0 AND NOT (? AND l.origin = 'pk')").all(name, wr) as { name: string | null }[];
    const length = rowLength(db, name, (column) => 1 + indexed.filter((index) => index.name === column).length);
    return { name, bytes: (db.query(`SELECT coalesce(sum(${length}), 0) AS bytes FROM ${quoted(name)}`).get() as { bytes: number }).bytes };
  });
}

/** Adds up the bytes that `nameOf` gives one name, the largest first. */
function grouped(rows: readonly NamedBytes[], nameOf: (name: string) => string): NamedBytes[] {
  const sums = new Map<string, number>();
  for (const { name, bytes } of rows) sums.set(nameOf(name), (sums.get(nameOf(name)) ?? 0) + bytes);
  return [...sums].map(([name, bytes]) => ({ name, bytes })).sort((a, b) => b.bytes - a.bytes);
}

/** Every file named after the record that is not the record or its side files. */
function copiesBeside(dbPath: string): NamedBytes[] {
  const { dir, name: stem, base } = path.parse(dbPath);
  const own = new Set([base, `${base}-wal`, `${base}-shm`]);
  const files = readdirSync(dir)
    .filter((name) => name.startsWith(`${stem}.`) && !own.has(name))
    .sort()
    .map((name) => ({ name, stat: statSync(path.join(dir, name), { throwIfNoEntry: false }) }));
  return grouped(files.flatMap(({ name, stat }) => (stat?.isFile() ? [{ name, bytes: stat.size }] : [])), (name) => name.replace(/-(?:wal|shm)$/, ""));
}

/** What fills the record open at `db`. `dbstat` says whether to count pages; what the running SQLite has unless given. */
export function recordFill(db: Database, dbstat: boolean = hasDbstat(db)): RecordFill {
  const kinds = db.query(`SELECT record_kind AS name, sum(${rowLength(db, "events")}) AS bytes FROM events GROUP BY record_kind`).all() as NamedBytes[];
  const free = db.query("SELECT freelist_count * page_size AS bytes FROM pragma_freelist_count, pragma_page_size").get() as { bytes: number };
  return {
    estimated: !dbstat,
    tables: grouped(dbstat ? tablePages(db) : tableLengths(db), (name) => (name.startsWith("search_") ? "search" : name)),
    eventKinds: grouped(kinds, currentRecordKind),
    freeBytes: free.bytes,
    copies: copiesBeside(db.filename),
  };
}

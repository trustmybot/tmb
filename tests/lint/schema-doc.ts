// The helpers the schema checks share (trustmybot/tmb#440): reading a schema section's Markdown
// tables, and reading a fresh SQLite file's schema with its PRAGMAs. record-schema.test.ts checks
// TRAJECTORY.md with them, graph-schema.test.ts checks CODE_GRAPH.md.
import type { Database } from "bun:sqlite";

/** The lines from a heading (exact text) to the next heading of the same or a higher level; `doc` names the file in the error. */
export function section(markdown: string, heading: string, doc: string): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line === heading);
  if (start < 0) throw new Error(`${doc} has no heading "${heading}"`);
  const level = heading.indexOf(" ");
  const end = lines.findIndex((line, i) => i > start && /^#+ /.test(line) && line.indexOf(" ") <= level);
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

/** The cells of a Markdown table row, trimmed, an escaped `\|` kept in its cell as `|`; null for a line that is no row or is the divider. */
export function cells(line: string): string[] | null {
  if (!line.startsWith("|") || /^\|[-| ]+\|$/.test(line)) return null;
  return line.slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.replaceAll("\\|", "|").trim());
}

/** Every name in backticks in a cell, such as each column of "`remote`, `remote_id`". */
export const backticked = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);

/** Each Markdown table in a block of text: its header and its rows, the divider left out. */
export function tablesIn(text: string): Array<{ header: string[]; rows: string[][] }> {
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

/** A column as PRAGMA table_info gives it: `pk` true for any column of the primary key, `pkOrder` its place in it (0 for none). */
export type PragmaColumn = { name: string; type: string; notnull: boolean; pk: boolean; pkOrder: number; default: string | null };
/** An index as PRAGMA index_list and index_xinfo give it: its key columns in order, and each one's collation. */
export type PragmaIndex = { name: string; table: string; columns: string[]; collations: string[]; unique: boolean };
export type PragmaSchema = { version: number; tables: Map<string, PragmaColumn[]>; indexes: Map<string, PragmaIndex>; sql: Map<string, string> };

/** The schema a SQLite file has: every table's columns, every index, each table's CREATE statement and the user_version. */
export function readSchema(db: Database): PragmaSchema {
  const tables = new Map<string, PragmaColumn[]>();
  const indexes = new Map<string, PragmaIndex>();
  const sql = new Map<string, string>();
  const rows = db.query("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string; sql: string | null }[];
  for (const { name, sql: create } of rows) {
    if (create !== null) sql.set(name, create);
    const columns = db.query(`SELECT name, type, "notnull", pk, dflt_value FROM pragma_table_info(?)`).all(name) as { name: string; type: string; notnull: number; pk: number; dflt_value: string | null }[];
    tables.set(name, columns.map((c) => ({ name: c.name, type: c.type, notnull: c.notnull === 1, pk: c.pk > 0, pkOrder: c.pk, default: c.dflt_value })));
    const list = db.query("SELECT name, \"unique\" FROM pragma_index_list(?)").all(name) as { name: string; unique: number }[];
    for (const index of list) {
      const info = db.query("SELECT name, coll FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno").all(index.name) as { name: string; coll: string }[];
      indexes.set(index.name, { name: index.name, table: name, columns: info.map((c) => c.name), collations: info.map((c) => c.coll), unique: index.unique === 1 });
    }
  }
  const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
  return { version, tables, indexes, sql };
}

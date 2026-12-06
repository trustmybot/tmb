// A database's entity-relationship diagram (CODE_GRAPH.md, "A database's entity-relationship
// diagram"): the tables of a layer with their columns, and the links their foreign keys state, read
// from the shapes the build stored apart from nodes and edges. It holds only what the repo states and
// marks what it lacks: nothing is guessed from a column's name, and no database is asked.
import type { Database } from "bun:sqlite";
import { CREATING_WRITE, NODE_LABELS, SQL_DATA } from "./languages/index.ts";

/**
 * The marks a diagram's table can carry, a closed set:
 * - notDefined: no statement of the repo creates it; the code only reads or writes it, or a foreign
 *   key names it. It is in the diagram by name alone, with no columns and no links of its own.
 * - reshaped: an ALTER TABLE drops, renames or retypes something of it, so its columns as stated may
 *   not be its columns when the statements have run.
 * - statedDifferently: two creating statements state it with different columns; its columns are
 *   those of the first by path and line.
 */
export const DIAGRAM_MARKS = { notDefined: "not_defined_in_repo", reshaped: "reshaped", statedDifferently: "stated_differently" } as const;

export type DiagramMark = (typeof DIAGRAM_MARKS)[keyof typeof DIAGRAM_MARKS];

/** One column of a diagram's table, in the order its statements state it. */
export type DiagramColumn = { name: string; type: string; notNull: boolean; primaryKey: boolean };

/** A table of the diagram: its name, whether a statement of the repo creates it, its columns and its marks, in DIAGRAM_MARKS order. */
export type DiagramTable = { name: string; defined: boolean; columns: DiagramColumn[]; marks: DiagramMark[] };

/** A link from a foreign key: the table that holds it and its columns, the table it references and the columns there ([] when none are written). */
export type DiagramLink = { from: string; columns: string[]; to: string; referred: string[] };

/**
 * The diagram of a layer: its tables by name, and its links by the table that holds them, then those
 * of its creating statement before those of its alterations, each in the order they are written.
 */
export type DatabaseDiagram = { tables: DiagramTable[]; links: DiagramLink[] };

type ShapeRow = { id: number; op: "create" | "alter"; table_name: string; reshapes: number };
type ColumnRow = { shape_id: number; name: string; type: string; not_null: number; primary_key: number };
type ForeignRow = { shape_id: number; columns: string; referred_table: string; referred: string };

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The diagram of every table of `layer`. A table with a creating write is defined, with the columns
 * of its first creating statement with a column list, by path and line, and each column an ALTER
 * TABLE adds; a table the code only reads or writes is listed by name alone and marked not defined.
 * A foreign key of a defined table is a link, to a table marked not defined when no statement
 * creates it. The answer is the same for the same layer.
 */
export function databaseDiagram(db: Database, layer: string): DatabaseDiagram {
  const nodes = db
    .query(`SELECT DISTINCT name FROM symbols WHERE layer = ? AND kind = '${NODE_LABELS.dataSource}' AND signature = ? AND name <> ''`)
    .all(layer, SQL_DATA.table) as { name: string }[];
  const defined = new Set(
    (
      db
        .query(
          `SELECT DISTINCT d.name FROM edges e JOIN symbols d ON d.id = e.dst_id
            WHERE e.layer = ? AND e.kind = 'writes_data' AND e.hint = ? AND d.kind = '${NODE_LABELS.dataSource}' AND d.signature = ?`,
        )
        .all(layer, CREATING_WRITE, SQL_DATA.table) as { name: string }[]
    ).map((r) => r.name),
  );
  const shapes = db.query("SELECT id, op, table_name, reshapes FROM table_shapes WHERE layer = ? ORDER BY path, line, id").all(layer) as ShapeRow[];
  const columnsOf = groupBy(
    db.query("SELECT shape_id, name, type, not_null, primary_key FROM shape_columns WHERE layer = ? ORDER BY shape_id, ordinal").all(layer) as ColumnRow[],
  );
  const foreignOf = groupBy(
    db.query("SELECT shape_id, columns, referred_table, referred FROM shape_foreign_keys WHERE layer = ? ORDER BY shape_id, ordinal").all(layer) as ForeignRow[],
  );

  const tables = new Map<string, DiagramTable>();
  const tableNamed = (name: string): DiagramTable => {
    let table = tables.get(name);
    if (table === undefined) {
      table = { name, defined: defined.has(name), columns: [], marks: [] };
      tables.set(name, table);
    }
    return table;
  };
  for (const { name } of nodes) tableNamed(name);
  for (const name of defined) tableNamed(name);

  const marks = new Map<string, Set<DiagramMark>>();
  const mark = (name: string, m: DiagramMark): void => {
    marks.set(name, (marks.get(name) ?? new Set()).add(m));
  };
  const firstCreate = new Map<string, string>();
  const links: DiagramLink[] = [];
  const linkKeys = new Set<string>();
  const addLinks = (from: string, shapeId: number): void => {
    for (const f of foreignOf.get(shapeId) ?? []) {
      const link: DiagramLink = { from, columns: JSON.parse(f.columns) as string[], to: f.referred_table, referred: JSON.parse(f.referred) as string[] };
      const key = JSON.stringify(link);
      if (linkKeys.has(key)) continue;
      linkKeys.add(key);
      links.push(link);
    }
  };
  const columnOf = (c: ColumnRow): DiagramColumn => ({ name: c.name, type: c.type, notNull: c.not_null === 1, primaryKey: c.primary_key === 1 });

  // The creating statements first, by path and line: the first states the table's columns.
  for (const shape of shapes) {
    if (shape.op !== "create") continue;
    const table = tableNamed(shape.table_name);
    if (!table.defined) continue;
    const columns = (columnsOf.get(shape.id) ?? []).map(columnOf);
    const stated = JSON.stringify(columns);
    const first = firstCreate.get(table.name);
    if (first === undefined) {
      firstCreate.set(table.name, stated);
      table.columns = columns;
      addLinks(table.name, shape.id);
    } else if (first !== stated) mark(table.name, DIAGRAM_MARKS.statedDifferently);
  }
  // Then each alteration, by path and line: its added columns and foreign keys, and a mark when it reshapes.
  for (const shape of shapes) {
    if (shape.op !== "alter") continue;
    const table = tableNamed(shape.table_name);
    if (shape.reshapes === 1) mark(table.name, DIAGRAM_MARKS.reshaped);
    if (!table.defined) continue;
    const known = new Set(table.columns.map((c) => c.name));
    for (const c of columnsOf.get(shape.id) ?? []) {
      if (known.has(c.name)) continue;
      known.add(c.name);
      table.columns.push(columnOf(c));
    }
    addLinks(table.name, shape.id);
  }
  // A foreign key to a table no statement creates still links, to a table so marked.
  for (const link of links) tableNamed(link.to);

  for (const table of tables.values()) {
    const own = marks.get(table.name) ?? new Set<DiagramMark>();
    if (!table.defined) own.add(DIAGRAM_MARKS.notDefined);
    table.marks = Object.values(DIAGRAM_MARKS).filter((m) => own.has(m));
  }
  return { tables: [...tables.values()].sort((a, b) => byName(a.name, b.name)), links: links.sort((a, b) => byName(a.from, b.from)) };
}

/** Rows by their shape, each list in the order the query gave. */
function groupBy<T extends { shape_id: number }>(rows: readonly T[]): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const row of rows) {
    const list = out.get(row.shape_id);
    if (list === undefined) out.set(row.shape_id, [row]);
    else list.push(row);
  }
  return out;
}

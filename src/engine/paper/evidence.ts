// Evidence as a query over the paper's committed data (PAPER_REVIEW.md section 2): a CSV file, the
// rows whose columns equal the given values, one column and an aggregate over it. A query that cannot
// be answered leaves its evidence unresolved, with the reason.
import { type CsvTable, readCsv } from "./csv.ts";
import type { RegistryEntry } from "./registry.ts";

export const AGGREGATES = ["value", "count", "sum", "mean", "min", "max"] as const;
export type Aggregate = (typeof AGGREGATES)[number];

export type EvidenceQuery = { file: string; where: Record<string, string>; column?: string; aggregate: Aggregate };
export type ResolvedEvidence = { id: string; resolved: true; value: number; rows: number };
export type UnresolvedEvidence = { id: string; resolved: false; reason: string };
export type EvidenceValue = ResolvedEvidence | UnresolvedEvidence;

/** The data files a paper's evidence reads, by the path the registry names, as text. */
export type DataFiles = ReadonlyMap<string, string>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function queryOf(query: unknown): { ok: true; query: EvidenceQuery } | { ok: false; reason: string } {
  if (!isObject(query)) return { ok: false, reason: `its query must be an object with file, where, column and aggregate, got ${JSON.stringify(query)}` };
  const { file, where = {}, column, aggregate } = query;
  if (typeof file !== "string" || file === "") return { ok: false, reason: `its query's file must be a CSV path, got ${JSON.stringify(file)}` };
  if (!AGGREGATES.includes(aggregate as Aggregate)) return { ok: false, reason: `its query's aggregate must be one of ${AGGREGATES.join(", ")}, got ${JSON.stringify(aggregate)}` };
  if (column !== undefined && (typeof column !== "string" || column === "")) return { ok: false, reason: `its query's column must be a column name, got ${JSON.stringify(column)}` };
  if (column === undefined && aggregate !== "count") return { ok: false, reason: `its query's aggregate ${aggregate as string} needs a column` };
  if (!isObject(where) || !Object.values(where).every((value) => ["string", "number", "boolean"].includes(typeof value))) {
    return { ok: false, reason: `its query's where must map columns to values, got ${JSON.stringify(where)}` };
  }
  const conditions = Object.fromEntries(Object.entries(where).map(([name, value]) => [name, String(value)]));
  return { ok: true, query: { file, where: conditions, column, aggregate: aggregate as Aggregate } };
}

function cellNumber(cell: string): number | null {
  const trimmed = cell.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function aggregated(aggregate: Aggregate, values: number[]): number {
  switch (aggregate) {
    case "value":
      return values[0]!;
    case "count":
      return values.length;
    case "sum":
      return values.reduce((total, value) => total + value, 0);
    case "mean":
      return values.reduce((total, value) => total + value, 0) / values.length;
    case "min":
      return values.reduce((least, value) => Math.min(least, value), Infinity);
    case "max":
      return values.reduce((most, value) => Math.max(most, value), -Infinity);
  }
}

function answer(id: string, query: EvidenceQuery, table: CsvTable): EvidenceValue {
  const unresolved = (reason: string): UnresolvedEvidence => ({ id, resolved: false, reason });
  const columnIndex = (name: string) => table.header.indexOf(name);
  for (const name of [...Object.keys(query.where), ...(query.column === undefined ? [] : [query.column])]) {
    if (columnIndex(name) < 0) return unresolved(`${query.file} has no column ${JSON.stringify(name)}; its columns are ${table.header.join(", ")}`);
  }
  const conditions = Object.entries(query.where).map(([name, value]) => [columnIndex(name), value] as const);
  const rows = table.rows.filter((row) => conditions.every(([index, value]) => row[index] === value));
  const where = Object.keys(query.where).length === 0 ? "" : ` where ${Object.entries(query.where).map(([name, value]) => `${name} = ${JSON.stringify(value)}`).join(" and ")}`;
  if (query.aggregate === "count") return { id, resolved: true, value: rows.length, rows: rows.length };
  if (query.aggregate === "value" && rows.length !== 1) return unresolved(`the value aggregate needs exactly one row of ${query.file}${where}, but ${rows.length} match`);
  if (rows.length === 0) return unresolved(`no row of ${query.file} matches${where}, so its ${query.aggregate} is undefined`);
  const index = columnIndex(query.column!);
  const values: number[] = [];
  for (const row of rows) {
    const value = cellNumber(row[index]!);
    if (value === null) return unresolved(`the cell ${JSON.stringify(row[index])} in column ${query.column} of ${query.file} is not a number`);
    values.push(value);
  }
  return { id, resolved: true, value: aggregated(query.aggregate, values), rows: rows.length };
}

/** Each evidence entry's value from its query over the data files, in the order given. */
export function resolveEvidence(entries: readonly RegistryEntry[], dataFiles: DataFiles): EvidenceValue[] {
  const tables = new Map<string, ReturnType<typeof readCsv> | null>();
  const tableOf = (file: string) => {
    if (!tables.has(file)) {
      const text = dataFiles.get(file);
      tables.set(file, text === undefined ? null : readCsv(text));
    }
    return tables.get(file)!;
  };
  return entries.map((entry): EvidenceValue => {
    if (entry.query === undefined) return { id: entry.id, resolved: false, reason: "it has no query" };
    const parsed = queryOf(entry.query);
    if (!parsed.ok) return { id: entry.id, resolved: false, reason: parsed.reason };
    const read = tableOf(parsed.query.file);
    if (read === null) return { id: entry.id, resolved: false, reason: `the data file ${parsed.query.file} is missing` };
    if (!read.ok) return { id: entry.id, resolved: false, reason: `the data file ${parsed.query.file} is not valid CSV: ${read.reason}` };
    return answer(entry.id, parsed.query, read.table);
  });
}

// Evidence as a query over the paper's committed data (PAPER_REVIEW.md sections 2 and 10.11): a CSV
// file, the rows whose columns equal the given values, one column and an aggregate over it; or a JSON
// file and a dotted path to one value. An entry may instead be derived from other entries: a ratio, a
// difference, a share or a sum. A value is a number or an ISO date, kept as the text the data writes.
// A query that cannot be answered leaves its evidence unresolved, with the reason.
import { type CsvTable, readCsv } from "./csv.ts";
import { dateInstant } from "./dates.ts";
import { withoutFloatNoise } from "./precision.ts";
import type { RegistryEntry } from "./registry.ts";

export const AGGREGATES = ["value", "count", "sum", "mean", "min", "max", "count_distinct"] as const;
export type Aggregate = (typeof AGGREGATES)[number];
/** How a derived entry combines its parts, in the order `of` lists them: share is the first over the sum of all. */
export const DERIVATIONS = { ratio: { minParts: 2, maxParts: 2 }, difference: { minParts: 2, maxParts: 2 }, share: { minParts: 2, maxParts: Infinity }, sum: { minParts: 2, maxParts: Infinity } } as const;
export type Derivation = keyof typeof DERIVATIONS;
const DERIVATION_NAMES = Object.keys(DERIVATIONS) as Derivation[];

export type CsvQuery = { file: string; where: Record<string, string>; column?: string; aggregate: Aggregate };
export type JsonQuery = { file: string; path: string };
export type EvidenceQuery = CsvQuery | JsonQuery;
/** A number, or an ISO date or date-time as the data writes it. */
export type EvidenceScalar = number | string;
/** `rows` counts the data rows the value rests on: one for a JSON value, the parts' rows for a derived one. */
export type ResolvedEvidence = { id: string; resolved: true; value: EvidenceScalar; rows: number };
export type UnresolvedEvidence = { id: string; resolved: false; reason: string };
export type EvidenceValue = ResolvedEvidence | UnresolvedEvidence;

/** The data files a paper's evidence reads, by the path the registry names, as text. */
export type DataFiles = ReadonlyMap<string, string>;

type Answer = { ok: true; value: EvidenceScalar; rows: number } | { ok: false; reason: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isJsonFile = (file: string) => file.toLowerCase().endsWith(".json");

export function queryOf(query: unknown): { ok: true; query: EvidenceQuery } | { ok: false; reason: string } {
  if (!isObject(query)) return { ok: false, reason: `its query must be an object with file, where, column and aggregate, or file and path, got ${JSON.stringify(query)}` };
  const { file, where = {}, column, aggregate, path } = query;
  if (typeof file !== "string" || file === "") return { ok: false, reason: `its query's file must be a CSV or JSON path, got ${JSON.stringify(file)}` };
  if (path !== undefined) {
    if (typeof path !== "string" || path.split(".").some((segment) => segment === "")) return { ok: false, reason: `its query's path must be dotted keys such as results.recall, got ${JSON.stringify(path)}` };
    const csvFields = ["where", "column", "aggregate"].filter((field) => query[field] !== undefined);
    if (csvFields.length > 0) return { ok: false, reason: `its query reads ${file} by path, which takes no ${csvFields.join(", ")}` };
    return { ok: true, query: { file, path } };
  }
  if (isJsonFile(file)) return { ok: false, reason: `its query names the JSON file ${file}, which is read by a path to one value, not by where, column and aggregate` };
  if (!AGGREGATES.includes(aggregate as Aggregate)) return { ok: false, reason: `its query's aggregate must be one of ${AGGREGATES.join(", ")}, got ${JSON.stringify(aggregate)}` };
  if (column !== undefined && (typeof column !== "string" || column === "")) return { ok: false, reason: `its query's column must be a column name, got ${JSON.stringify(column)}` };
  if (column === undefined && aggregate !== "count") return { ok: false, reason: `its query's aggregate ${aggregate as string} needs a column` };
  if (!isObject(where) || !Object.values(where).every((value) => ["string", "number", "boolean"].includes(typeof value))) {
    return { ok: false, reason: `its query's where must map columns to values, got ${JSON.stringify(where)}` };
  }
  const conditions = Object.fromEntries(Object.entries(where).map(([name, value]) => [name, String(value)]));
  return { ok: true, query: { file, where: conditions, column, aggregate: aggregate as Aggregate } };
}

/** A cell as data: a number, an ISO date as written, null when blank, or other text. */
type Cell = { kind: "number"; value: number } | { kind: "date"; value: string; instant: number } | { kind: "blank" } | { kind: "text"; value: string };

function cellOf(cell: string): Cell {
  const trimmed = cell.trim();
  if (trimmed === "") return { kind: "blank" };
  const number = Number(trimmed);
  if (Number.isFinite(number)) return { kind: "number", value: number };
  const instant = dateInstant(trimmed);
  return instant === null ? { kind: "text", value: trimmed } : { kind: "date", value: trimmed, instant };
}

function distinctKey(cell: Cell): string | null {
  switch (cell.kind) {
    case "blank":
      return null;
    case "number":
      return `number:${cell.value}`;
    case "date":
      return `date:${cell.instant}`;
    case "text":
      return `text:${cell.value}`;
  }
}

function aggregated(aggregate: "sum" | "mean" | "min" | "max", values: number[]): number {
  switch (aggregate) {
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

function answerCsv(query: CsvQuery, table: CsvTable): Answer {
  const unresolved = (reason: string): Answer => ({ ok: false, reason });
  const columnIndex = (name: string) => table.header.indexOf(name);
  for (const name of [...Object.keys(query.where), ...(query.column === undefined ? [] : [query.column])]) {
    if (columnIndex(name) < 0) return unresolved(`${query.file} has no column ${JSON.stringify(name)}; its columns are ${table.header.join(", ")}`);
  }
  const conditions = Object.entries(query.where).map(([name, value]) => [columnIndex(name), value] as const);
  const rows = table.rows.filter((row) => conditions.every(([index, value]) => row[index] === value));
  const where = Object.keys(query.where).length === 0 ? "" : ` where ${Object.entries(query.where).map(([name, value]) => `${name} = ${JSON.stringify(value)}`).join(" and ")}`;
  if (query.aggregate === "count") return { ok: true, value: rows.length, rows: rows.length };
  const index = columnIndex(query.column!);
  const cells = rows.map((row) => ({ text: row[index]!, cell: cellOf(row[index]!) }));
  if (query.aggregate === "count_distinct") return { ok: true, value: new Set(cells.map(({ cell }) => distinctKey(cell)).filter((key) => key !== null)).size, rows: rows.length };
  if (query.aggregate === "value" && rows.length !== 1) return unresolved(`the value aggregate needs exactly one row of ${query.file}${where}, but ${rows.length} match`);
  if (rows.length === 0) return unresolved(`no row of ${query.file} matches${where}, so its ${query.aggregate} is undefined`);
  const takesDates = query.aggregate === "value" || query.aggregate === "min" || query.aggregate === "max";
  const cellText = (text: string) => `the cell ${JSON.stringify(text)} in column ${query.column} of ${query.file}`;
  const notData = cells.find(({ cell }) => cell.kind === "blank" || cell.kind === "text" || (cell.kind === "date" && !takesDates));
  if (notData) {
    if (notData.cell.kind === "date") return unresolved(`${cellText(notData.text)} is a date, and ${query.aggregate} takes numbers`);
    return unresolved(`${cellText(notData.text)} is not a number${takesDates ? " or an ISO date" : ""}`);
  }
  const dates = cells.filter(({ cell }) => cell.kind === "date");
  if (dates.length > 0 && dates.length < cells.length) {
    const number = cells.find(({ cell }) => cell.kind === "number")!;
    return unresolved(`column ${query.column} of ${query.file}${where} mixes the date ${dates[0]!.text.trim()} with the number ${number.text.trim()}, so its ${query.aggregate} is undefined`);
  }
  if (dates.length > 0) {
    const dated = dates.map(({ cell }) => cell as Extract<Cell, { kind: "date" }>);
    const pick = dated.reduce((chosen, cell) => ((query.aggregate === "max" ? cell.instant > chosen.instant : cell.instant < chosen.instant) ? cell : chosen));
    return { ok: true, value: pick.value, rows: rows.length };
  }
  const values = cells.map(({ cell }) => (cell as Extract<Cell, { kind: "number" }>).value);
  return { ok: true, value: query.aggregate === "value" ? values[0]! : aggregated(query.aggregate, values), rows: rows.length };
}

function answerJson(query: JsonQuery, document: unknown): Answer {
  const unresolved = (reason: string): Answer => ({ ok: false, reason: `the path ${query.path} in ${query.file} ${reason}` });
  let node = document;
  const segments = query.path.split(".");
  for (const [depth, segment] of segments.entries()) {
    const reached = depth === 0 ? "the top level" : segments.slice(0, depth).join(".");
    const next = Array.isArray(node) ? (/^\d+$/.test(segment) ? node[Number(segment)] : undefined) : isObject(node) && Object.hasOwn(node, segment) ? node[segment] : undefined;
    if (next === undefined) return unresolved(`resolves to nothing: ${reached} has no ${Array.isArray(node) ? "item" : "key"} ${JSON.stringify(segment)}`);
    node = next;
  }
  if (node === null) return unresolved("resolves to nothing: its value is null");
  if (typeof node === "number") return { ok: true, value: node, rows: 1 };
  if (typeof node === "string" && dateInstant(node) !== null) return { ok: true, value: node.trim(), rows: 1 };
  if (typeof node === "object") return unresolved(`resolves to ${Array.isArray(node) ? "a list" : "an object"}, not to one number or ISO date`);
  return unresolved(`resolves to ${JSON.stringify(node)}, which is not a number or an ISO date`);
}

type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

function parseJson(text: string): Parsed<unknown> {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    return { ok: false, reason: (error as Error).message };
  }
}

type Derive = { op: Derivation; of: string[] };

function deriveOf(derive: unknown, ids: ReadonlySet<string>): Parsed<Derive> {
  const invalid = (reason: string): Parsed<Derive> => ({ ok: false, reason });
  if (!isObject(derive)) return invalid(`its derive must be an object with op and of, got ${JSON.stringify(derive)}`);
  const { op, of } = derive;
  if (typeof op !== "string" || !DERIVATION_NAMES.includes(op as Derivation)) return invalid(`its derive's op must be one of ${DERIVATION_NAMES.join(", ")}, got ${JSON.stringify(op)}`);
  if (!Array.isArray(of) || !of.every((id) => typeof id === "string" && id !== "")) return invalid(`its derive's of must be a list of evidence ids, got ${JSON.stringify(of)}`);
  const { minParts, maxParts } = DERIVATIONS[op as Derivation];
  if (of.length < minParts || of.length > maxParts) return invalid(`${op} takes ${minParts === maxParts ? `exactly ${minParts}` : `at least ${minParts}`} evidence ids, got ${of.length}`);
  const unknown = of.filter((id) => !ids.has(id));
  if (unknown.length > 0) return invalid(`its derive names ${unknown.join(", ")}, which ${unknown.length === 1 ? "is" : "are"} no evidence entry of the registry`);
  return { ok: true, value: { op: op as Derivation, of: [...of] } };
}

function derived(id: string, derive: Derive, parts: readonly EvidenceValue[]): EvidenceValue {
  const unresolved = (reason: string): UnresolvedEvidence => ({ id, resolved: false, reason });
  const pending = parts.find((part) => !part.resolved);
  if (pending) return unresolved(`its part ${pending.id} is unresolved`);
  const resolved = parts as ResolvedEvidence[];
  const notNumber = resolved.find((part) => typeof part.value !== "number");
  if (notNumber) return unresolved(`its part ${notNumber.id} is ${JSON.stringify(notNumber.value)}, not a number, and ${derive.op} takes numbers`);
  const values = resolved.map((part) => part.value as number);
  const total = values.reduce((sum, value) => sum + value, 0);
  const rows = resolved.reduce((sum, part) => sum + part.rows, 0);
  const divide = (divisor: number, what: string): EvidenceValue => (divisor === 0 ? unresolved(`${what} is 0, so its ${derive.op} is undefined`) : { id, resolved: true, value: withoutFloatNoise(values[0]! / divisor), rows });
  switch (derive.op) {
    case "ratio":
      return divide(values[1]!, `its divisor ${derive.of[1]}`);
    case "share":
      return divide(total, `the sum of ${derive.of.join(", ")}`);
    case "difference":
      return { id, resolved: true, value: withoutFloatNoise(values[0]! - values[1]!), rows };
    case "sum":
      return { id, resolved: true, value: withoutFloatNoise(total), rows };
  }
}

/** The derived entries that reach themselves through `of`, each with the members of its cycle. */
function derivationCycles(derives: ReadonlyMap<string, Derive>): Map<string, string[]> {
  const reach = new Map<string, Set<string>>();
  for (const start of derives.keys()) {
    const seen = new Set<string>();
    const pending = [...derives.get(start)!.of];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      pending.push(...(derives.get(next)?.of ?? []));
    }
    reach.set(start, seen);
  }
  const cycles = new Map<string, string[]>();
  for (const [id, reached] of reach) {
    if (reached.has(id)) cycles.set(id, [...reached].filter((other) => reach.get(other)?.has(id)).sort());
  }
  return cycles;
}

/** Each evidence entry's value, from its query over the data files or derived from other entries, in the order given. */
export function resolveEvidence(entries: readonly RegistryEntry[], dataFiles: DataFiles): EvidenceValue[] {
  const parsedFiles = new Map<string, Parsed<CsvTable> | Parsed<unknown> | null>();
  const fileOf = (file: string, json: boolean) => {
    if (!parsedFiles.has(file)) {
      const text = dataFiles.get(file);
      if (text === undefined) parsedFiles.set(file, null);
      else if (json) parsedFiles.set(file, parseJson(text));
      else {
        const read = readCsv(text);
        parsedFiles.set(file, read.ok ? { ok: true, value: read.table } : read);
      }
    }
    return parsedFiles.get(file)!;
  };
  const queried = (entry: RegistryEntry): EvidenceValue => {
    const unresolved = (reason: string): UnresolvedEvidence => ({ id: entry.id, resolved: false, reason });
    if (entry.query === undefined) return unresolved("it has no query");
    const parsed = queryOf(entry.query);
    if (!parsed.ok) return unresolved(parsed.reason);
    const query = parsed.query;
    const json = "path" in query;
    const read = fileOf(query.file, json);
    if (read === null) return unresolved(`the data file ${query.file} is missing`);
    if (!read.ok) return unresolved(`the data file ${query.file} is not valid ${json ? "JSON" : "CSV"}: ${read.reason}`);
    const answer = json ? answerJson(query, read.value) : answerCsv(query, read.value as CsvTable);
    return answer.ok ? { id: entry.id, resolved: true, value: answer.value, rows: answer.rows } : unresolved(answer.reason);
  };

  const ids = new Set(entries.map((entry) => entry.id));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const derives = new Map<string, Derive>();
  const values = new Map<string, EvidenceValue>();
  for (const entry of entries) {
    if (entry.derive === undefined) continue;
    if (entry.query !== undefined) {
      values.set(entry.id, { id: entry.id, resolved: false, reason: "it has both a query and a derive; give one" });
      continue;
    }
    const derive = deriveOf(entry.derive, ids);
    if (derive.ok) derives.set(entry.id, derive.value);
    else values.set(entry.id, { id: entry.id, resolved: false, reason: derive.reason });
  }
  for (const [id, members] of derivationCycles(derives)) {
    values.set(id, { id, resolved: false, reason: `its derivation is on a cycle through ${members.join(", ")}` });
  }
  const valueOf = (id: string): EvidenceValue => {
    const known = values.get(id);
    if (known) return known;
    const derive = derives.get(id);
    const value = derive === undefined ? queried(byId.get(id)!) : derived(id, derive, derive.of.map(valueOf));
    values.set(id, value);
    return value;
  };
  return entries.map((entry) => valueOf(entry.id));
}

// A superlative or universal claim covers every group the data holds (PAPER_REVIEW.md section 10.3):
// a predicate with `over` is decided once per distinct value of a CSV column, each operand's query
// narrowed to that group, and holds only when it holds in every group. A group where an operand has
// no rows leaves the claim untested, naming the group.
import { readCsv } from "./csv.ts";
import { type DataFiles, type EvidenceScalar, type ResolvedEvidence, resolveEvidence } from "./evidence.ts";
import { compareText } from "./findings.ts";
import { evaluatePredicate, operandTypeError, type Predicate } from "./predicate.ts";
import type { RegistryEntry } from "./registry.ts";

export type GroupedVerdict = { verdict: "supported" | "refuted" | "untested"; reasons: string[] };

type GroupOutcome = { group: string; holds: boolean; detail: string } | { group: string; untested: string };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The operands and every entry their derivations rest on, in the registry's order. */
function operandClosure(operands: readonly string[], entries: readonly RegistryEntry[]): RegistryEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const reached = new Set<string>();
  const pending = [...operands];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (reached.has(next)) continue;
    reached.add(next);
    const derive = byId.get(next)?.derive;
    if (isObject(derive) && Array.isArray(derive.of)) pending.push(...derive.of.filter((part): part is string => typeof part === "string"));
  }
  return entries.filter((entry) => reached.has(entry.id));
}

/** The groups of `over`: the distinct non-blank values of its column in the rows of its file that match its where, sorted. */
function groupsOf(over: NonNullable<Predicate["over"]>, file: string, dataFiles: DataFiles): { ok: true; groups: string[] } | { ok: false; reason: string } {
  const text = dataFiles.get(file);
  if (text === undefined) return { ok: false, reason: `the data file ${file} that over reads is missing` };
  const read = readCsv(text);
  if (!read.ok) return { ok: false, reason: `the data file ${file} that over reads is not valid CSV: ${read.reason}` };
  const { header, rows } = read.table;
  const missing = [over.column, ...Object.keys(over.where)].find((name) => !header.includes(name));
  if (missing !== undefined) return { ok: false, reason: `${file} has no column ${JSON.stringify(missing)}; its columns are ${header.join(", ")}` };
  const conditions = Object.entries(over.where).map(([name, value]) => [header.indexOf(name), value] as const);
  const column = header.indexOf(over.column);
  const groups = [...new Set(rows.filter((row) => conditions.every(([index, value]) => row[index] === value)).map((row) => row[column]!).filter((value) => value.trim() !== ""))].sort(compareText);
  if (groups.length === 0) return { ok: false, reason: `no row of ${file} that over selects holds a value of column ${over.column}` };
  return { ok: true, groups };
}

/** Why the operands cannot be narrowed to a group: an over with no file whose subject reads no CSV file, a JSON query, or a query that already filters the column. */
function groupingError(over: NonNullable<Predicate["over"]>, subject: string, closure: readonly RegistryEntry[]): { file: string } | { reason: string } {
  for (const entry of closure) {
    if (!isObject(entry.query)) continue;
    const { file, path, where } = entry.query;
    if (path !== undefined || (typeof file === "string" && file.toLowerCase().endsWith(".json"))) return { reason: `over groups the rows of a CSV file, but the evidence ${entry.id} reads the JSON file ${String(file)}` };
    if (isObject(where) && Object.hasOwn(where, over.column)) return { reason: `the evidence ${entry.id} already filters column ${over.column}, which over groups by` };
  }
  if (over.file !== undefined) return { file: over.file };
  const query = closure.find((entry) => entry.id === subject)?.query;
  if (isObject(query) && typeof query.file === "string") return { file: query.file };
  return { reason: `over names no file, and the subject ${subject} reads no CSV file to take it from: give over a file` };
}

function decideGroup(group: string, column: string, inner: Predicate, closure: readonly RegistryEntry[], dataFiles: DataFiles, precision: number | null): GroupOutcome {
  const narrowed = closure.map((entry) => (isObject(entry.query) ? { ...entry, query: { ...entry.query, where: { ...(isObject(entry.query.where) ? entry.query.where : {}), [column]: group } } } : entry));
  const values = new Map(resolveEvidence(narrowed, dataFiles).map((value) => [value.id, value]));
  const queried = new Set(closure.filter((entry) => entry.query !== undefined).map((entry) => entry.id));
  for (const id of inner.operands) {
    const value = values.get(id)!;
    if (!value.resolved) return { group, untested: `the evidence ${id} is unresolved: ${value.reason}` };
    if (queried.has(id) && value.rows === 0) return { group, untested: `the evidence ${id} has no rows` };
  }
  const operandValues: EvidenceScalar[] = inner.operands.map((id) => (values.get(id) as ResolvedEvidence).value);
  const typeError = operandTypeError(inner, operandValues);
  if (typeError !== null) return { group, untested: typeError };
  return { group, ...evaluatePredicate(inner, operandValues, precision) };
}

function ungrouped(predicate: Predicate): Predicate {
  const copy = { ...predicate };
  delete copy.over;
  return copy;
}

/**
 * Decides a predicate with `over` in each group of its column: for_all's inner predicate, or lowest_of and
 * highest_of themselves. Refuted, naming each group where it fails, when one fails; else untested,
 * naming each group that cannot be decided, when one cannot; else supported, naming the groups.
 */
export function evaluateOverGroups(predicate: Predicate, evidence: readonly RegistryEntry[], dataFiles: DataFiles, precision: number | null): GroupedVerdict {
  const over = predicate.over!;
  const inner: Predicate = predicate.op === "for_all" ? predicate.predicate! : ungrouped(predicate);
  const closure = operandClosure(inner.operands, evidence);
  const source = groupingError(over, inner.operands[0]!, closure);
  if ("reason" in source) return { verdict: "untested", reasons: [source.reason] };
  const found = groupsOf(over, source.file, dataFiles);
  if (!found.ok) return { verdict: "untested", reasons: [found.reason] };
  const outcomes = found.groups.map((group) => decideGroup(group, over.column, inner, closure, dataFiles, precision));
  const named = (group: string) => `${over.column} = ${group}`;
  const failing = outcomes.filter((outcome): outcome is Extract<GroupOutcome, { holds: boolean }> => "holds" in outcome && !outcome.holds);
  const undecided = outcomes.filter((outcome): outcome is Extract<GroupOutcome, { untested: string }> => "untested" in outcome);
  const of = `of ${found.groups.length} group${found.groups.length === 1 ? "" : "s"} of ${over.column}`;
  if (failing.length > 0) {
    return { verdict: "refuted", reasons: [`${inner.op} fails in ${failing.length} ${of}: ${failing.map((outcome) => outcome.group).join(", ")}`, ...failing.map((outcome) => `${named(outcome.group)}: ${outcome.detail}`)] };
  }
  if (undecided.length > 0) return { verdict: "untested", reasons: undecided.map((outcome) => `${named(outcome.group)} cannot be decided: ${outcome.untested}`) };
  return { verdict: "supported", reasons: [`${inner.op} holds in every group of ${over.column}: ${found.groups.join(", ")}`] };
}

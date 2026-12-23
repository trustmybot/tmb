// A comparison differs only in the factor it names (PAPER_REVIEW.md section 10.1). The registry declares
// the study's design once in norms.factors: a CSV file, its column naming a condition and its factor
// columns. A claim comparing operands has each operand's condition read from its query's where (or, for
// a derived entry, from its parts when they agree), the condition's factor values read from that file,
// and every factor whose value differs between the operands and that its varies does not name reported.
// Each such factor blocks the claim's acceptance like an open defeater until controlledBy answers it.
import { readCsv } from "./csv.ts";
import type { DataFiles } from "./evidence.ts";
import { compareText } from "./findings.ts";
import type { ClaimRegistry, RegistryEntry } from "./registry.ts";
import type { Factors } from "./settings.ts";

/** The operators that compare their operands with each other, so their conditions must differ only in what the claim names. */
export const COMPARISON_OPERATORS: ReadonlySet<string> = new Set(["less_than", "greater_than", "lowest_of", "highest_of", "equals", "changes_by_at_most", "before", "after"]);

/** A factor whose value differs between a comparison's operands: each operand with its condition and that condition's value. */
export type FactorDifference = { factor: string; values: { operand: string; condition: string; value: string }[] };
/** A comparison claim's factors that differ between its operands outside its varies, in factor column order. */
export type ComparisonCheck = { claim: string; uncontrolled: FactorDifference[] };
/** Why a comparison claim cannot be checked against the factors file. */
export type ComparisonDefect = { claim: string; detail: string };
export type ComparisonReview = { checks: ComparisonCheck[]; defects: ComparisonDefect[] };

/** The id an uncontrolled factor carries as the defeater it acts as on its claim. */
export const uncontrolledFactorId = (factor: string) => `uncontrolled_comparison.${factor}`;

/** The evidence ids a comparison claim compares, or null when the claim compares no two queries. */
export function comparedOperands(claim: RegistryEntry): string[] | null {
  const predicate = claim.predicate as { op?: unknown; operands?: unknown } | undefined;
  if (typeof predicate?.op !== "string" || !COMPARISON_OPERATORS.has(predicate.op) || !Array.isArray(predicate.operands)) return null;
  const operands = predicate.operands.filter((operand): operand is string => typeof operand === "string");
  return operands.length >= 2 ? operands : null;
}

const describeValues = (difference: FactorDifference) => difference.values.map((held) => `${held.operand} = ${held.value}`).join(", ");

/** The differing factors in words, such as "clinic (low = north, high = south)". */
export function describeDifferences(differences: readonly FactorDifference[]): string {
  return differences.map((difference) => `${difference.factor} (${describeValues(difference)})`).join(", ");
}

type Condition = { ok: true; condition: string } | { ok: false; reason: string };

function conditionReader(evidence: readonly RegistryEntry[], key: string): (id: string) => Condition {
  const byId = new Map(evidence.map((entry) => [entry.id, entry]));
  const resolving = new Set<string>();
  const conditionOf = (id: string): Condition => {
    const entry = byId.get(id);
    if (entry === undefined) return { ok: false, reason: `${id} is no evidence entry of the registry` };
    const derive = entry.derive as { of?: unknown } | undefined;
    if (derive !== undefined) {
      const parts = Array.isArray(derive.of) ? derive.of.filter((part): part is string => typeof part === "string") : [];
      if (parts.length === 0 || resolving.has(id)) return { ok: false, reason: `the derived evidence ${id} has no parts to read a condition from` };
      resolving.add(id);
      const held = parts.map(conditionOf);
      resolving.delete(id);
      const failed = held.find((condition) => !condition.ok);
      if (failed !== undefined) return failed;
      const conditions = [...new Set(held.map((condition) => (condition as { condition: string }).condition))];
      if (conditions.length > 1) return { ok: false, reason: `the parts of the derived evidence ${id} are of the conditions ${conditions.join(", ")}, not one` };
      return { ok: true, condition: conditions[0]! };
    }
    const where = (entry.query as { where?: unknown } | undefined)?.where;
    const value = typeof where === "object" && where !== null ? (where as Record<string, unknown>)[key] : undefined;
    if (!["string", "number", "boolean"].includes(typeof value)) return { ok: false, reason: `the evidence ${id}'s query gives no value for the key column ${key} in its where` };
    return { ok: true, condition: String(value) };
  };
  return conditionOf;
}

type FactorTable = { ok: true; valuesOf: (condition: string) => { ok: true; values: Map<string, string> } | { ok: false; reason: string } } | { ok: false; reason: string };

function factorTable(factors: Factors, dataFiles: DataFiles): FactorTable {
  const text = dataFiles.get(factors.file);
  if (text === undefined) return { ok: false, reason: `the factors file ${factors.file} is missing` };
  const read = readCsv(text);
  if (!read.ok) return { ok: false, reason: `the factors file ${factors.file} is not valid CSV: ${read.reason}` };
  const { header, rows } = read.table;
  const absent = [factors.key, ...factors.columns].filter((column) => !header.includes(column));
  if (absent.length > 0) return { ok: false, reason: `the factors file ${factors.file} has no column ${absent.join(", ")}; its columns are ${header.join(", ")}` };
  const keyAt = header.indexOf(factors.key);
  return {
    ok: true,
    valuesOf: (condition) => {
      const matching = rows.filter((row) => row[keyAt] === condition);
      if (matching.length === 0) return { ok: false, reason: `the condition ${condition} is not in the factors file ${factors.file}'s column ${factors.key}` };
      const values = new Map<string, string>();
      for (const column of factors.columns) {
        const at = header.indexOf(column);
        const distinct = [...new Set(matching.map((row) => row[at]!.trim()))];
        if (distinct.length > 1) return { ok: false, reason: `the condition ${condition} has the values ${distinct.join(", ")} of ${column} in the factors file ${factors.file}, not one` };
        values.set(column, distinct[0]!);
      }
      return { ok: true, values };
    },
  };
}

/**
 * Each comparison claim's factors that differ between its operands' conditions and that its varies does not
 * name, and the comparison claims that cannot be checked, with why. Empty when the registry declares no factors.
 */
export function checkComparisons(registry: ClaimRegistry, dataFiles: DataFiles): ComparisonReview {
  const factors = registry.norms.factors;
  const review: ComparisonReview = { checks: [], defects: [] };
  if (factors === null) return review;
  const comparisons = registry.claims.flatMap((claim) => {
    const operands = comparedOperands(claim);
    return operands === null ? [] : [{ claim, operands }];
  });
  if (comparisons.length === 0) return review;
  const table = factorTable(factors, dataFiles);
  const conditionOf = conditionReader(registry.evidence, factors.key);
  for (const { claim, operands } of comparisons) {
    const defect = (reason: string) => review.defects.push({ claim: claim.id, detail: `the comparison claim ${claim.id} cannot be checked against norms.factors: ${reason}` });
    if (!table.ok) {
      defect(table.reason);
      continue;
    }
    const conditions = operands.map((operand) => ({ operand, held: conditionOf(operand) }));
    const unread = conditions.find(({ held }) => !held.ok);
    if (unread !== undefined) {
      defect((unread.held as { reason: string }).reason);
      continue;
    }
    const read = conditions.map(({ operand, held }) => {
      const condition = (held as { condition: string }).condition;
      return { operand, condition, values: table.valuesOf(condition) };
    });
    const missing = read.find(({ values }) => !values.ok);
    if (missing !== undefined) {
      defect(`the operand ${missing.operand}: ${(missing.values as { reason: string }).reason}`);
      continue;
    }
    const varies = new Set(Array.isArray(claim.varies) ? claim.varies : []);
    const uncontrolled = factors.columns
      .filter((factor) => !varies.has(factor))
      .map((factor) => ({ factor, values: read.map(({ operand, condition, values }) => ({ operand, condition, value: (values as { values: Map<string, string> }).values.get(factor)! })) }))
      .filter((difference) => new Set(difference.values.map((held) => held.value)).size > 1);
    review.checks.push({ claim: claim.id, uncontrolled });
  }
  review.checks.sort((a, b) => compareText(a.claim, b.claim));
  review.defects.sort((a, b) => compareText(a.claim, b.claim));
  return review;
}

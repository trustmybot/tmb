// The claim language (PAPER_REVIEW.md section 5): a claim's predicate is an operator over evidence
// operands, with the bounds its operator needs. The data is finite, so evaluating a predicate on the
// evidence values decides it. A threshold is written once by a person with its reason; code applies it.
// An operand is a number or an ISO date (section 10.8); a date counts days where a number counts units.
import { dateInstant, wholeDaysBetween } from "./dates.ts";
import type { EvidenceScalar } from "./evidence.ts";
import { roundedAt, withoutFloatNoise } from "./precision.ts";

export const OPERATORS = {
  equals: { minOperands: 2, maxOperands: 2 },
  less_than: { minOperands: 2, maxOperands: 2 },
  greater_than: { minOperands: 2, maxOperands: 2 },
  lowest_of: { minOperands: 2, maxOperands: Infinity },
  highest_of: { minOperands: 2, maxOperands: Infinity },
  within: { minOperands: 1, maxOperands: 1 },
  changes_by_at_most: { minOperands: 2, maxOperands: 2 },
  before: { minOperands: 2, maxOperands: 2 },
  after: { minOperands: 2, maxOperands: 2 },
} as const;
export type Operator = keyof typeof OPERATORS;
export const OPERATOR_NAMES = Object.keys(OPERATORS) as Operator[];

/** A claim's predicate; lowest_of and highest_of take the subject first and the operands it is compared with after it. */
export type Predicate = {
  op: Operator;
  operands: string[];
  tolerance?: number;
  lower?: number;
  upper?: number;
  threshold?: number;
  reason?: string;
};

export type PredicateRead = { ok: true; predicate: Predicate } | { ok: false; type: "invalid_predicate" | "threshold_without_reason"; reason: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Reads a claim's predicate field, checking its operator, its operands against the evidence ids and its bounds. */
export function readPredicate(value: unknown, evidenceIds: ReadonlySet<string>): PredicateRead {
  const invalid = (reason: string): PredicateRead => ({ ok: false, type: "invalid_predicate", reason });
  if (!isObject(value)) return invalid(`the predicate must be an object with op and operands, got ${JSON.stringify(value)}`);
  const { op, operands, tolerance, lower, upper, threshold, reason } = value;
  if (typeof op !== "string" || !(op in OPERATORS)) return invalid(`the predicate's op must be one of ${OPERATOR_NAMES.join(", ")}, got ${JSON.stringify(op)}`);
  const operator = op as Operator;
  if (!Array.isArray(operands) || !operands.every((operand) => typeof operand === "string")) return invalid(`the predicate's operands must be a list of evidence ids, got ${JSON.stringify(operands)}`);
  const { minOperands, maxOperands } = OPERATORS[operator];
  if (operands.length < minOperands || operands.length > maxOperands) {
    const arity = minOperands === maxOperands ? `exactly ${minOperands}` : `at least ${minOperands}`;
    return invalid(`${operator} takes ${arity} operand${minOperands === 1 ? "" : "s"}, got ${operands.length}`);
  }
  if (new Set(operands).size !== operands.length) return invalid(`the predicate names an operand more than once: ${operands.join(", ")}`);
  const unknown = operands.filter((operand) => !evidenceIds.has(operand));
  if (unknown.length > 0) return invalid(`the operands ${unknown.join(", ")} name no evidence entry of the registry`);
  const predicate: Predicate = { op: operator, operands: [...operands] };
  if (operator === "equals" && tolerance !== undefined) {
    if (!isNumber(tolerance) || tolerance < 0) return invalid(`equals takes a tolerance of zero or more, got ${JSON.stringify(tolerance)}`);
    predicate.tolerance = tolerance;
  }
  if (operator === "within") {
    if (!isNumber(lower) || !isNumber(upper) || lower > upper) return invalid(`within takes a lower and an upper bound, lower no more than upper, got ${JSON.stringify(lower)} and ${JSON.stringify(upper)}`);
    predicate.lower = lower;
    predicate.upper = upper;
  }
  if (operator === "changes_by_at_most") {
    if (!isNumber(threshold) || threshold < 0) return invalid(`changes_by_at_most takes a threshold of zero or more, got ${JSON.stringify(threshold)}`);
    if (typeof reason !== "string" || reason.trim() === "") {
      return { ok: false, type: "threshold_without_reason", reason: `the threshold ${threshold} has no written reason: a person writes why it counts as little change, once, in the registry` };
    }
    predicate.threshold = threshold;
    predicate.reason = reason;
  }
  return { ok: true, predicate };
}

/** The operators that take dates: before and after take only dates; equals and changes_by_at_most take two of one kind. */
const DATE_OPERATORS: ReadonlySet<Operator> = new Set(["before", "after", "equals", "changes_by_at_most"]);
const ONLY_DATES: ReadonlySet<Operator> = new Set(["before", "after"]);

/** Why the predicate cannot be decided on these values, a date where it takes a number or the reverse; null when it can. */
export function operandTypeError(predicate: Predicate, values: readonly EvidenceScalar[]): string | null {
  const named = predicate.operands.map((id, index) => ({ id, value: values[index]! }));
  const shown = ({ id, value }: { id: string; value: EvidenceScalar }) => `${id} = ${value}`;
  const date = named.find(({ value }) => typeof value === "string");
  const number = named.find(({ value }) => typeof value === "number");
  if (ONLY_DATES.has(predicate.op)) return number ? `${predicate.op} compares two dates, but ${shown(number)} is a number` : null;
  if (!date) return null;
  if (!DATE_OPERATORS.has(predicate.op)) return `${predicate.op} compares numbers, but ${shown(date)} is a date: before, after, equals and changes_by_at_most take dates`;
  return number ? `${predicate.op} mixes the date ${shown(date)} with the number ${shown(number)}` : null;
}

/**
 * Whether the predicate holds on its operands' values, with why. `precision` is the decimal places an
 * equals with no tolerance compares at, the precision its sentence is written to; null compares exactly.
 * Dates are compared by instant, and a tolerance or a threshold on dates counts whole days; call
 * operandTypeError first, since a predicate mixing dates and numbers has no answer.
 */
export function evaluatePredicate(predicate: Predicate, values: readonly EvidenceScalar[], precision: number | null): { holds: boolean; detail: string } {
  if (values.some((value) => typeof value === "string")) return evaluateOnDates(predicate, values as readonly string[]);
  return evaluateOnNumbers(predicate, values as readonly number[], precision);
}

function evaluateOnDates(predicate: Predicate, values: readonly string[]): { holds: boolean; detail: string } {
  const [first, second] = [values[0]!, values[1]!];
  const [at, bt] = [dateInstant(first)!, dateInstant(second)!];
  const [a, b] = predicate.operands;
  const days = wholeDaysBetween(at, bt);
  switch (predicate.op) {
    case "before":
    case "after": {
      const holds = predicate.op === "before" ? at < bt : at > bt;
      return { holds, detail: `${a} = ${first} is ${holds ? "" : "not "}${predicate.op} ${b} = ${second}` };
    }
    case "equals": {
      if (predicate.tolerance !== undefined) {
        const holds = days <= predicate.tolerance;
        return { holds, detail: `${a} = ${first} and ${b} = ${second} are ${days} whole days apart, ${holds ? "within" : "beyond"} the tolerance ${predicate.tolerance}` };
      }
      const holds = at === bt;
      return { holds, detail: `${a} = ${first} and ${b} = ${second} are ${holds ? "" : "not "}the same instant` };
    }
    case "changes_by_at_most": {
      const holds = days <= predicate.threshold!;
      return { holds, detail: `${a} = ${first} to ${b} = ${second} changes by ${days} whole days, ${holds ? "at most" : "more than"} the threshold ${predicate.threshold}` };
    }
    default:
      throw new Error(`${predicate.op} does not take dates: check operandTypeError first`);
  }
}

function evaluateOnNumbers(predicate: Predicate, values: readonly number[], precision: number | null): { holds: boolean; detail: string } {
  const [first, second] = [values[0]!, values[1]!];
  const [a, b] = predicate.operands;
  switch (predicate.op) {
    case "equals": {
      if (predicate.tolerance !== undefined) {
        const difference = withoutFloatNoise(Math.abs(first - second));
        const holds = difference <= predicate.tolerance;
        return { holds, detail: `${a} = ${first} and ${b} = ${second} differ by ${difference}, ${holds ? "within" : "beyond"} the tolerance ${predicate.tolerance}` };
      }
      const holds = precision === null ? first === second : roundedAt(first, precision) === roundedAt(second, precision);
      const at = precision === null ? "exactly" : `at ${precision} decimal places`;
      return { holds, detail: `${a} = ${first} and ${b} = ${second} are ${holds ? "" : "not "}equal ${at}` };
    }
    case "less_than":
    case "greater_than": {
      const holds = predicate.op === "less_than" ? first < second : first > second;
      return { holds, detail: `${a} = ${first} is ${holds ? "" : "not "}${predicate.op === "less_than" ? "less" : "greater"} than ${b} = ${second}` };
    }
    case "lowest_of":
    case "highest_of": {
      const beats = predicate.op === "lowest_of" ? (other: number) => first < other : (other: number) => first > other;
      const others = predicate.operands.slice(1).map((id, index) => ({ id, value: values[index + 1]! }));
      const failing = others.filter((other) => !beats(other.value));
      const word = predicate.op === "lowest_of" ? "lowest" : "highest";
      if (failing.length === 0) return { holds: true, detail: `${a} = ${first} is the ${word} of ${predicate.operands.join(", ")}` };
      return { holds: false, detail: `${a} = ${first} is not the ${word}: ${failing.map((other) => `${other.id} = ${other.value}`).join(", ")}` };
    }
    case "within": {
      const holds = predicate.lower! <= first && first <= predicate.upper!;
      return { holds, detail: `${a} = ${first} is ${holds ? "" : "not "}within [${predicate.lower}, ${predicate.upper}]` };
    }
    case "changes_by_at_most": {
      const change = withoutFloatNoise(Math.abs(second - first));
      const holds = change <= predicate.threshold!;
      return { holds, detail: `${a} = ${first} to ${b} = ${second} changes by ${change}, ${holds ? "at most" : "more than"} the threshold ${predicate.threshold}` };
    }
    case "before":
    case "after":
      throw new Error(`${predicate.op} takes dates: check operandTypeError first`);
  }
}

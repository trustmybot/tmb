// The claim language (PAPER_REVIEW.md section 5): a claim's predicate is an operator over evidence
// operands, with the bounds its operator needs. The data is finite, so evaluating a predicate on the
// evidence values decides it. A threshold is written once by a person with its reason; code applies it.
import { roundedAt, withoutFloatNoise } from "./precision.ts";

export const OPERATORS = {
  equals: { minOperands: 2, maxOperands: 2 },
  less_than: { minOperands: 2, maxOperands: 2 },
  greater_than: { minOperands: 2, maxOperands: 2 },
  lowest_of: { minOperands: 2, maxOperands: Infinity },
  highest_of: { minOperands: 2, maxOperands: Infinity },
  within: { minOperands: 1, maxOperands: 1 },
  changes_by_at_most: { minOperands: 2, maxOperands: 2 },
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

/**
 * Whether the predicate holds on its operands' values, with why. `precision` is the decimal places an
 * equals with no tolerance compares at, the precision its sentence is written to; null compares exactly.
 */
export function evaluatePredicate(predicate: Predicate, values: readonly number[], precision: number | null): { holds: boolean; detail: string } {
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
  }
}

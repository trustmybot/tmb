// The claim language (PAPER_REVIEW.md section 5): a claim's predicate is an operator over evidence
// operands, with the bounds its operator needs. The data is finite, so evaluating a predicate on the
// evidence values decides it. A threshold is written once by a person with its reason; code applies it.
// An operand is a number or an ISO date (section 10.8); a date counts days where a number counts units.
// equivalent_within holds an interval inside a margin (section 10.2); `over` decides a superlative or
// for_all's inner predicate in each group of a CSV column (section 10.3), which groups.ts evaluates.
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
  equivalent_within: { minOperands: 2, maxOperands: 2 },
  for_all: { minOperands: 0, maxOperands: 0 },
} as const;
export type Operator = keyof typeof OPERATORS;
export const OPERATOR_NAMES = Object.keys(OPERATORS) as Operator[];

/** The groups a predicate is decided in: each distinct value of `column` in the rows of a CSV file that match `where`. */
export type Over = { column: string; file?: string; where: Record<string, string> };
/** Whether a value equal to the subject's lets lowest_of and highest_of hold. */
export const TIES = ["fail", "allow"] as const;
export type Ties = (typeof TIES)[number];

/**
 * A claim's predicate; lowest_of and highest_of take the subject first and the operands it is compared
 * with after it. for_all holds its inner `predicate` and takes that predicate's operands as its own.
 */
export type Predicate = {
  op: Operator;
  operands: string[];
  tolerance?: number;
  lower?: number;
  upper?: number;
  threshold?: number;
  margin?: number;
  reason?: string;
  ties?: Ties;
  over?: Over;
  predicate?: Predicate;
};



export type PredicateRead = { ok: true; predicate: Predicate } | { ok: false; type: "invalid_predicate" | "threshold_without_reason"; reason: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const GROUPED: ReadonlySet<Operator> = new Set(["lowest_of", "highest_of", "for_all"]);
const TIED: ReadonlySet<Operator> = new Set(["lowest_of", "highest_of"]);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function readOver(value: unknown): { ok: true; over: Over } | { ok: false; reason: string } {
  const shape = `over must be an object with a column, and optionally a CSV file and a where mapping columns to values, got ${JSON.stringify(value)}`;
  if (!isObject(value) || !isText(value.column)) return { ok: false, reason: shape };
  const { column, file, where = {} } = value;
  if (file !== undefined && !isText(file)) return { ok: false, reason: shape };
  if (typeof file === "string" && !file.toLowerCase().endsWith(".csv")) return { ok: false, reason: `over reads CSV files only, got ${JSON.stringify(file)}` };
  if (!isObject(where) || !Object.values(where).every((held) => ["string", "number", "boolean"].includes(typeof held))) return { ok: false, reason: shape };
  return { ok: true, over: { column, ...(typeof file === "string" ? { file } : {}), where: Object.fromEntries(Object.entries(where).map(([name, held]) => [name, String(held)])) } };
}

function readForAll(value: Record<string, unknown>, evidenceIds: ReadonlySet<string>): PredicateRead {
  const invalid = (reason: string): PredicateRead => ({ ok: false, type: "invalid_predicate", reason });
  if (value.operands !== undefined) return invalid("for_all takes no operands of its own: its inner predicate names them");
  if (value.over === undefined) return invalid("for_all takes over, the column whose groups its inner predicate must hold in");
  const over = readOver(value.over);
  if (!over.ok) return invalid(over.reason);
  const inner = value.predicate;
  if (isObject(inner) && inner.op === "for_all") return invalid("the inner predicate of for_all cannot be another for_all");
  if (isObject(inner) && inner.over !== undefined) return invalid("the inner predicate of for_all takes no over of its own: for_all's over gives the groups");
  const read = readPredicate(inner, evidenceIds);
  if (!read.ok) return { ...read, reason: `the inner predicate of for_all: ${read.reason}` };
  return { ok: true, predicate: { op: "for_all", operands: [...read.predicate.operands], over: over.over, predicate: read.predicate } };
}

/**
 * The operators a predicate states, for the word table: its own, its inner predicate's, and for_all when
 * it is decided over groups or is a superlative, which holds over all of its comparison set; a
 * superlative with no over is counted in the coverage instead (section 10.3, Edge case 2).
 */
export function statedOperators(predicate: Predicate): Operator[] {
  const universal = predicate.over !== undefined || TIED.has(predicate.op);
  return [predicate.op, ...(predicate.predicate ? [predicate.predicate.op] : []), ...(universal ? (["for_all"] as const) : [])];
}

/** Reads a claim's predicate field, checking its operator, its operands against the evidence ids and its bounds. */
export function readPredicate(value: unknown, evidenceIds: ReadonlySet<string>): PredicateRead {
  const invalid = (reason: string): PredicateRead => ({ ok: false, type: "invalid_predicate", reason });
  if (!isObject(value)) return invalid(`the predicate must be an object with op and operands, got ${JSON.stringify(value)}`);
  const { op, operands, tolerance, lower, upper, threshold, margin, reason, ties } = value;
  if (typeof op !== "string" || !Object.hasOwn(OPERATORS, op)) return invalid(`the predicate's op must be one of ${OPERATOR_NAMES.join(", ")}, got ${JSON.stringify(op)}`);
  const operator = op as Operator;
  if (operator === "for_all") return readForAll(value, evidenceIds);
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
  if (value.over !== undefined) {
    if (!GROUPED.has(operator)) return invalid(`only lowest_of, highest_of and for_all take over, got it on ${operator}`);
    const over = readOver(value.over);
    if (!over.ok) return invalid(over.reason);
    predicate.over = over.over;
  }
  if (TIED.has(operator) && ties !== undefined) {
    if (!TIES.includes(ties as Ties)) return invalid(`ties must be one of ${TIES.join(", ")}, got ${JSON.stringify(ties)}`);
    predicate.ties = ties as Ties;
  }
  if (operator === "equals" && tolerance !== undefined) {
    if (!isNumber(tolerance) || tolerance < 0) return invalid(`equals takes a tolerance of zero or more, got ${JSON.stringify(tolerance)}`);
    predicate.tolerance = tolerance;
  }
  if (operator === "within") {
    if (!isNumber(lower) || !isNumber(upper) || lower > upper) return invalid(`within takes a lower and an upper bound, lower no more than upper, got ${JSON.stringify(lower)} and ${JSON.stringify(upper)}`);
    if (lower === upper) {
      return invalid(
        `within with lower and upper both ${lower} restates a number as bounds, so it holds whatever the sentence says: bound the value by what is known from outside the paper, such as a rate within 0 and 1 or a pre-registered limit, and give its evidence a label so the written number is checked`,
      );
    }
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
  if (operator === "equivalent_within") {
    if (!isNumber(margin) || margin < 0) return invalid(`equivalent_within takes a margin of zero or more, got ${JSON.stringify(margin)}`);
    if (!isText(reason)) {
      return { ok: false, type: "threshold_without_reason", reason: `the margin ${margin} has no written reason: a person writes why a difference inside it counts as none, once, in the registry` };
    }
    predicate.margin = margin;
    predicate.reason = reason;
  }
  return { ok: true, predicate };
}

/** The operators that take dates: before and after take only dates; equals and changes_by_at_most take two of one kind. */
const DATE_OPERATORS: ReadonlySet<Operator> = new Set(["before", "after", "equals", "changes_by_at_most"]);
const ONLY_DATES: ReadonlySet<Operator> = new Set(["before", "after"]);

/**
 * Why the predicate cannot be decided on these values, a date where it takes a number or the reverse, or
 * an interval whose lower bound is above its upper; null when it can.
 */
export function operandTypeError(predicate: Predicate, values: readonly EvidenceScalar[]): string | null {
  const named = predicate.operands.map((id, index) => ({ id, value: values[index]! }));
  const shown = ({ id, value }: { id: string; value: EvidenceScalar }) => `${id} = ${value}`;
  const date = named.find(({ value }) => typeof value === "string");
  const number = named.find(({ value }) => typeof value === "number");
  if (ONLY_DATES.has(predicate.op)) return number ? `${predicate.op} compares two dates, but ${shown(number)} is a number` : null;
  if (!date) return intervalOrderError(predicate, values as readonly number[]);
  if (!DATE_OPERATORS.has(predicate.op)) return `${predicate.op} compares numbers, but ${shown(date)} is a date: before, after, equals and changes_by_at_most take dates`;
  return number ? `${predicate.op} mixes the date ${shown(date)} with the number ${shown(number)}` : null;
}

function intervalOrderError(predicate: Predicate, values: readonly number[]): string | null {
  if (predicate.op !== "equivalent_within" || values[0]! <= values[1]!) return null;
  const [lower, upper] = predicate.operands;
  return `equivalent_within takes an interval, but its lower bound ${lower} = ${values[0]} is above its upper bound ${upper} = ${values[1]}`;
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
      const tieHolds = predicate.ties === "allow";
      const beats = predicate.op === "lowest_of" ? (other: number) => first < other || (tieHolds && first === other) : (other: number) => first > other || (tieHolds && first === other);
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
    case "equivalent_within": {
      const margin = predicate.margin!;
      const holds = -margin <= first && second <= margin;
      return { holds, detail: `the interval ${a} = ${first} to ${b} = ${second} ${holds ? "lies" : "does not lie"} wholly inside the margin [${-margin}, ${margin}]` };
    }
    case "before":
    case "after":
      throw new Error(`${predicate.op} takes dates: check operandTypeError first`);
    case "for_all":
      throw new Error("for_all is decided in each group of its over: evaluate it with evaluateOverGroups");
  }
}

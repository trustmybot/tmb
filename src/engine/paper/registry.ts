// The claim registry: a JSON data file beside the paper listing its claims, evidence, arguments,
// context and defeaters, each an object with an id unique across the registry. A claim names its
// kind, scope, parent claims and evidence, and optionally its argument, context and defeaters. A
// defeater may name the claim that answers it in `answeredBy` and carry a recorded `decision`, and says in
// `raisedBy` whether the paper's author or the reviewing agent raised it (the author when absent). A claim
// may list the people's confirmations of its tagged sentences in `confirmed`, and in `scopeWords` the
// words each of its sentences must hold, and in `unchecked` the numbers its sentences write that state
// no operand, each with the reason it needs no check. A comparison claim names in `varies` the factors it is
// about and in `controlledBy` what answers each other factor its conditions differ in. A claim names the plan's
// analysis it reports in `analysis` and may assert in `planned` whether the plan held it. The top-level `terms`
// list gives each defined term its words and the data filter that defines it.
// Fields the schema does not name are kept untouched: later layers add their own. Its `norms` object
// holds the norm layer's settings, and its `version` the registry format it is written in.
import { Defects, type Defect } from "./findings.ts";
import { emptyNormSettings, type NormSettings, readNormSettings } from "./settings.ts";
import { readTerms, type Term } from "./terms.ts";

export const REGISTRY_KINDS = ["claims", "evidence", "arguments", "context", "defeaters"] as const;
export type RegistryKind = (typeof REGISTRY_KINDS)[number];
export const CLAIM_KINDS = ["finding", "recommendation"] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];
/** The registry formats this tool reads; a registry that names none is read as the first. */
export const REGISTRY_VERSIONS = [1, 2] as const;
export type RegistryVersion = (typeof REGISTRY_VERSIONS)[number];

export type RegistryEntry = { id: string; [field: string]: unknown };
export type RegistryClaim = RegistryEntry & {
  kind: ClaimKind;
  scope: string;
  parents: string[];
  evidence: string[];
  argument?: string;
  context?: string[];
  defeaters?: string[];
  confirmed?: SentenceConfirmation[];
  scopeWords?: string[];
  unchecked?: UncheckedNumber[];
  varies?: string[];
  controlledBy?: ComparisonControl[];
  analysis?: string;
  planned?: boolean;
};
/** A number a claim's sentences write that needs no check against the data: the number as written, and why. */
export type UncheckedNumber = { text: string; reason: string };
export const UNCHECKED_FIELDS = ["text", "reason"] as const;
/** What answers a factor a comparison's conditions differ in: an accepted claim or a recorded decision. */
export type ComparisonControl = { factor: string; answeredBy?: string; decision?: DefeaterDecision };
/** A person's confirmation that a sentence, as written, states the claim: the sentence, who and on which ISO date. */
export type SentenceConfirmation = { sentence: string; by: string; on: string };
export const CONFIRMATION_FIELDS = ["sentence", "by", "on"] as const;
/** Who accepted a defeater, on which ISO date, and why. */
export type DefeaterDecision = { by: string; on: string; text: string };
export const DECISION_FIELDS = ["by", "on", "text"] as const;
/** Who raised a defeater: the paper's author, or the reviewing agent as its own judgment (section 10.12). */
export const DEFEATER_RAISERS = ["author", "agent"] as const;
export type DefeaterRaiser = (typeof DEFEATER_RAISERS)[number];
export type ClaimRegistry = {
  claims: RegistryClaim[];
  evidence: RegistryEntry[];
  arguments: RegistryEntry[];
  context: RegistryEntry[];
  defeaters: RegistryEntry[];
  norms: NormSettings;
  /** Null when the registry declares no terms. */
  terms: Term[] | null;
  /** Null when the registry names a version this tool does not read. */
  version: RegistryVersion | null;
};

/** The registry's well-formed entries, its defects, and every claim id it declares, well-formed or not. */
export type RegistryValidation = { registry: ClaimRegistry; defects: Defect[]; claimIds: string[] };

/** The kind of entry each of a claim's reference fields names. */
const REFERENCE_FIELDS = [
  { field: "parents", kind: "claims", noun: "claim", list: true },
  { field: "evidence", kind: "evidence", noun: "evidence", list: true },
  { field: "argument", kind: "arguments", noun: "argument", list: false },
  { field: "context", kind: "context", noun: "context", list: true },
  { field: "defeaters", kind: "defeaters", noun: "defeater", list: true },
] as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string" && id !== "");
}

/** What is wrong with a claim's own fields, or null when it is well-formed. */
function claimShapeError(entry: Record<string, unknown>, factorColumns: readonly string[] | null): string | null {
  if (!CLAIM_KINDS.includes(entry.kind as ClaimKind)) return `kind must be ${CLAIM_KINDS.join(" or ")}, got ${JSON.stringify(entry.kind)}`;
  if (typeof entry.scope !== "string" || entry.scope.trim() === "") return `scope must be non-empty text, got ${JSON.stringify(entry.scope)}`;
  for (const { field, list } of REFERENCE_FIELDS) {
    const value = entry[field];
    const required = field === "parents" || field === "evidence";
    if (value === undefined && !required) continue;
    if (list ? !isIdList(value) : typeof value !== "string" || value === "") return `${field} must be ${list ? "a list of ids" : "an id"}, got ${JSON.stringify(value)}`;
  }
  if (entry.scopeWords !== undefined && !(Array.isArray(entry.scopeWords) && entry.scopeWords.every(isText))) return `scopeWords must be a list of non-blank words, got ${JSON.stringify(entry.scopeWords)}`;
  if (entry.unchecked !== undefined) {
    const error = uncheckedShapeError(entry.unchecked);
    if (error !== null) return error;
  }
  if (entry.analysis !== undefined && !isText(entry.analysis)) return `analysis must be the id of an analysis of the plan, got ${JSON.stringify(entry.analysis)}`;
  if (entry.planned !== undefined && typeof entry.planned !== "boolean") return `planned must be true or false, got ${JSON.stringify(entry.planned)}`;
  const comparisonError = comparisonShapeError(entry, factorColumns);
  if (comparisonError !== null) return comparisonError;
  return entry.confirmed === undefined ? null : confirmedShapeError(entry.confirmed);
}

/** What is wrong with a claim's varies or controlledBy; a factor is checked against the declared factor columns when there are some. */
function comparisonShapeError(entry: Record<string, unknown>, factorColumns: readonly string[] | null): string | null {
  const notFactor = (factor: string) => factorColumns !== null && !factorColumns.includes(factor);
  const columns = factorColumns?.join(", ") ?? "";
  if (entry.varies !== undefined) {
    if (!Array.isArray(entry.varies) || !entry.varies.every(isText)) return `varies must be a list of factor column names, got ${JSON.stringify(entry.varies)}`;
    const unknown = entry.varies.filter(notFactor);
    if (unknown.length > 0) return `varies names ${unknown.join(", ")}, which ${unknown.length === 1 ? "is" : "are"} no factor column of norms.factors (${columns})`;
  }
  const controlledBy = entry.controlledBy;
  if (controlledBy === undefined) return null;
  const shape = "a list of objects with factor and either answeredBy (a claim id) or decision (by, on, text)";
  if (!Array.isArray(controlledBy)) return `controlledBy must be ${shape}, got ${JSON.stringify(controlledBy)}`;
  const seen = new Set<string>();
  for (const [position, control] of controlledBy.entries()) {
    const at = `controlledBy[${position}]`;
    if (!isObject(control) || !isText(control.factor)) return `${at} must be an object with a non-blank factor, got ${JSON.stringify(control)}`;
    if (notFactor(control.factor)) return `${at} names the factor ${control.factor}, which is no factor column of norms.factors (${columns})`;
    if (seen.has(control.factor)) return `controlledBy names the factor ${control.factor} more than once`;
    seen.add(control.factor);
    if (control.answeredBy === undefined && control.decision === undefined) return `${at} needs answeredBy or decision to answer the factor ${control.factor}`;
    const answerError = answerShapeError(control);
    if (answerError !== null) return `${at}: ${answerError}`;
  }
  return null;
}

function uncheckedShapeError(unchecked: unknown): string | null {
  const shape = `a list of objects with ${UNCHECKED_FIELDS.join(", ")}, each non-blank text`;
  if (!Array.isArray(unchecked)) return `unchecked must be ${shape}, got ${JSON.stringify(unchecked)}`;
  for (const [position, number] of unchecked.entries()) {
    if (!isObject(number) || !UNCHECKED_FIELDS.every((field) => isText(number[field]))) return `unchecked[${position}] must be an object with ${UNCHECKED_FIELDS.join(", ")}, each non-blank text, got ${JSON.stringify(number)}`;
  }
  return null;
}

/** The numbers as written a claim lists in `unchecked`; none when the claim or its list is missing. */
export function uncheckedNumbers(claim: RegistryEntry | undefined): string[] {
  const unchecked = claim?.unchecked;
  return Array.isArray(unchecked) ? unchecked.flatMap((number) => (isObject(number) && isText(number.text) ? [number.text.trim()] : [])) : [];
}

function confirmedShapeError(confirmed: unknown): string | null {
  const shape = `a list of objects with ${CONFIRMATION_FIELDS.join(", ")}, each non-blank text`;
  if (!Array.isArray(confirmed)) return `confirmed must be ${shape}, got ${JSON.stringify(confirmed)}`;
  for (const [position, confirmation] of confirmed.entries()) {
    if (!isObject(confirmation)) return `confirmed[${position}] must be an object with ${CONFIRMATION_FIELDS.join(", ")}, got ${JSON.stringify(confirmation)}`;
    const missing = CONFIRMATION_FIELDS.filter((field) => !isText(confirmation[field]));
    if (missing.length > 0) return `confirmed[${position}] needs ${CONFIRMATION_FIELDS.join(", ")}, each non-blank text; ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing or blank`;
    if (!isIsoDate(confirmation.on as string)) return `confirmed[${position}].on must be an ISO date such as 2026-12-13, got ${JSON.stringify(confirmation.on)}`;
  }
  return null;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isIsoDate(text: string): boolean {
  const parts = ISO_DATE.exec(text);
  if (!parts) return false;
  const date = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])));
  return date.toISOString().startsWith(text);
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** A defeater's recorded decision, when it has every field; null when it has none or a malformed one. */
export function defeaterDecision(entry: RegistryEntry): DefeaterDecision | null {
  const decision = entry.decision;
  if (!isObject(decision) || !DECISION_FIELDS.every((field) => isText(decision[field])) || !isIsoDate(decision.on as string)) return null;
  return { by: decision.by as string, on: decision.on as string, text: decision.text as string };
}

/** Who raised a defeater: its raisedBy, the author when it has none. */
export function defeaterRaiser(entry: RegistryEntry): DefeaterRaiser {
  return entry.raisedBy === "agent" ? "agent" : "author";
}

/** What is wrong with a defeater's raisedBy, answeredBy or decision, or null when it is well-formed. */
function defeaterShapeError(entry: Record<string, unknown>): string | null {
  if (entry.raisedBy !== undefined && !DEFEATER_RAISERS.includes(entry.raisedBy as DefeaterRaiser)) return `raisedBy must be "agent" or "author", got ${JSON.stringify(entry.raisedBy)}`;
  return answerShapeError(entry);
}

/** What is wrong with a defeater's or a comparison control's answeredBy or decision, or null when it is well-formed. */
function answerShapeError(entry: Record<string, unknown>): string | null {
  if (entry.answeredBy !== undefined && (typeof entry.answeredBy !== "string" || entry.answeredBy === "")) return `answeredBy must be a claim id, got ${JSON.stringify(entry.answeredBy)}`;
  const decision = entry.decision;
  if (decision === undefined) return null;
  if (!isObject(decision)) return `decision must be an object with ${DECISION_FIELDS.join(", ")}, got ${JSON.stringify(decision)}`;
  const missing = DECISION_FIELDS.filter((field) => !isText(decision[field]));
  if (missing.length > 0) return `decision needs ${DECISION_FIELDS.join(", ")}, each non-blank text; ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing or blank`;
  if (!isIsoDate(decision.on as string)) return `decision.on must be an ISO date such as 2026-12-13, got ${JSON.stringify(decision.on)}`;
  return null;
}

/** The ids each claim references in `field`, as a list. */
export function referencedIds(claim: RegistryClaim, field: (typeof REFERENCE_FIELDS)[number]["field"]): string[] {
  const value = claim[field];
  if (value === undefined) return [];
  return typeof value === "string" ? [value] : value;
}

/** The claims on a cycle through their parents, one list per cycle (Tarjan's strongly connected components). */
function claimCycles(claims: readonly RegistryClaim[]): string[][] {
  const parentsOf = new Map(claims.map((claim) => [claim.id, claim.parents]));
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const cycles: string[][] = [];
  let counter = 0;
  const visit = (id: string) => {
    index.set(id, counter);
    low.set(id, counter);
    counter++;
    stack.push(id);
    onStack.add(id);
    for (const parent of parentsOf.get(id) ?? []) {
      if (!parentsOf.has(parent)) continue;
      if (!index.has(parent)) {
        visit(parent);
        low.set(id, Math.min(low.get(id)!, low.get(parent)!));
      } else if (onStack.has(parent)) low.set(id, Math.min(low.get(id)!, index.get(parent)!));
    }
    if (low.get(id) !== index.get(id)) return;
    const component: string[] = [];
    let member: string;
    do {
      member = stack.pop()!;
      onStack.delete(member);
      component.push(member);
    } while (member !== id);
    if (component.length > 1 || parentsOf.get(id)!.includes(id)) cycles.push(component.sort());
  };
  for (const claim of claims) if (!index.has(claim.id)) visit(claim.id);
  return cycles;
}

function readVersion(value: unknown, defects: Defects): RegistryVersion | null {
  if (value === undefined) return REGISTRY_VERSIONS[0];
  if (REGISTRY_VERSIONS.includes(value as RegistryVersion)) return value as RegistryVersion;
  defects.add("invalid_registry", "version", `version must be ${REGISTRY_VERSIONS.join(" or ")}, the registry versions this tool reads, got ${JSON.stringify(value)}`);
  return null;
}

/**
 * Validates a parsed registry: reports a malformed entry, a duplicate id, a reference to an id the
 * registry does not declare (or declares as another kind) and a cycle among claims. Each defect names
 * the claims it concerns.
 */
export function validateRegistry(json: unknown): RegistryValidation {
  const defects = new Defects();
  const registry: ClaimRegistry = { claims: [], evidence: [], arguments: [], context: [], defeaters: [], norms: emptyNormSettings(), terms: null, version: REGISTRY_VERSIONS[0] };
  if (!isObject(json)) {
    defects.add("invalid_registry", "registry", `the registry must be a JSON object with the lists ${REGISTRY_KINDS.join(", ")}, got ${Array.isArray(json) ? "a list" : JSON.stringify(json)}`);
    return { registry, defects: defects.all(), claimIds: [] };
  }
  registry.version = readVersion(json.version, defects);
  registry.norms = readNormSettings(json.norms, defects);
  registry.terms = readTerms(json.terms, defects);
  const kindOfId = new Map<string, RegistryKind>();
  const duplicated = new Set<string>();
  const claimIds = new Set<string>();
  const wellFormed: { kind: RegistryKind; entry: RegistryEntry }[] = [];
  const malformedDefeaters: { id: string; error: string }[] = [];
  for (const kind of REGISTRY_KINDS) {
    const list = json[kind] ?? [];
    if (!Array.isArray(list)) {
      defects.add("invalid_registry", kind, `${kind} must be a list of objects, got ${JSON.stringify(list)}`);
      continue;
    }
    for (const [position, entry] of list.entries()) {
      if (!isObject(entry) || typeof entry.id !== "string" || entry.id === "") {
        defects.add("invalid_registry", `${kind}[${position}]`, `each entry of ${kind} needs a non-empty text id`);
        continue;
      }
      const id = entry.id;
      if (kind === "claims") claimIds.add(id);
      if (kindOfId.has(id)) {
        duplicated.add(id);
        continue;
      }
      kindOfId.set(id, kind);
      const shapeError = kind === "claims" ? claimShapeError(entry, registry.norms.factors?.columns ?? null) : null;
      if (shapeError) {
        defects.add("invalid_registry", id, `the claim ${id}: ${shapeError}`, [], [id]);
        continue;
      }
      const defeaterError = kind === "defeaters" ? defeaterShapeError(entry) : null;
      if (defeaterError) {
        malformedDefeaters.push({ id, error: defeaterError });
        continue;
      }
      wellFormed.push({ kind, entry: entry as RegistryEntry });
    }
  }
  for (const { kind, entry } of wellFormed) (registry[kind] as RegistryEntry[]).push(entry);

  for (const { id, error } of malformedDefeaters) {
    const concerned = registry.claims.filter((claim) => referencedIds(claim, "defeaters").includes(id)).map((claim) => claim.id);
    defects.add("invalid_registry", id, `the defeater ${id}: ${error}`, [], concerned);
  }
  for (const id of duplicated) {
    const concerned = registry.claims.filter((claim) => REFERENCE_FIELDS.some(({ field }) => referencedIds(claim, field).includes(id))).map((claim) => claim.id);
    defects.add("duplicate_id", id, `the id ${id} is given to more than one entry of the registry`, [], claimIds.has(id) ? [id, ...concerned] : concerned);
  }
  for (const claim of registry.claims) {
    for (const { field, kind, noun } of REFERENCE_FIELDS) {
      for (const id of referencedIds(claim, field)) {
        const declared = kindOfId.get(id);
        if (declared === kind) continue;
        const what = declared === undefined ? "no entry of the registry" : `an entry of ${declared}, not of ${kind}`;
        defects.add("unknown_id", id, `the claim ${claim.id} names ${id} as its ${noun}, but ${id} is ${what}`, [], [claim.id]);
      }
    }
  }
  for (const cycle of claimCycles(registry.claims)) {
    defects.add("claim_cycle", cycle.join(", "), `the claims ${cycle.join(", ")} are sub-claims of each other through their parents; the argument graph must be acyclic`, [], cycle);
  }
  return { registry, defects: defects.all(), claimIds: [...claimIds].sort() };
}

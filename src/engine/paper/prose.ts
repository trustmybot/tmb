// A tagged sentence checked against its claims: its claim words against the operators of the claims
// tagged on their clause (PAPER_REVIEW.md section 5, Example 2) and its numbers against the operands'
// values (section 1, Example 1). A number written next to an operand's label must state that operand,
// and every number must state a labelled operand of its clause's claims or be listed in one of their
// `unchecked` lists (section 10.9).
import { authorYearCitations } from "./citations.ts";
import { scanWrittenDates } from "./dates.ts";
import { type InlineNumber, type NumberFormat, scanInline, splitClauses } from "./inline.ts";
import { agreesAtWrittenPrecision, inWrittenUnits, roundedAt, writtenDecimals } from "./precision.ts";
import { type Operator, type Predicate, statedOperators } from "./predicate.ts";

/** The claim words a sentence may use, and the operator each one means. */
export const WORD_OPERATORS: readonly { words: string; op: Operator }[] = [
  { words: "lowest", op: "lowest_of" },
  { words: "fewest", op: "lowest_of" },
  { words: "highest", op: "highest_of" },
  { words: "most", op: "highest_of" },
  { words: "lower", op: "less_than" },
  { words: "less", op: "less_than" },
  { words: "fewer", op: "less_than" },
  { words: "higher", op: "greater_than" },
  { words: "more", op: "greater_than" },
  { words: "greater", op: "greater_than" },
  { words: "little change", op: "changes_by_at_most" },
  { words: "barely changed", op: "changes_by_at_most" },
  { words: "before", op: "before" },
  { words: "earlier", op: "before" },
  { words: "after", op: "after" },
  { words: "later", op: "after" },
  { words: "all", op: "for_all" },
  { words: "every", op: "for_all" },
  { words: "each", op: "for_all" },
  { words: "none", op: "for_all" },
];

/** A relative change, such as "20% less", agrees with any operator that compares two values or bounds one. */
const RELATIVE_CHANGE: readonly Operator[] = ["within", "changes_by_at_most", "less_than", "greater_than"];

/** Wording of no difference needs an interval inside a margin (section 10.2): its own finding, absence_not_equivalence, not a word mismatch. */
const NO_DIFFERENCE: readonly Operator[] = ["equivalent_within", "changes_by_at_most"];
const NO_DIFFERENCE_PHRASES: readonly { phrase: string; source: string }[] = [
  { phrase: "no difference", source: "no\\s+(?:significant\\s+)?differences?" },
  { phrase: "did not differ", source: "(?:did|do|does)(?:\\s+not|n['’]t)\\s+differ" },
  { phrase: "no effect", source: "no\\s+(?:significant\\s+)?effects?" },
  { phrase: "no gain", source: "no\\s+gains?" },
  ...["equivalent", "as good as"].map((phrase) => ({ phrase, source: phrase.replace(/ /g, "\\s+") })),
];

/**
 * The phrases the word table matches before its single words; the words inside a matched phrase are not
 * matched again alone. A bound such as "at most" agrees with every operator, since its number is checked
 * against the data instead; `ops` "any" says so. A phrase of no difference is marked `noDifference`.
 */
export const PHRASE_OPERATORS: readonly { phrase: string; source: string; ops: readonly Operator[] | "any"; noDifference?: true }[] = [
  ...["at most", "at least", "no more than", "no fewer than", "no less than", "up to"].map((phrase) => ({ phrase, source: phrase.replace(/ /g, "\\s+"), ops: "any" as const })),
  { phrase: "% less, more, lower, higher or fewer", source: "(?<!\\.)\\d+(?:\\.\\d+)?\\s*%\\s+(?:less|more|lower|higher|fewer)", ops: RELATIVE_CHANGE },
  ...NO_DIFFERENCE_PHRASES.map(({ phrase, source }) => ({ phrase, source, ops: NO_DIFFERENCE, noDifference: true as const })),
];

const wholeWords = (source: string) => new RegExp(`(?<![\\p{L}\\p{N}-])${source}(?![\\p{L}\\p{N}-])`, "giu");
const PHRASE_PATTERNS = PHRASE_OPERATORS.map(({ source, ops, noDifference }) => ({ ops, noDifference: noDifference === true, pattern: wholeWords(source) }));
const WORD_PATTERNS = WORD_OPERATORS.map(({ words, op }) => ({ words, op, pattern: wholeWords(words.replace(/ /g, "\\s+")) }));

/** A claim word or phrase of a text as written, where it starts and ends, and the operators it agrees with. */
export type ClaimWord = { word: string; start: number; end: number; ops: readonly Operator[] | "any"; noDifference: boolean };

function phrasesIn(text: string): ClaimWord[] {
  const found: ClaimWord[] = [];
  for (const { ops, noDifference, pattern } of PHRASE_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const end = match.index + match[0].length;
      if (!found.some((held) => held.start < end && match.index < held.end)) found.push({ word: match[0].replace(/\s+/g, " ").toLowerCase(), start: match.index, end, ops, noDifference });
    }
  }
  return found;
}

/** The text with its word-table phrases blanked, offsets kept, so no word inside one is read alone. */
export function withoutPhrases(text: string): string {
  let rest = text;
  for (const { start, end } of phrasesIn(text)) rest = rest.slice(0, start) + " ".repeat(end - start) + rest.slice(end);
  return rest;
}

/** The text's claim words: its phrases first, then the single words outside them, in written order. */
export function claimWords(text: string): ClaimWord[] {
  const rest = withoutPhrases(text);
  const singles = WORD_PATTERNS.flatMap(({ words, op, pattern }) => [...rest.matchAll(pattern)].map((match): ClaimWord => ({ word: words, start: match.index, end: match.index + match[0].length, ops: [op], noDifference: false })));
  return [...phrasesIn(text), ...singles].sort((a, b) => a.start - b.start);
}

/** A claim of the sentence with its readable predicate. */
export type SentenceClaim = { id: string; predicate: Predicate };
/** An operand's value when its evidence resolved, a number or an ISO date, and its label when the evidence entry gives one. */
export type Operand = { value: number | string | null; label: string | null };

/** A number of a tagged sentence and the operands it states at its written precision. */
export type NumberMatch = { line: number; text: string; format: NumberFormat; operands: string[] };

export type WordMismatch = { word: string; ops: readonly Operator[]; claims: SentenceClaim[] };
export type NumberMismatch = { text: string; format: NumberFormat; operand: string; label: string; value: number; claims: string[] };
/** A number of a tagged sentence that states no labelled operand of its clause's claims and none of their unchecked lists holds. */
export type UnboundNumber = { text: string; claims: string[] };

/** The claim words of a clause whose operators are none of its claims' operators, each word once. */
export function wordMismatches(text: string, claims: readonly SentenceClaim[]): WordMismatch[] {
  const operators = new Set(claims.flatMap((claim) => statedOperators(claim.predicate)));
  const mismatches = new Map<string, WordMismatch>();
  for (const { word, ops, noDifference } of claimWords(text)) {
    if (ops === "any" || noDifference || ops.some((op) => operators.has(op)) || mismatches.has(word)) continue;
    mismatches.set(word, { word, ops, claims: [...claims] });
  }
  return [...mismatches.values()];
}

/** The first claim word of the text that maps to `op` and to fewer than every operator, with where it starts; null when it has none. */
export function claimWordFor(text: string, op: Operator): { word: string; at: number } | null {
  const found = claimWords(text).find(({ ops }) => ops !== "any" && ops.includes(op));
  return found ? { word: found.word, at: found.start } : null;
}

/** What a sentence calls an analysis (section 10.5): planned before the data were seen, or not. */
export type AnalysisLabel = "planned" | "exploratory";
/** The phrases that call an analysis planned or exploratory; the longest phrase wins, so "not pre-registered" is exploratory. */
export const ANALYSIS_LABELS: readonly { label: AnalysisLabel; phrases: readonly string[] }[] = [
  { label: "planned", phrases: ["pre-registered", "preregistered", "pre-specified", "prespecified", "registered in advance", "planned", "confirmatory", "a priori"] },
  {
    label: "exploratory",
    phrases: ["exploratory", "post hoc", "post-hoc", "unplanned", "not planned", "not pre-registered", "not preregistered", "not pre-specified", "not prespecified", "unregistered", "not registered"],
  },
];

/**
 * The phrases that say whether an artifact is available (section 10.10), what each says and the declared
 * accesses it agrees with. A future phrase agrees only with embargoed; a negated one with every access but public.
 */
export const AVAILABILITY_PHRASES: readonly { phrase: string; says: string; access: readonly ("public" | "on_request" | "private" | "embargoed")[] }[] = [
  ...["public", "open", "openly available", "publicly available", "publicly released", "freely available", "open source", "open-source", "open access", "released", "available", "available online", "available at"].map((phrase) => ({
    phrase,
    says: "public",
    access: ["public"] as const,
  })),
  ...["available on request", "available upon request", "on request", "upon request", "on reasonable request", "upon reasonable request"].map((phrase) => ({ phrase, says: "on request", access: ["on_request"] as const })),
  ...["not public", "not publicly available", "not publicly released", "not available", "not released", "not shared", "private", "confidential", "proprietary", "withheld"].map((phrase) => ({
    phrase,
    says: "not public",
    access: ["on_request", "private", "embargoed"] as const,
  })),
  ...["will be released", "will be made available", "will be made public", "will be published", "will be shared", "to be released", "upon publication", "embargoed", "under embargo"].map((phrase) => ({
    phrase,
    says: "to be released later",
    access: ["embargoed"] as const,
  })),
];

/** Where a claim tag sits in its sentence's text. */
export type TagAt = { id: string; at: number };
/** A clause of a sentence and the ids of the claims bound to it. */
export type ClauseClaims = { start: number; end: number; text: string; claims: string[] };

/**
 * The sentence's clauses, each with the claims bound to it. A tag binds to the clause it sits in or
 * directly follows: the last clause with text before the tag. A clause no tag binds to takes the claims
 * of the next clause one binds to, or of the last such clause when none follows, so a tag at the end of
 * a sentence binds to every clause after the previous tag's.
 */
export function claimsByClause(text: string, tags: readonly TagAt[]): ClauseClaims[] {
  const clauses = splitClauses(text).map((clause) => ({ ...clause, claims: [] as string[] }));
  for (const tag of tags) {
    const bound = clauses.findLast((clause) => clause.start < tag.at && text.slice(clause.start, Math.min(tag.at, clause.end)).trim() !== "") ?? clauses[0]!;
    if (!bound.claims.includes(tag.id)) bound.claims.push(tag.id);
  }
  const tagged = clauses.filter((clause) => clause.claims.length > 0);
  const last = tagged[tagged.length - 1];
  if (last === undefined) return clauses;
  return clauses.map((clause) => (clause.claims.length > 0 ? clause : { ...clause, claims: [...(tagged.find((held) => held.start > clause.start) ?? last).claims] }));
}

/** Where an operand's label is written as whole words, case ignored; a label inside a longer label does not count. */
export type LabelSpan = { operand: string; label: string; start: number; end: number };

export function labelSpans(text: string, operands: ReadonlyMap<string, Operand>): LabelSpan[] {
  const spans: LabelSpan[] = [];
  const lower = text.toLowerCase();
  for (const [operand, { label }] of operands) {
    if (label === null || label.trim() === "") continue;
    const needle = label.toLowerCase();
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + 1)) {
      const before = text[at - 1] ?? " ";
      const after = text[at + needle.length] ?? " ";
      if (/[\p{L}\p{N}]/u.test(before) || /[\p{L}\p{N}]/u.test(after)) continue;
      spans.push({ operand, label, start: at, end: at + needle.length });
    }
  }
  return spans.filter((span) => !spans.some((other) => other !== span && other.start <= span.start && span.end <= other.end && other.end - other.start > span.end - span.start));
}

/** The punctuation that ends a clause: a number takes a label only from its own clause. */
const CLAUSE_DELIMITERS = /[,;:()]|[.!?](?=\s|$)/gu;
/** The prepositions that join a number to the label written right after it, as in ".75 for Haiku". */
const LABEL_PREPOSITIONS = ["for", "of", "in", "on", "at", "by", "with"];
const PREPOSITION_THEN_LABEL = new RegExp(`^\\s+(?:${LABEL_PREPOSITIONS.join("|")})\\s+`, "iu");
const RESPECTIVELY = /(?<![\p{L}\p{N}])respectively(?![\p{L}\p{N}])/iu;

const numberEnd = (number: InlineNumber): number => number.offset + number.text.length;

function clauseDelimiters(text: string, numbers: readonly InlineNumber[], spans: readonly LabelSpan[]): number[] {
  const masked = (at: number) => numbers.some((number) => number.offset <= at && at < numberEnd(number)) || spans.some((span) => span.start <= at && at < span.end);
  return [...text.matchAll(CLAUSE_DELIMITERS)].map((match) => match.index).filter((at) => !masked(at));
}

/** The number's clause, where a clause holding nothing but the number reads as part of the clause before it. */
function clauseOf(number: InlineNumber, text: string, delimiters: readonly number[]): { start: number; end: number } {
  const previous = delimiters.filter((at) => at < number.offset);
  const end = delimiters.find((at) => at >= numberEnd(number)) ?? text.length;
  const start = previous.length > 0 ? previous[previous.length - 1]! + 1 : 0;
  const appositive = previous.length > 0 && text.slice(start, end).trim() === number.text;
  if (!appositive) return { start, end };
  return { start: previous.length > 1 ? previous[previous.length - 2]! + 1 : 0, end };
}

/** The operand label each number states: by written order in a "respectively" sentence, else from the number's own clause. */
export function numberLabels(text: string, numbers: readonly InlineNumber[], spans: readonly LabelSpan[]): Map<InlineNumber, LabelSpan> {
  const labels = new Map<InlineNumber, LabelSpan>();
  if (RESPECTIVELY.test(text)) {
    const ordered = [...spans].sort((a, b) => a.start - b.start);
    if (ordered.length === numbers.length) numbers.forEach((number, nth) => labels.set(number, ordered[nth]!));
    return labels;
  }
  const delimiters = clauseDelimiters(text, numbers, spans);
  for (const number of numbers) {
    const labelled = clauseLabel(number, text, numbers, spans, clauseOf(number, text, delimiters));
    if (labelled) labels.set(number, labelled);
  }
  return labels;
}

function clauseLabel(number: InlineNumber, text: string, numbers: readonly InlineNumber[], spans: readonly LabelSpan[], clause: { start: number; end: number }): LabelSpan | null {
  const inClause = spans.filter((span) => clause.start <= span.start && span.end <= clause.end);
  const noNumberBetween = (from: number, to: number) => !numbers.some((other) => other !== number && from <= other.offset && other.offset < to);
  const joined = PREPOSITION_THEN_LABEL.exec(text.slice(numberEnd(number), clause.end));
  const following = joined && inClause.find((span) => span.start === numberEnd(number) + joined[0].length);
  if (following) return following;
  const before = inClause.filter((span) => span.end <= number.offset && noNumberBetween(span.end, number.offset)).sort((a, b) => b.end - a.end || b.start - a.start);
  if (before[0]) return before[0];
  const after = inClause.filter((span) => span.start >= numberEnd(number) && noNumberBetween(numberEnd(number), span.start)).sort((a, b) => a.start - b.start || b.end - a.end);
  return after[0] ?? null;
}

/**
 * A clause's claims for the number check, with the numbers as written their unchecked lists hold; null
 * when one of its claims cannot be read, so its numbers are not checked for a binding.
 */
export type BindingClause = { start: number; end: number; claims: readonly SentenceClaim[] | null; unchecked: ReadonlySet<string> };

const clauseAt = (clauses: readonly BindingClause[], at: number) => clauses.find((held) => held.start <= at && at < held.end);

/** Whether the number or date written at `at` is in its clause's unchecked lists, so it states no operand. */
export function isUnchecked(clauses: readonly BindingClause[], at: number, text: string): boolean {
  return clauseAt(clauses, at)?.unchecked.has(text) === true;
}

/**
 * Each number of the sentence with the operands it states, each labelled number that misstates its
 * operand, and each number bound to none of its clause's claims: neither a labelled operand of theirs at
 * the precision written nor in their unchecked lists. A misstated number is not reported unbound too.
 * A number in its clause's unchecked lists is left out of all three, though it still takes part in placing labels.
 */
export function checkNumbers(
  text: string,
  line: number,
  claims: readonly SentenceClaim[],
  operands: ReadonlyMap<string, Operand>,
  clauses: readonly BindingClause[] = [],
): { matches: NumberMatch[]; mismatches: NumberMismatch[]; unbound: UnboundNumber[] } {
  const own = new Map<string, Operand>();
  for (const claim of claims) for (const id of claim.predicate.operands) own.set(id, operands.get(id) ?? { value: null, label: null });
  const spans = labelSpans(text, own);
  const dates = scanWrittenDates(text);
  const inDate = (number: InlineNumber) => dates.some((date) => date.offset <= number.offset && number.offset < date.offset + date.text.length);
  const cited = authorYearCitations(text);
  const inSpan = (number: InlineNumber, held: readonly { start: number; end: number }[]) => held.some((span) => span.start <= number.offset && number.offset < span.end);
  const numbers = scanInline(text, true).numbers.filter((number) => !inDate(number) && !inSpan(number, spans) && !inSpan(number, cited));
  const matches: NumberMatch[] = [];
  const mismatches: NumberMismatch[] = [];
  const unbound: UnboundNumber[] = [];
  const labels = numberLabels(text, numbers, spans);
  for (const number of numbers) {
    if (isUnchecked(clauses, number.offset, number.text)) continue;
    const stated = [...own.entries()].filter(([, operand]) => typeof operand.value === "number" && agreesAtWrittenPrecision(number, operand.value)).map(([id]) => id);
    matches.push({ line, text: number.text, format: number.format, operands: stated.sort() });
    const labelled = labels.get(number);
    const value = labelled ? own.get(labelled.operand)!.value : null;
    if (labelled && typeof value === "number" && !stated.includes(labelled.operand)) {
      const concerned = claims.filter((claim) => claim.predicate.operands.includes(labelled.operand)).map((claim) => claim.id);
      mismatches.push({ text: number.text, format: number.format, operand: labelled.operand, label: labelled.label, value, claims: concerned });
      continue;
    }
    const clause = clauseAt(clauses, number.offset);
    if (!clause?.claims) continue;
    const bound = clause.claims.some((claim) => claim.predicate.operands.some((id) => stated.includes(id) && isLabelled(own.get(id)!)));
    if (!bound) unbound.push({ text: number.text, claims: clause.claims.map((claim) => claim.id) });
  }
  return { matches, mismatches, unbound };
}

const isLabelled = (operand: Operand): boolean => operand.label !== null && operand.label.trim() !== "";

/** The decimal places, in the data's own units, a number is written to: 71.3% is written to three. */
export function valueDecimals(number: { text: string; format: NumberFormat }): number {
  return writtenDecimals(number.text) + (number.format === "percentage" ? 2 : 0);
}

/** The data value as the sentence would write it at the number's precision, for a finding's detail. */
export function asWritten(value: number, number: { text: string; format: NumberFormat }): string {
  const decimals = writtenDecimals(number.text);
  const written = (roundedAt(inWrittenUnits(value, number.format), decimals) / 10 ** decimals).toFixed(decimals);
  if (number.format === "percentage") return `${written}%`;
  return number.format === "apa_decimal" ? written.replace(/^(-?)0\./, "$1.") : written;
}

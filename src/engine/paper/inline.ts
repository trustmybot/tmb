// What one stretch of paper text holds: citations, cross-references and numbers, each at its offset,
// and the sentences it splits into. Every helper keeps offsets: text it ignores is blanked with
// spaces, never cut, so an offset still maps to its source line.

export type NumberFormat = "integer" | "decimal" | "apa_decimal" | "percentage" | "money";
/** What a cross-reference names; "label" is a LaTeX \ref to a label no \label defines, its target the label. */
export type CrossReferenceKind = "table" | "figure" | "section" | "equation" | "label";

export type InlineCitation = { offset: number; text: string; numbers: number[] };
export type InlineCrossReference = { offset: number; text: string; kind: CrossReferenceKind; target: string };
export type InlineNumber = { offset: number; text: string; value: number; format: NumberFormat; inInterval: boolean };
export type InlineSentence = { start: number; end: number; text: string };

const CODE_SPAN = /(`+)[^`]*?\1/g;
const LINK_TARGET = /\]\([^)\s]*(?:\s+"[^"]*")?\)/g;
const BARE_URL = /\b(?:https?|ftp):\/\/\S+/g;
const BRACKETS = /\[([^[\]]*)\](?!\()/g;
const CITATION_BODY = /^\s*\d+(?:\s*[,–-]\s*\d+)*\s*$/;
const CROSS_REFERENCE = /\b(Table|Figure|Section)\s+(\d+(?:\.\d+)*)(?![\w])/g;
const NUMBER = /(?<![\p{L}\p{N}_.$−-])(\$)?([−-])?(?:(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?|(\.\d+))(%)?(?![\p{L}\p{N}_]|\.\d)/gu;
const SENTENCE_END = /[.!?][)"'”’*_\]]*(?=\s+[*_"“‘(\[]*\p{Lu}|\s*\n|\s*$)/gu;
const ABBREVIATION_BEFORE = /(?:\be\.g|\bi\.e|\bet al|\bvs)$/i;

export function blank(text: string, pattern: RegExp): string {
  return text.replace(pattern, (match) => " ".repeat(match.length));
}

function blankRange(text: string, start: number, length: number): string {
  return text.slice(0, start) + " ".repeat(length) + text.slice(start + length);
}

/** Prose with its code spans, link targets and addresses blanked: none of them hold citations or numbers. */
export function proseOnly(text: string): string {
  return blank(blank(blank(text, CODE_SPAN), LINK_TARGET), BARE_URL);
}

function citedNumbers(body: string): number[] {
  const numbers: number[] = [];
  for (const part of body.split(",")) {
    const [from, to] = part.split(/[–-]/).map((bound) => Number(bound.trim()));
    if (to === undefined) numbers.push(from!);
    else for (let cited = Math.min(from!, to); cited <= Math.max(from!, to); cited++) numbers.push(cited);
  }
  return numbers;
}

function numberOf(match: RegExpExecArray, inInterval: boolean, offset: number): InlineNumber {
  const [text, dollar, , , fraction, bareFraction, percent] = match;
  const format: NumberFormat = dollar ? "money" : percent ? "percentage" : bareFraction ? "apa_decimal" : fraction ? "decimal" : "integer";
  const value = Number(text.replace(/[$%,]/g, "").replace("−", "-"));
  return { offset, text, value, format, inInterval };
}

/**
 * The citations, cross-references and numbers in `text`. Numeric citations are bracket groups of whole
 * numbers, such as [3], [2, 5] or [4–7]. A bracket group of two other numbers is an interval. A number
 * that is a citation or names a table, figure or section is not counted as a number.
 */
export function scanInline(text: string, withCitations: boolean): { citations: InlineCitation[]; crossReferences: InlineCrossReference[]; numbers: InlineNumber[] } {
  let rest = proseOnly(text);
  const citations: InlineCitation[] = [];
  const intervalOffsets = new Set<number>();
  for (const match of rest.matchAll(BRACKETS)) {
    const body = match[1]!;
    if (CITATION_BODY.test(body)) {
      if (!withCitations) continue;
      citations.push({ offset: match.index, text: match[0], numbers: citedNumbers(body) });
      rest = blankRange(rest, match.index, match[0].length);
      continue;
    }
    const inside = [...body.matchAll(NUMBER)];
    if (inside.length === 2 && /^\s*[^,]*,[^,]*\s*$/.test(body)) for (const number of inside) intervalOffsets.add(match.index + 1 + number.index);
  }
  const crossReferences: InlineCrossReference[] = [];
  for (const match of rest.matchAll(CROSS_REFERENCE)) {
    crossReferences.push({ offset: match.index, text: match[0], kind: match[1]!.toLowerCase() as CrossReferenceKind, target: match[2]! });
    const numberAt = match.index + match[0].length - match[2]!.length;
    rest = blankRange(rest, numberAt, match[2]!.length);
  }
  const numbers = [...rest.matchAll(NUMBER)].map((match) => numberOf(match, intervalOffsets.has(match.index), match.index));
  return { citations, crossReferences, numbers };
}

export type InlineClause = { start: number; end: number; text: string };

/** The conjunctions after a comma that open a new clause, as in "Alpha was lower, and Beta was higher". */
export const CLAUSE_CONJUNCTIONS = ["and", "but", "or", "nor", "yet", "so", "while", "whereas"] as const;
const CLAUSE_BREAK = new RegExp(`[;:]|,(?=\\s+(?:${CLAUSE_CONJUNCTIONS.join("|")})(?![\\p{L}\\p{N}]))`, "giu");

/**
 * A sentence's clauses, split at semicolons, colons and commas followed by a conjunction, outside
 * parentheses and brackets, so a parenthetical stays in its clause. Each keeps its start and end
 * offset, the delimiter left out; a sentence with none of them is one clause.
 */
export function splitClauses(text: string): InlineClause[] {
  let depth = 0;
  const outside: boolean[] = [];
  for (const char of text) {
    if (char === "(" || char === "[") depth++;
    for (let unit = 0; unit < char.length; unit++) outside.push(depth === 0);
    if ((char === ")" || char === "]") && depth > 0) depth--;
  }
  const breaks = [...text.matchAll(CLAUSE_BREAK)].map((match) => match.index).filter((at) => outside[at] && !/\d/.test(text[at + 1] ?? ""));
  const clauses: InlineClause[] = [];
  let start = 0;
  for (const end of [...breaks, text.length]) {
    clauses.push({ start, end, text: text.slice(start, end) });
    start = end + 1;
  }
  return clauses;
}

/**
 * Sentences split on . ! or ? followed by a capital or a line end; a decimal, "e.g.", "i.e.", "et al."
 * and "vs." end no sentence. Each keeps its start and end offset and its text with whitespace collapsed.
 */
export function splitSentences(text: string): InlineSentence[] {
  const sentences: InlineSentence[] = [];
  let start = 0;
  const push = (end: number) => {
    const slice = text.slice(start, end);
    const lead = slice.length - slice.trimStart().length;
    const trimmed = slice.trim().replace(/\s+/g, " ");
    if (trimmed !== "") sentences.push({ start: start + lead, end, text: trimmed });
    start = end;
  };
  for (const match of text.matchAll(SENTENCE_END)) {
    if (ABBREVIATION_BEFORE.test(text.slice(0, match.index))) continue;
    push(match.index + match[0].length);
  }
  push(text.length);
  return sentences;
}

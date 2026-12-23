// Classifies each non-blank line of a page: the kinds of claim it makes, found by pattern, and the
// keys it is about, from the vocabulary and its backticked identifiers. A line no pattern matches is
// prose, so every line gets at least one kind.
import type { VocabularyTerm } from "./vocabulary.ts";

/** The start of a Markdown table row. */
export const TABLE_ROW = /^\s*\|/;

export const KINDS = ["absolute", "count", "planned", "issue", "edge", "row", "step", "routing", "link", "prose"] as const;
export type Kind = (typeof KINDS)[number];

/** One edge of a mermaid line: a line that chains several holds one per edge. */
export type Edge = { from: string; to: string; label: string };

/** A line as lines.jsonl holds it; `edges` only on a mermaid edge line. */
export type LineRow = { page: string; line: number; kinds: Kind[]; keys: string[]; text: string; edges?: Edge[] };

/** What a line holds beyond its row, for the mechanical checks. */
export type LineFacts = {
  row: LineRow;
  /**
   * Retired names the line uses, as the vocabulary writes them, less those it explains as a rename:
   * every one when the line explains renames, and one whose current key the line also names.
   */
  retired: string[];
  /** True for a line of a fenced code block, its fences included: the mechanical checks skip it. */
  fenced: boolean;
  /** True when the line says it explains a rename: "Former names", "formerly", "renamed" or "before version". */
  explainsRename: boolean;
  /** Issue references, as cited: #N or owner/repo#N. */
  issues: string[];
  /** Markdown link targets. */
  links: string[];
  /** Backticked spans. */
  backticked: string[];
  /** The last numbered count claim that is not a unit, such as { said: 3, claim: "three hooks" }; null when none. */
  count: { said: number; claim: string } | null;
};

const NUMBER_WORDS = ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const ABSOLUTE = /\b(?:only|never|every|all|none|no one|always|exactly|alone|needs no)\b/i;
const COUNT = new RegExp(`(?:\\b(${NUMBER_WORDS.join("|")})|(?<![\\w#./:-])(\\d+))\\s+(?:[A-Za-z-]+\\s+)??([A-Za-z-]*[a-z]s)\\b`, "gi");
const NOT_PLURAL = new Set(["is", "as", "was", "has", "does", "this", "its", "us", "yes", "plus", "thus", "always", "less", "unless", "across", "process"]);
// Units measure an amount; "10 minutes" or "five times" never introduces a list of that many.
const UNITS = new Set(["times", "milliseconds", "ms", "seconds", "minutes", "hours", "days", "weeks", "months", "years", "characters", "bytes", "commits"]);
const BOTH_EITHER = /\b(?:both|either)\b/i;
const PLANNED = /\bPlanned\b|\bnot[ -](?:yet[ -])?built\b/i;
const ISSUE = /(?<![\w/&#])((?:[A-Za-z0-9][\w.-]*\/[\w.-]+)?#\d+)(?![\w-])/g;
const ROW = /^\s*\|/;
const STEP = /^\s*(?:\d+[.)]|[-*+])\s+\S/;
const ROUTING = /\buse\s+\S.*?\s+instead\b|\bdo not use\b/i;
const LINK = /!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^)]*["'])?\s*\)/g;
const BACKTICKED = /`([^`\n]+)`/g;
const FENCE = /^\s*(```+|~~~+)\s*([\w-]*)/;
/** A mermaid arrow; one ending like an HTML comment ends in --> or --!>, as an HTML parser reads either. */
const ARROW = /(--\s+([^>|]+?)\s+--!?>|-\.->|-\.-|==>|===|--!?>|---|--[xo](?=\s))\s*(?:\|([^|]*)\|)?/g;
const PATH_EXTENSIONS = /\.(?:md|mdx|ts|tsx|js|mjs|cjs|jsx|json|jsonl|toml|ya?ml|sh|py|txt|sql|html|css|lock)$/;
const IDENTIFIER = /^[A-Za-z_@.~][\w.:/@~-]*$/;
const RENAME_NOTE = /\bformer names?\b|\bformerly\b|\brenamed\b|\bbefore (?:schema )?version\b/i;
/** The text before a retired name that says it is the old name: "(was `settings.review-mode`)". */
const WAS_BEFORE = /\bwas\s+`$/i;

/** True for a backticked span that reads as a file path: no spaces, and a folder or a known extension. */
export function isPathLike(span: string): boolean {
  if (span.includes("://") || /[\s*<>{}$#?]/.test(span)) return false;
  return span.includes("/") ? /^[\w.~@/-]+$/.test(span) && /[A-Za-z]/.test(span) : PATH_EXTENSIONS.test(span);
}

const isWordChar = (char: string | undefined) => char !== undefined && /[A-Za-z0-9_]/.test(char);

/** Terms longest first, so "the sync command" claims its words before "sync" does. */
export function orderTerms(terms: readonly VocabularyTerm[]): VocabularyTerm[] {
  return [...terms].sort((a, b) => b.term.length - a.term.length || a.term.localeCompare(b.term));
}

/**
 * The vocabulary keys a line holds, each at its first position, and the retired names it uses but
 * does not explain: a retired name is explained where the line also names its key, as the key itself
 * or as one of its aliases in backticks (`abandon_reason` beside `drop_reason`), or where the line
 * says it was that name ("was `settings.review-mode`").
 */
function vocabularyHits(text: string, terms: readonly VocabularyTerm[]): { hits: { at: number; key: string }[]; retired: string[]; masked: boolean[] } {
  const lower = text.toLowerCase();
  const masked: boolean[] = new Array(text.length).fill(false);
  const hits: { at: number; key: string }[] = [];
  const retiredHits: VocabularyTerm[] = [];
  const keysNamed = new Set<string>();
  for (const term of terms) {
    const wanted = term.term.toLowerCase();
    for (let at = lower.indexOf(wanted); at >= 0; at = lower.indexOf(wanted, at + 1)) {
      const end = at + wanted.length;
      if (isWordChar(lower[at - 1]) || isWordChar(lower[end])) continue;
      if (masked.slice(at, end).some(Boolean)) continue;
      masked.fill(true, at, end);
      hits.push({ at, key: term.key });
      const backticked = text[at - 1] === "`" && text[end] === "`";
      if (term.retired) {
        if (!(backticked && WAS_BEFORE.test(text.slice(0, at)))) retiredHits.push(term);
      } else if (backticked || term.term.toLowerCase() === term.key.toLowerCase()) keysNamed.add(term.key);
    }
  }
  const retired = [...new Set(retiredHits.filter((term) => !keysNamed.has(term.key)).map((term) => term.term))];
  return { hits, retired, masked };
}

function edgesOf(text: string): Edge[] {
  const body = text.trim().replace(/;$/, "");
  const arrows = [...body.matchAll(ARROW)];
  return arrows.map((arrow, index) => {
    const start = index === 0 ? 0 : arrows[index - 1]!.index! + arrows[index - 1]![0].length;
    const end = index + 1 < arrows.length ? arrows[index + 1]!.index! : body.length;
    return {
      from: body.slice(start, arrow.index!).trim(),
      to: body.slice(arrow.index! + arrow[0].length, end).trim(),
      label: (arrow[3] ?? arrow[2] ?? "").trim(),
    };
  });
}

function countOf(text: string): { claims: boolean; last: { said: number; claim: string } | null } {
  let last: { said: number; claim: string } | null = null;
  let claims = false;
  for (const match of text.matchAll(COUNT)) {
    if (NOT_PLURAL.has(match[3]!.toLowerCase())) continue;
    const said = match[1] === undefined ? Number(match[2]) : NUMBER_WORDS.indexOf(match[1].toLowerCase()) + 2;
    claims = true;
    if (!UNITS.has(match[3]!.toLowerCase())) last = { said, claim: match[0] };
  }
  return { claims: claims || BOTH_EITHER.test(text), last };
}

/** Classifies every non-blank line of one page, in order; blank lines are skipped. */
export function classifyPage(page: string, text: string, terms: readonly VocabularyTerm[]): LineFacts[] {
  const facts: LineFacts[] = [];
  let fence: { marker: string; mermaid: boolean } | null = null;
  text.split("\n").forEach((raw, index) => {
    const line = raw.replace(/\r$/, "");
    if (line.trim() === "") return;
    const opened = FENCE.exec(line);
    const inMermaid = fence !== null && fence.mermaid && opened === null;
    const fenced = fence !== null || opened !== null;
    if (opened !== null) {
      if (fence === null) fence = { marker: opened[1]!, mermaid: opened[2]!.toLowerCase() === "mermaid" };
      else if (opened[1]!.startsWith(fence.marker[0]!) && opened[1]!.length >= fence.marker.length) fence = null;
    }
    const { hits, retired: unexplained, masked } = vocabularyHits(line, terms);
    const explainsRename = RENAME_NOTE.test(line);
    const retired = explainsRename ? [] : unexplained;
    const backticked: string[] = [];
    for (const match of line.matchAll(BACKTICKED)) {
      const span = match[1]!.trim();
      backticked.push(span);
      const at = match.index! + 1;
      if (masked.slice(at, at + match[1]!.length).every(Boolean)) continue;
      if (IDENTIFIER.test(span) && /[A-Za-z]/.test(span)) hits.push({ at, key: span });
    }
    const keys = [...new Set(hits.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key)).map((hit) => hit.key))];
    const issues = [...new Set([...line.matchAll(ISSUE)].map((match) => match[1]!))];
    const links = [...line.matchAll(LINK)].map((match) => match[1]!);
    const count = countOf(line);
    const edges = inMermaid ? edgesOf(line) : [];
    const kinds: Kind[] = [];
    if (ABSOLUTE.test(line)) kinds.push("absolute");
    if (count.claims) kinds.push("count");
    if (PLANNED.test(line)) kinds.push("planned");
    if (issues.length > 0) kinds.push("issue");
    if (edges.length > 0) kinds.push("edge");
    if (ROW.test(line)) kinds.push("row");
    if (STEP.test(line)) kinds.push("step");
    if (ROUTING.test(line)) kinds.push("routing");
    if (links.length > 0 || backticked.some(isPathLike)) kinds.push("link");
    if (kinds.length === 0) kinds.push("prose");
    const row: LineRow = { page, line: index + 1, kinds, keys, text: line };
    if (edges.length > 0) row.edges = edges;
    facts.push({ row, retired, fenced, explainsRename, issues, links, backticked, count: count.last });
  });
  return facts;
}

const LEADING_COUNT = new RegExp(`^[*_]*(?:\\b(${NUMBER_WORDS.join("|")})|(\\d+))\\s+(?:[A-Za-z-]+\\s+)??([A-Za-z-]*[a-z]s)\\b`, "i");

/** How many things a list item names when it starts with a count, such as 2 for "Two SessionStart hooks"; null when it does not. */
export function leadingCount(itemText: string): number | null {
  const match = LEADING_COUNT.exec(itemText.trimStart());
  if (match === null) return null;
  const noun = match[3]!.toLowerCase();
  if (NOT_PLURAL.has(noun) || UNITS.has(noun)) return null;
  return match[1] === undefined ? Number(match[2]) : NUMBER_WORDS.indexOf(match[1].toLowerCase()) + 2;
}

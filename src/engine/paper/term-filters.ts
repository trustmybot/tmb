// A defined term fixes the data filter of its numbers (PAPER_REVIEW.md section 10.4). An evidence entry
// querying a term's file is held to the term's filter when its label holds one of the term's words, or
// when a number written for it sits in a clause of a tagged sentence holding one; its query's where must then hold
// every column and value of the term's where. Terms are matched longest phrase first, so a wider sense
// registered under its own longer phrase is not held to a shorter term.
import type { DocumentGraph } from "./document.ts";
import { compareText } from "./findings.ts";
import { splitClauses } from "./inline.ts";
import type { NumberMatch } from "./prose.ts";
import type { ClaimRegistry, RegistryEntry } from "./registry.ts";
import type { Term } from "./terms.ts";

/** An evidence entry held to a term: by its label (line and sentence null) or by a number written for it in a clause of a tagged sentence. */
export type TermMatch = { term: string; evidence: string; line: number | null; sentence: string | null };
/** A term match whose query lacks part of the term's filter. */
export type TermFilterMismatch = TermMatch & { termWhere: Record<string, string>; queryWhere: Record<string, string>; missing: Record<string, string>; label: string | null };

function phrasePattern(phrase: string): RegExp {
  const escaped = phrase.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu");
}

/** The terms whose words a text holds, as whole words with case ignored; the longest phrase wins where two overlap. */
export function termsIn(text: string, terms: readonly Term[]): Term[] {
  const spans = terms.flatMap((term) => term.words.flatMap((word) => [...text.matchAll(phrasePattern(word))].map((match) => ({ term, start: match.index, end: match.index + match[0].length }))));
  spans.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const kept: typeof spans = [];
  for (const span of spans) if (!kept.some((held) => held.start < span.end && span.start < held.end)) kept.push(span);
  return terms.filter((term) => kept.some((span) => span.term === term));
}

type CsvQuery = { file: string; where: Record<string, string> };

function csvQueryOf(entry: RegistryEntry): CsvQuery | null {
  const query = entry.query;
  if (typeof query !== "object" || query === null) return null;
  const { file, where = {}, path } = query as Record<string, unknown>;
  if (typeof file !== "string" || path !== undefined || typeof where !== "object" || where === null) return null;
  return { file, where: Object.fromEntries(Object.entries(where as Record<string, unknown>).map(([column, value]) => [column, String(value)])) };
}

/** Each evidence entry held to a defined term, by its label or by a number written for it, in evidence, term and line order. */
export function termMatches(registry: ClaimRegistry, document: DocumentGraph, numbers: readonly NumberMatch[]): TermMatch[] {
  const terms = registry.terms ?? [];
  if (terms.length === 0) return [];
  const matches: TermMatch[] = [];
  for (const entry of registry.evidence) {
    const query = csvQueryOf(entry);
    if (query === null) continue;
    const onFile = (found: readonly Term[]) => found.filter((term) => term.file === query.file);
    if (typeof entry.label === "string") for (const term of onFile(termsIn(entry.label, terms))) matches.push({ term: term.id, evidence: entry.id, line: null, sentence: null });
    for (const number of numbers) {
      if (!number.operands.includes(entry.id)) continue;
      const sentences = document.sentences.filter((sentence) => sentence.line === number.line && sentence.claims.length > 0 && sentence.text.includes(number.text));
      for (const sentence of sentences) {
        for (const clause of splitClauses(sentence.text).filter((held) => held.text.includes(number.text))) {
          for (const term of onFile(termsIn(clause.text, terms))) matches.push({ term: term.id, evidence: entry.id, line: sentence.line, sentence: sentence.text });
        }
      }
    }
  }
  const key = (match: TermMatch) => `${match.evidence}\n${match.term}\n${match.line ?? -1}\n${match.sentence ?? ""}`;
  return matches
    .sort((a, b) => compareText(a.evidence, b.evidence) || compareText(a.term, b.term) || (a.line ?? -1) - (b.line ?? -1) || compareText(a.sentence ?? "", b.sentence ?? ""))
    .filter((match, index, all) => index === 0 || key(match) !== key(all[index - 1]!));
}

/** The term matches whose evidence query does not filter by every column and value of the term's where. */
export function termFilterMismatches(registry: ClaimRegistry, matches: readonly TermMatch[]): TermFilterMismatch[] {
  const terms = new Map((registry.terms ?? []).map((term) => [term.id, term]));
  const entries = new Map(registry.evidence.map((entry) => [entry.id, entry]));
  return matches.flatMap((match) => {
    const term = terms.get(match.term)!;
    const entry = entries.get(match.evidence)!;
    const query = csvQueryOf(entry)!;
    const missing = Object.fromEntries(Object.entries(term.where).filter(([column, value]) => query.where[column] !== value));
    if (Object.keys(missing).length === 0) return [];
    return [{ ...match, termWhere: term.where, queryWhere: query.where, missing, label: typeof entry.label === "string" ? entry.label : null }];
  });
}

/** A filter in words, such as `status = "left"`; "no filter" when it is empty. */
export function describeFilter(where: Readonly<Record<string, string>>): string {
  const pairs = Object.entries(where);
  return pairs.length === 0 ? "no filter" : pairs.map(([column, value]) => `${column} = ${JSON.stringify(value)}`).join(" and ");
}

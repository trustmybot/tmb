// The registry's defined terms (PAPER_REVIEW.md section 10.4): each term's words, the CSV file it is
// defined on and the filter that defines it there. A malformed term is a registry defect and is left out.
import type { Defects } from "./findings.ts";

export type Term = { id: string; words: string[]; file: string; where: Record<string, string> };

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function termError(term: Record<string, unknown>): string | null {
  if (!Array.isArray(term.words) || term.words.length === 0 || !term.words.every(isText)) return `words must be a list of one or more phrases, got ${JSON.stringify(term.words)}`;
  if (!isText(term.file)) return `file must be a CSV file, got ${JSON.stringify(term.file)}`;
  if (term.file.toLowerCase().endsWith(".json")) return `file names the JSON file ${term.file}; a term's filter is defined on a CSV file`;
  const where = term.where;
  if (!isObject(where) || Object.keys(where).length === 0 || !Object.values(where).every((value) => ["string", "number", "boolean"].includes(typeof value))) {
    return `where must map one or more columns to values, got ${JSON.stringify(where)}`;
  }
  return null;
}

/** The registry's `terms` list; null when the registry declares none. Each malformed or duplicate term is a defect. */
export function readTerms(json: unknown, defects: Defects): Term[] | null {
  if (json === undefined) return null;
  if (!Array.isArray(json)) {
    defects.add("invalid_registry", "terms", `terms must be a list of objects with id, words, file and where, got ${JSON.stringify(json)}`);
    return [];
  }
  const terms: Term[] = [];
  const seen = new Set<string>();
  for (const [position, term] of json.entries()) {
    if (!isObject(term) || !isText(term.id)) {
      defects.add("invalid_registry", `terms[${position}]`, "each term needs a non-empty text id");
      continue;
    }
    if (seen.has(term.id)) {
      defects.add("invalid_registry", term.id, `the term id ${term.id} is given to more than one term`);
      continue;
    }
    seen.add(term.id);
    const error = termError(term);
    if (error !== null) {
      defects.add("invalid_registry", term.id, `the term ${term.id}: ${error}`);
      continue;
    }
    const where = Object.fromEntries(Object.entries(term.where as Record<string, unknown>).map(([column, value]) => [column, String(value)]));
    terms.push({ id: term.id, words: [...(term.words as string[])], file: term.file as string, where });
  }
  return terms;
}

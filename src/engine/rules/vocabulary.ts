// The keys file the rules-check skill writes, so one thing gets one key across pages: a markdown
// table whose header names the columns key, aliases and retired; aliases and retired names are
// comma-separated, backticks optional. Every term (a key, an alias, a retired name) maps to its key.
import { HandlerError } from "../platform/index.ts";

/** One term of the vocabulary: the text a line may contain, the key it maps to, and whether it is a retired name. */
export type VocabularyTerm = { term: string; key: string; retired: boolean };

const COLUMNS = { key: /^keys?$/i, aliases: /^alias(?:es)?$/i, retired: /^retired(?: names?)?$/i } as const;

function cellsOf(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

function termsOf(cell: string | undefined): string[] {
  return (cell ?? "")
    .split(",")
    .map((term) => term.trim().replace(/^`(.*)`$/, "$1").trim())
    .filter((term) => term !== "");
}

/** The terms of a vocabulary file's table; refused when it has no key column or one term names two keys. */
export function parseVocabulary(text: string, file: string): VocabularyTerm[] {
  const rows = text.split("\n").filter((line) => line.trim().startsWith("|"));
  const header = rows.length === 0 ? [] : cellsOf(rows[0]!).map((cell) => cell.replace(/`/g, ""));
  const column = (pattern: RegExp) => header.findIndex((cell) => pattern.test(cell));
  const [keyAt, aliasesAt, retiredAt] = [column(COLUMNS.key), column(COLUMNS.aliases), column(COLUMNS.retired)];
  if (keyAt < 0) {
    throw new HandlerError("invalid_input", `the vocabulary ${file} has no table with a key column: write a markdown table headed | key | aliases | retired |, one key per row`);
  }
  const terms: VocabularyTerm[] = [];
  const keyOfTerm = new Map<string, string>();
  const add = (term: string, key: string, retired: boolean) => {
    const held = keyOfTerm.get(term.toLowerCase());
    if (held !== undefined && held !== key) throw new HandlerError("invalid_input", `the vocabulary ${file} maps ${JSON.stringify(term)} to both ${held} and ${key}; give each term one key`);
    if (held !== undefined) return;
    keyOfTerm.set(term.toLowerCase(), key);
    terms.push({ term, key, retired });
  };
  for (const row of rows.slice(1)) {
    const cells = cellsOf(row);
    if (cells.every((cell) => /^:?-+:?$/.test(cell) || cell === "")) continue;
    const key = termsOf(cells[keyAt])[0];
    if (key === undefined) continue;
    add(key, key, false);
    for (const alias of aliasesAt < 0 ? [] : termsOf(cells[aliasesAt])) add(alias, key, false);
    for (const retired of retiredAt < 0 ? [] : termsOf(cells[retiredAt])) add(retired, key, true);
  }
  return terms;
}

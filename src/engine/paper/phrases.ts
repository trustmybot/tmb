// Matching a list of phrases against prose: whole words, case ignored, any run of whitespace between a
// phrase's words, and the longest phrase first where two overlap, so "not publicly available" is not read
// as "publicly available" too.

/** A phrase of the list found in a text: the list's entry, the text as written and where it starts and ends. */
export type PhraseMatch<Entry> = { entry: Entry; written: string; start: number; end: number };

function phrasePattern(phrase: string): RegExp {
  const escaped = phrase.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?<![\\p{L}\\p{N}-])${escaped}(?![\\p{L}\\p{N}-])`, "giu");
}

/** Each entry's phrases found in `text`, longest first where two overlap, in written order. */
export function longestPhrases<Entry>(text: string, entries: readonly Entry[], phrasesOf: (entry: Entry) => readonly string[]): PhraseMatch<Entry>[] {
  const found = entries.flatMap((entry) =>
    phrasesOf(entry).flatMap((phrase) => [...text.matchAll(phrasePattern(phrase))].map((match) => ({ entry, written: match[0].replace(/\s+/g, " "), start: match.index, end: match.index + match[0].length }))),
  );
  found.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const kept: PhraseMatch<Entry>[] = [];
  for (const match of found) if (!kept.some((held) => held.start < match.end && match.start < held.end)) kept.push(match);
  return kept.sort((a, b) => a.start - b.start);
}

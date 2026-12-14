// The words that make a sentence a claim (PAPER_REVIEW.md section 3, Example 3). A prose sentence
// holding a number or one of these words must carry a claim tag. The lists are fixed on purpose:
// code alone decides which sentences are claims.

export const COMPARATIVES = ["lower", "higher", "lowest", "highest", "most", "least", "fewer", "more", "better", "worse"] as const;
export const QUANTIFIERS = ["all", "every", "none", "no", "little", "few", "most", "always", "never"] as const;
export const STATISTICAL_WORDS = ["significant", "significantly", "confirmatory", "exploratory", "non-inferior", "correlated"] as const;
export const RECOMMENDATION_VERBS = ["should", "must", "recommend", "recommends"] as const;

/** The marker a sentence holding any number is reported with. */
export const NUMBER_MARKER = "a number";

const MARKER_WORDS = [...new Set<string>([...COMPARATIVES, ...QUANTIFIERS, ...STATISTICAL_WORDS, ...RECOMMENDATION_VERBS])];
const WORD = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu;

/** The claim markers in a sentence, in the order they first occur; `holdsNumber` adds the number marker first. */
export function claimMarkers(sentence: string, holdsNumber: boolean): string[] {
  const found = new Set<string>(holdsNumber ? [NUMBER_MARKER] : []);
  for (const match of sentence.matchAll(WORD)) {
    const word = match[0].toLowerCase();
    if (MARKER_WORDS.includes(word)) found.add(word);
  }
  return [...found];
}

/** The words that negate a sentence's claim (PAPER_REVIEW.md section 8); a word ending in n't negates too. */
export const NEGATIONS = ["not", "no", "never", "neither", "nor", "without", "cannot"] as const;
const CONTRACTED_NEGATION = /^[\p{L}]+n['’]t$/u;
const WORD_OR_CONTRACTION = /[\p{L}\p{N}]+(?:['’][\p{L}]+)?(?:-[\p{L}\p{N}]+)*/gu;

/** The negation words of a sentence, lower-cased, in the order they first occur. */
export function negationWords(sentence: string): string[] {
  const found = new Set<string>();
  for (const match of sentence.matchAll(WORD_OR_CONTRACTION)) {
    const word = match[0].toLowerCase();
    if ((NEGATIONS as readonly string[]).includes(word) || CONTRACTED_NEGATION.test(word)) found.add(word);
  }
  return [...found];
}

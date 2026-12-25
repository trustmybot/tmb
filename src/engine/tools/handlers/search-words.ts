// The everyday words an area or a concept is searched by: the limits their inputs state and hold, and how
// they are stored, at the end of the text code-graph keeps, since it has no field for them.
import { holdsSearchTerms, joinSearchTerms, wordCount } from "../../../topic-search.ts";
import { HandlerError } from "../errors.ts";

/** The most words search_terms holds, for an area and for a concept. */
export const SEARCH_TERMS_WORDS_MAX = 25;
/** The most words of one of a concept's questions. */
export const QUESTION_WORDS_MAX = 15;
/** The most questions of a concept. */
export const QUESTIONS_MAX = 2;

/** Refuses a `field` of more than `most` words, saying how many it has. */
export function requireWordsWithin(field: string, text: string, most: number): void {
  const count = wordCount(text);
  if (count > most) throw new HandlerError("invalid_input", `${field} has ${count} words, and at most ${most} are taken; keep the likeliest`);
}

/** `text` with the search words as code-graph stores them, or a refusal of words that could not be read apart again. */
export function withSearchWords(text: string, searchTerms: string): string {
  const joined = holdsSearchTerms(searchTerms) ? null : joinSearchTerms(text, searchTerms);
  if (joined === null) throw new HandlerError("invalid_input", 'search_terms is one list: words and phrases with commas between them, no sentence end before the last, and without "Also asked as:"');
  return joined;
}

// How onboard words and orders a question's options: a detail as a sentence, and the stored
// option first, then the recommended one.
import type { QuestionOption } from "./questionnaire.ts";

export function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The most options one of onboard's questions shows, so that no host splits it over several. */
export const MAX_OPTIONS = 4;

/** The stored option first, then the recommended one, then the rest in the order given. */
export function inOrder(options: QuestionOption[]): QuestionOption[] {
  const rank = (option: QuestionOption) => (option.stored ? 0 : option.recommended ? 1 : 2);
  return options.map((option, at) => ({ option, at })).sort((a, b) => rank(a.option) - rank(b.option) || a.at - b.at).map(({ option }) => option);
}

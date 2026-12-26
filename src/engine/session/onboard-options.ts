// How onboard words and orders a question's options: a detail as a sentence, and the stored
// option first, then the recommended one, or the other way round.
import type { QuestionOption } from "./questionnaire.ts";

export function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The stored option first, then the recommended one, then the rest in the order given. */
export function inOrder(options: QuestionOption[]): QuestionOption[] {
  return ranked(options, (option) => (option.stored ? 0 : option.recommended ? 1 : 2));
}

/** The recommended option first, then the stored one, then the rest in the order given. */
export function recommendedFirst(options: QuestionOption[]): QuestionOption[] {
  return ranked(options, (option) => (option.recommended ? 0 : option.stored ? 1 : 2));
}

function ranked(options: QuestionOption[], rank: (option: QuestionOption) => number): QuestionOption[] {
  return options.map((option, at) => ({ option, at })).sort((a, b) => rank(a.option) - rank(b.option) || a.at - b.at).map(({ option }) => option);
}


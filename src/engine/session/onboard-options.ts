// How onboard words and orders a question's options: a detail as a sentence, and the stored
// option first, then the recommended one.
import type { QuestionOption } from "./questionnaire.ts";

export function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The stored option first, then the recommended one, then the rest in the order given. */
export function inOrder(options: QuestionOption[]): QuestionOption[] {
  const rank = (option: QuestionOption) => (option.stored ? 0 : option.recommended ? 1 : 2);
  return options.map((option, at) => ({ option, at })).sort((a, b) => rank(a.option) - rank(b.option) || a.at - b.at).map(({ option }) => option);
}

/** At most this many values are shown on a card; the rest are counted. */
export const SHOWN_VALUES = 5;

/** Values as one list, the first SHOWN_VALUES of them and a count of the rest, as "a, b and 3 more". */
export function shortList(values: readonly string[], shown: number = SHOWN_VALUES): string {
  const listed = values.slice(0, shown);
  const rest = values.length - listed.length;
  if (rest > 0) return `${listed.join(", ")} and ${rest} more`;
  return listed.length < 2 ? listed.join("") : `${listed.slice(0, -1).join(", ")} and ${listed.at(-1)}`;
}

/** An option's benefit and cost, each a short line, and the detail that joins them. */
export function tradeOff(benefit: string, cost: string): { benefit: string; cost: string; detail: string } {
  return { benefit, cost, detail: `${benefit} ${cost}` };
}

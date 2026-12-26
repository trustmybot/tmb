// How a tool hands the planner a questionnaire and reads the answers back: laid out for the host's
// question UI, or as numbered text where there is none or it cannot be used.
import { type Answers, askAsText, numbersAsValues, type Questionnaire, withoutNumbers } from "../../session/index.ts";
import type { OperationContext } from "./common.ts";
import type { FieldSchema } from "../input.ts";

/** The input that asks for the numbered text on a host with a question UI. */
export const AS_TEXT_FIELD: FieldSchema = { type: "boolean", description: "Numbered text, for when your question tool is missing or refused." };

export function isAskedAsText(context: OperationContext, asText: boolean | undefined): boolean {
  return asText === true || context.questionUi === undefined;
}

/** The questionnaire as the planner shows it; the session remembers the form, and the numbers of a text. */
export function askedOf(questionnaire: Questionnaire, context: OperationContext, asText: boolean | undefined): unknown {
  const numbered = isAskedAsText(context, asText);
  const shown = { asText: numbered, numbered: new Map(context.shownQuestions?.get(questionnaire.name)?.numbered) };
  for (const { id, options } of questionnaire.questions) {
    if (numbered) shown.numbered.set(id, options.map((option) => option.value));
    else shown.numbered.delete(id);
  }
  context.shownQuestions?.set(questionnaire.name, shown);
  return numbered ? askAsText(questionnaire) : context.questionUi!.layOut(questionnaire);
}

/** The questionnaire laid out again in the form the session last showed it. */
export function askedAgain(questionnaire: Questionnaire, context: OperationContext): unknown {
  return askedOf(questionnaire, context, context.shownQuestions?.get(questionnaire.name)?.asText);
}

/** A JSON number as the text a question UI gives. */
function numbersAsText(answer: unknown): unknown {
  if (Array.isArray(answer)) return answer.map(numbersAsText);
  return typeof answer === "number" ? String(answer) : answer;
}

/**
 * The answers by question id. A number is read as an option only by the numbered text the session last
 * showed the question as. Throws AnswerError for a number with no such text, and for an answer the
 * question UI cannot place.
 */
export function answersById(questionnaire: Questionnaire, given: Record<string, unknown>, context: OperationContext): Record<string, unknown> {
  const texts = Object.fromEntries(Object.entries(given).map(([key, answer]) => [key, numbersAsText(answer)]));
  const read: Record<string, unknown> | Answers = context.questionUi === undefined ? texts : context.questionUi.readAnswers(questionnaire, texts);
  const numbered = context.shownQuestions?.get(questionnaire.name)?.numbered;
  return Object.fromEntries(
    Object.entries(read).map(([id, answer]) => {
      const question = questionnaire.questions.find((candidate) => candidate.id === id);
      if (question === undefined) return [id, answer];
      const values = numbered?.get(id);
      return [id, values === undefined ? withoutNumbers(question, answer) : numbersAsValues(question, answer, values)];
    }),
  );
}

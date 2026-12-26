// How a tool hands the planner a questionnaire and reads the answers back: laid out for the host's
// question UI, or as numbered text where there is none or it cannot be used.
import { type Answers, askAsText, numbersAsValues, type Questionnaire } from "../../session/index.ts";
import type { OperationContext } from "./common.ts";
import type { FieldSchema } from "../input.ts";

/** The input that asks for the numbered text on a host with a question UI. */
export const AS_TEXT_FIELD: FieldSchema = { type: "boolean", description: "Numbered text, for when your question tool is missing or refused." };

export function isAskedAsText(context: OperationContext, asText: boolean | undefined): boolean {
  return asText === true || context.questionUi === undefined;
}

/** The questionnaire as the planner shows it; the session remembers its options, for the numbers in the answers. */
export function askedOf(questionnaire: Questionnaire, context: OperationContext, asText: boolean | undefined): unknown {
  for (const { id, options } of questionnaire.questions) context.shownOptions?.set(id, options.map((option) => option.value));
  return isAskedAsText(context, asText) ? askAsText(questionnaire) : context.questionUi!.layOut(questionnaire);
}

/** A JSON number as the text a question UI gives. */
function numbersAsText(answer: unknown): unknown {
  if (Array.isArray(answer)) return answer.map(numbersAsText);
  return typeof answer === "number" ? String(answer) : answer;
}

/** The answers by question id, whichever form was shown, each option's number read as that option. Throws AnswerError for one the question UI cannot place. */
export function answersById(questionnaire: Questionnaire, given: Record<string, unknown>, context: OperationContext): Record<string, unknown> {
  const texts = Object.fromEntries(Object.entries(given).map(([key, answer]) => [key, numbersAsText(answer)]));
  const read: Record<string, unknown> | Answers = context.questionUi === undefined ? texts : context.questionUi.readAnswers(questionnaire, texts);
  return Object.fromEntries(
    Object.entries(read).map(([id, answer]) => {
      const question = questionnaire.questions.find((candidate) => candidate.id === id);
      return [id, question === undefined ? answer : numbersAsValues(question, answer, context.shownOptions?.get(id))];
    }),
  );
}

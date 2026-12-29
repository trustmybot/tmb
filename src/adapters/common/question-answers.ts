// What the hosts' question UIs share: a question's words, the "none of these" option, and an answer's
// key and typed text read back. Each host's limits stay in its own adapter.
import { AnswerError, type Answers, cardMarksOf, DETAIL, foundSentence, type Question, type Questionnaire, type QuestionOption, refusedAnswer } from "../../engine/index.ts";

/** The option added beside those of a question that cannot be shown with its own alone. */
export const NOT_HERE = "None of these";

/** What NOT_HERE says on a question whose one option needs a second beside it. */
export const LEAVE_AS_IS = "Leave this as it is.";

export function isNotHere(text: string): boolean {
  return text.trim().toLowerCase() === NOT_HERE.toLowerCase();
}

/** The refusal of NOT_HERE picked beside another answer. */
export function notHereAlone(question: Question): AnswerError {
  return new AnswerError(`${question.topic}: "${NOT_HERE}" is picked alone, not with another answer.`);
}

/** The question as one text: what tmb does here, what it found, then the decision. */
export function questionText(question: Question, found: string): string {
  return [question.leadIn, found, question.question].filter((piece) => piece !== "").join(" ");
}

/** The question as one text, which says what to type where it has no option. */
export function askedText(question: Question): string {
  const text = questionText(question, foundSentence(question));
  return question.options.length > 0 ? text : `${text} Type ${question.other ?? "your answer"}.`;
}

/** An option's label and its detail, where one text holds both. */
export const withDetail = (label: string, detail: string): string => (detail === "" ? label : `${label}${DETAIL}${detail}`);

/** An option as one text, each of its marks apart before it. */
function shownOption({ label, detail, recommended, stored }: QuestionOption): string {
  return [cardMarksOf({ recommended }), cardMarksOf({ stored }), withDetail(label, detail)].filter((part) => part !== "").join(" ");
}

/** A question's options, each as one text, the recommended one first. */
export function shownOptions({ options }: Question): string[] {
  return [...options.filter((option) => option.recommended), ...options.filter((option) => !option.recommended)].map(shownOption);
}

/** The answer to a question with no option, as typed. */
export function typedTexts(answer: unknown): string[] {
  const texts = Array.isArray(answer) ? answer : [answer];
  return texts.map((text) => (typeof text === "string" ? text : JSON.stringify(text)));
}

/**
 * The id of the one question whose own sentence `key` holds: the rest of the text it was shown with,
 * such as what tmb found, may differ by the time its answer comes.
 */
export function idAsked(questionnaire: Questionnaire, key: string): string | undefined {
  const asked = questionnaire.questions.filter((question) => key.includes(question.question));
  return asked.length === 1 ? asked[0]!.id : undefined;
}

/** The refusal of an answer whose key names no question. */
export function unknownKey(questionnaire: Questionnaire): AnswerError {
  const ids = questionnaire.questions.map((question) => question.id).join(", ");
  return new AnswerError(`an answer is under neither the text nor the id of a question on the cards; pass each answer under its question's text, exactly as the card had it, or under its id: ${ids}. What it was under is not repeated here, as it may be a key pasted by mistake.`);
}

/** The values read for each question, by its id, as its answer. A pick-several question with none is answered with its own "none", where it has one. */
export function answersOf(questionnaire: Questionnaire, read: ReadonlyMap<string, string[]>): Answers {
  const answers: Answers = {};
  for (const [id, values] of read) {
    const question = questionnaire.questions.find((candidate) => candidate.id === id)!;
    if (question.kind === "pick_several") {
      const none = question.options.find((option) => option.clears);
      if (values.length > 0) answers[id] = values;
      else if (none !== undefined) answers[id] = [none.value];
    } else if (values.length > 1) {
      throw refusedAnswer(question, "the question takes one answer, and several were given to");
    } else if (values.length === 1) {
      answers[id] = values[0]!;
    }
  }
  return answers;
}

/** The answers of a UI that shows each question once, under its askedText: each is given under that text or the question's id, and `valuesOf` reads the values in it. */
export function answersUnder(questionnaire: Questionnaire, given: Record<string, unknown>, valuesOf: (question: Question, answer: unknown) => string[]): Answers {
  const { questions } = questionnaire;
  const read = new Map<string, string[]>();
  for (const [key, answer] of Object.entries(given)) {
    const asked = questions.find((question) => question.id === key || askedText(question) === key) ?? questions.find((question) => question.id === idAsked(questionnaire, key));
    if (asked === undefined) throw unknownKey(questionnaire);
    const values = valuesOf(asked, answer);
    if (values.length > 0) read.set(asked.id, [...(read.get(asked.id) ?? []), ...values]);
  }
  return answersOf(questionnaire, read);
}

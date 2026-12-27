// What the hosts' question UIs share: a question's words, the "none of these" option, and an answer's
// key, labels and typed text read back. Each host's limits and marks stay in its own adapter.
import { AnswerError, type Answers, joinedAnswer, joinedLabels, type Question, type Questionnaire, type QuestionOption, refusedAnswer } from "../../engine/index.ts";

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

/** An option as a UI shows it: its text there, and that text without the marks on it. */
export type ShownOption = { label: string; unmarked: string; option: QuestionOption };

/**
 * The option a picked or typed text names: the one it matches exactly as shown, else by its value, its label
 * or its unmarked text, else one of those in another case. `bare` is the text without a mark.
 */
export function optionNamed(shown: readonly ShownOption[], text: string, bare: string): QuestionOption | undefined {
  const inAnyCase = shown.filter(({ option }) => !option.whole);
  const lower = bare.toLowerCase();
  const named =
    shown.find(({ label }) => label === text) ??
    shown.find(({ option, unmarked }) => option.value === bare || option.label === bare || unmarked === bare) ??
    inAnyCase.find(({ label }) => label.toLowerCase() === text.toLowerCase()) ??
    inAnyCase.find(({ option }) => option.value.toLowerCase() === lower) ??
    inAnyCase.find(({ option, unmarked }) => option.label.toLowerCase() === lower || unmarked.toLowerCase() === lower);
  return named?.option;
}

/**
 * The texts given for a question: one, a list, or in a pick-several question one text that joins the picks,
 * and a typed text, with commas (joinedAnswer). `named` gives the option a text names, `isMarked` whether it has a mark.
 */
export function pickedTexts(question: Question, given: unknown, named: (text: string) => unknown, isMarked: (text: string) => boolean): string[] {
  if (typeof given === "string") return joinedAnswer(question, given, named, isMarked);
  if (!Array.isArray(given)) throw refusedAnswer(question);
  return given.flatMap((text) => {
    if (typeof text !== "string") throw refusedAnswer(question);
    return question.kind === "pick_several" ? (joinedLabels(text, (label) => named(label) !== undefined) ?? [text]) : [text];
  });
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

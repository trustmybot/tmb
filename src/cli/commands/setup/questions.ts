// A questionnaire on a terminal: one question at a time, as numbered choices. The recommended or
// stored answer is 1 and Enter takes it. Nothing here words a question or touches the record.
import { type Answer, AnswerError, type Answers, checkAnswer, defaultAnswer, foundSentence, optionMark, type Question, unansweredAnswer } from "../../../engine/index.ts";
import type { Ask } from "../../program/index.ts";

/** Checks one answer against its question and returns it as it is stored; throws AnswerError. */
export type Check = (question: Question, given: unknown) => Answer;

/** The numbers a line names, each an option's place in the list; null when the line is not only numbers. */
function numbers(line: string): number[] | null {
  const tokens = line.split(",").map((token) => token.trim());
  return tokens.every((token) => /^\d+$/.test(token)) ? tokens.map(Number) : null;
}

function optionAt(question: Question, place: number): string {
  const option = question.options[place - 1];
  if (option === undefined) throw new AnswerError(`${place} is not a number in the list; the numbers are 1 to ${question.options.length}.`);
  return option.value;
}

/** How Enter's answer reads in the prompt: the numbers of the options it takes. */
function enterTakes(question: Question, answer: Answer | null): string | null {
  if (answer === null) return null;
  const places = (Array.isArray(answer) ? answer : [answer]).map((value) => question.options.findIndex((option) => option.value === value) + 1);
  if (Array.isArray(answer) && answer.length === 0) return String(question.options.findIndex((option) => option.clears) + 1);
  return places.join(", ");
}

function show(question: Question, out: (line: string) => void): void {
  out("");
  out(`${question.topic}. ${question.leadIn}`);
  const found = foundSentence(question);
  if (found !== "") out(found);
  out(question.question);
  question.options.forEach((option, at) => {
    const mark = optionMark(option);
    out(`  ${at + 1}. ${option.label}${mark === null ? "" : ` (${mark})`}: ${option.detail}${option.reason === undefined ? "" : ` Recommended because ${option.reason}.`}`);
  });
}

function promptOf(question: Question, enter: string | null): string {
  const several = question.kind === "pick_several";
  const pick = question.options.length === 0 ? "" : several ? "Type the numbers, separated by commas" : "Type a number";
  const typed = question.other === null ? "" : `${pick === "" ? "Type" : ", or type"} ${question.other}`;
  return `${pick}${typed}${enter === null ? "" : `, or press Enter for ${enter}`}: `;
}

/** The lines typed after a first typed value in a pick-several question: more values or numbers, until an empty line. */
async function rest(ask: Ask, question: Question, first: string): Promise<string[]> {
  const values = [first];
  for (;;) {
    const line = (await ask(`Type another, or its number, or press Enter to finish: `))?.trim();
    if (!line) return values;
    const places = numbers(line);
    values.push(...(places === null ? [line] : places.map((place) => optionAt(question, place))));
  }
}

/** Asks one question until it has an answer the question takes. Null once input has ended. */
async function askOne(ask: Ask, question: Question, check: Check, out: (line: string) => void): Promise<{ answer: Answer | null } | null> {
  show(question, out);
  const enter = defaultAnswer(question);
  const prompt = promptOf(question, enterTakes(question, enter));
  for (;;) {
    const line = await ask(prompt);
    if (line === null) return null;
    const typed = line.trim();
    try {
      if (typed === "") {
        if (enter !== null) return { answer: enter };
        throw new AnswerError("This question has no answer Enter takes.");
      }
      const places = numbers(typed);
      if (places !== null) {
        const values = places.map((place) => optionAt(question, place));
        return { answer: check(question, question.kind === "pick_several" ? values : values.length === 1 ? values[0] : values) };
      }
      if (question.other === null && !question.options.some((option) => [option.value, option.label].some((name) => name.toLowerCase() === typed.toLowerCase()))) throw new AnswerError(`Answer with a number from the list, 1 to ${question.options.length}.`);
      // An option typed by its name is that option; other text is a value of the Human's own, and a pick-several question takes more.
      const named = question.options.some((option) => [option.value, option.label].some((name) => name.toLowerCase() === typed.toLowerCase()));
      return { answer: check(question, question.kind === "pick_several" ? (named ? [typed] : await rest(ask, question, typed)) : typed) };
    } catch (error) {
      if (!(error instanceof AnswerError)) throw error;
      out(error.message);
    }
  }
}

/** Whether a question is passed over, unasked and unanswered, given the answers so far. */
export type PassedOver = (question: Question, answers: Answers) => boolean;

/**
 * Walks the questions on a terminal, in order, and returns the answers by question id. With no
 * terminal, and from the question at which input ends, each question takes its default; one only
 * the Human may answer is left out, so what is stored stays. A question `passedOver` names, by the
 * answers before it, is not asked and has no answer.
 */
export async function walkQuestions(ask: Ask | null, questions: readonly Question[], out: (line: string) => void, check: Check = checkAnswer, passedOver: PassedOver = () => false): Promise<Answers> {
  const answers: Answers = {};
  let open = ask;
  for (const question of questions) {
    if (passedOver(question, answers)) continue;
    let answer: Answer | null;
    if (open === null) {
      answer = unansweredAnswer(question);
    } else {
      const asked = await askOne(open, question, check, out);
      if (asked === null) {
        open = null;
        out("Input ended, so this question and the ones after it take their defaults; the ones only you may answer stay as they are.");
        answer = unansweredAnswer(question);
      } else {
        answer = asked.answer;
      }
    }
    if (answer !== null) answers[question.id] = answer;
  }
  return answers;
}

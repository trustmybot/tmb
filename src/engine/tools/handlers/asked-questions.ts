// How a tool hands the planner a questionnaire and reads the answers back: laid out for the host's
// question UI, answered in a form the tool server showed, or as numbered text where neither can be used.
import { AnswerError, type Answers, askAsText, givenTexts, numbersAsValues, type Question, type Questionnaire, withoutNumbers } from "../../session/index.ts";
import { KEY_BELONGS, keyShapeRefusal, NOT_REPEATED } from "../../workspace/index.ts";
import type { Asking, FormAsking, OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import type { FieldSchema } from "../input.ts";

/** The input that asks for the numbered text on a host with a question UI. */
export const AS_TEXT_FIELD: FieldSchema = { type: "boolean", description: "Numbered text, for when your question tool is missing, refused or cancelled." };

function isAskedAsText(context: OperationContext, asText: boolean | undefined): boolean {
  return asText === true || context.questionUi === undefined;
}

/** Has the session remember the questions as it shows them, those of `numbered` as text. */
function remember({ name, questions }: Questionnaire, context: Shown, asText: boolean, numbered: readonly Question[]): void {
  const before = context.shownQuestions?.get(name)?.questions ?? [];
  const now = questions.map((question) => [question.id, { question, asText: numbered.includes(question) }] as const);
  context.shownQuestions?.set(name, { asText, questions: new Map([...before, ...now]) });
}

type Shown = Pick<OperationContext, "shownQuestions">;

function completed({ answer, step, within }: Asking, next: string, asked: { ask?: unknown; answers?: Answers }): unknown {
  const whole = { ...answer, ask: undefined, ...asked, [step.field]: next };
  return within === undefined ? whole : { ...within.beside, [within.field]: whole };
}

/** The tool's answer with its questions as the planner shows them, or with the user's answers where a form asked them. */
export async function withQuestions<Answer>(asking: Asking, context: OperationContext, asText: boolean | undefined): Promise<Answer> {
  const { questionnaire, form } = asking;
  if (asText !== true && context.askInForms !== undefined && form !== null && questionnaire.questions.length > 0) return (await context.askInForms({ ...asking, form })) as Answer;
  if (isAskedAsText(context, asText)) return withText(asking, context) as Answer;
  remember(questionnaire, context, false, []);
  return completed(asking, asking.step.ui, { ask: context.questionUi!.layOut(questionnaire) }) as Answer;
}

/** The tool's answer with every question as numbered text; `said` goes before what the planner does next. */
export function withText(asking: Asking, context: Shown, said = ""): unknown {
  const { questionnaire } = asking;
  remember(questionnaire, context, true, questionnaire.questions);
  return completed(asking, `${said}${asking.step.text}`, { ask: askAsText(questionnaire) });
}

const REST_AS_TEXT = "The form could not ask the questions in ask: show the user their text as it is, and pass their answers in the same call, each under its question's id. ";

/** Throws the refusal of answers of which one has the shape of a key, naming its question and never the text. */
function refuseKeys({ questions }: Questionnaire, answers: Answers): void {
  const keyed = questions.find(({ id }) => keyShapeRefusal(answers[id]) !== null);
  if (keyed === undefined) return;
  throw new HandlerError("refused", `the answer to "${keyed.topic}" has the shape of a key; ${KEY_BELONGS}; ${NOT_REPEATED}. No answer from the form is kept: tell the user so, then ask again`);
}

/** The tool's answer with what the user answered in a form, and the questions no form could ask as numbered text. */
export function withFormAnswers(asking: FormAsking, context: Shown, answers: Answers, notAsked: readonly Question[]): unknown {
  const { questionnaire, form } = asking;
  if (form.refusesKeys === true) refuseKeys(questionnaire, answers);
  remember(questionnaire, context, false, notAsked);
  if (notAsked.length === 0) return completed(asking, form.answered, { answers });
  return completed(asking, `${REST_AS_TEXT}${form.answered}`, { answers, ask: askAsText({ ...questionnaire, questions: [...notAsked] }) });
}

/** Whether the session last showed the questionnaire as numbered text, so it is asked again the same way. */
export function lastAsText({ name }: Questionnaire, context: Shown): boolean | undefined {
  return context.shownQuestions?.get(name)?.asText;
}

/** The questionnaire an answer is read against: each question as the session last showed it, or as it is now where it showed none. */
export function asShown({ name, questions }: Questionnaire, context: Shown): Questionnaire {
  const shown = context.shownQuestions?.get(name)?.questions;
  return { name, questions: questions.map((question) => shown?.get(question.id)?.question ?? question) };
}

/** A JSON number as the text a question UI gives. */
function numbersAsText(answer: unknown): unknown {
  if (Array.isArray(answer)) return answer.map(numbersAsText);
  return typeof answer === "number" ? String(answer) : answer;
}

/** The answers of a host with no question UI, each under its question's id, read as the texts it holds. */
function readWithoutUi({ questions }: Questionnaire, given: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(given).map(([id, answer]) => {
      const question = questions.find((candidate) => candidate.id === id);
      if (question === undefined) return [id, answer];
      const texts = givenTexts(question, answer);
      return [id, typeof answer === "string" && texts.length === 1 ? answer : texts];
    }),
  );
}

/**
 * The answers by question id, each read against its question as the session last showed it. A number is read
 * as an option only where that was as numbered text. Throws AnswerError for a number with no such text, and for an answer the
 * question UI cannot place.
 */
export function answersById(present: Questionnaire, given: Record<string, unknown>, context: OperationContext): Record<string, unknown> {
  const questionnaire = asShown(present, context);
  const texts = Object.fromEntries(Object.entries(given).map(([key, answer]) => [key, numbersAsText(answer)]));
  const read: Record<string, unknown> | Answers = context.questionUi === undefined ? readWithoutUi(questionnaire, texts) : context.questionUi.readAnswers(questionnaire, texts);
  const shown = context.shownQuestions?.get(questionnaire.name)?.questions;
  return Object.fromEntries(
    Object.entries(read).map(([id, answer]) => {
      const question = questionnaire.questions.find((candidate) => candidate.id === id);
      if (question === undefined) return [id, answer];
      return [id, shown?.get(id)?.asText === true ? numbersAsValues(question, answer) : withoutNumbers(question, answer)];
    }),
  );
}

/** The answers given for one question, as they were given, or under a key that names none. */
export type GivenFor = { id: string | null; given: Record<string, unknown> };

/** A text no question has as an option, given under a key to learn which question the key names. */
const PROBE = "x";

/** The answers sorted by the question their key names, so that one that cannot be read leaves the others: a question split over several cards has several keys. */
export function byQuestion(questionnaire: Questionnaire, given: Record<string, unknown>, { questionUi }: OperationContext): GivenFor[] {
  const idUnder = (key: string): string | null => {
    if (questionnaire.questions.some(({ id }) => id === key)) return key;
    try {
      return Object.keys(questionUi?.readAnswers(questionnaire, { [key]: PROBE }) ?? {})[0] ?? null;
    } catch (error) {
      if (error instanceof AnswerError) return null;
      throw error;
    }
  };
  const sorted: GivenFor[] = [];
  for (const [key, answer] of Object.entries(given)) {
    const id = idUnder(key);
    const same = id === null ? undefined : sorted.find((one) => one.id === id);
    if (same === undefined) sorted.push({ id, given: { [key]: answer } });
    else same.given[key] = answer;
  }
  return sorted;
}

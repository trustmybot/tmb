// "Ask the Human" on Antigravity: a questionnaire laid out as the questions agy's ask_question tool
// takes, and that tool's answers read back by question. The tool's name and limits live in host.ts.
import { type Answers, cardMarksOf, DETAIL, foundSentence, givenTexts, offeredOption, type Question, type Questionnaire, type QuestionOption, type QuestionUi, unofferedValue } from "../../engine/index.ts";
import { answersOf, idAsked, isNotHere, LEAVE_AS_IS, NOT_HERE, notHereAlone, questionText, typedTexts, unknownKey } from "../common/index.ts";
import { ASK_TOOL } from "./host.ts";

/** One question, as ask_question takes it. */
export type AskedQuestion = { question: string; options: string[]; is_multi_select: boolean };
/** A whole questionnaire for Antigravity: `questions` is the argument of one ask_question call. */
export type AskQuestionLayout = {
  tool: string;
  how: string;
  questions: AskedQuestion[];
  /** Questions with no option to offer: asked in a plain message, each answered with what the Human types. */
  in_a_message: { question: string }[];
  /** Each question's text, and its stable id, which keys its answer even when the text changes. */
  ids: Record<string, string>;
};

const HOW =
  `Call ${ASK_TOOL.name} once, with questions exactly as they are, and ask each question of in_a_message in a plain message. ` +
  "Pass each answer under its question's text or under its id in ids: the option's text as the tool gives it, a list when several are picked, or what the user typed. " +
  "Leave a question the user skipped out of the answers: nothing is stored for it, and tmb asks it again. " +
  `When ${ASK_TOOL.name} is missing, refused or cancelled, nothing is answered: call the tool that gave you these questions again with as_text, and show the user that text.`;

const withDetail = (label: string, detail: string): string => (detail === "" ? label : `${label}${DETAIL}${detail}`);

const NOT_HERE_TEXT = withDetail(NOT_HERE, LEAVE_AS_IS);

/** An option as one text, each of its marks apart before it. */
function shownOption({ label, detail, recommended, stored }: QuestionOption): string {
  return [cardMarksOf({ recommended }), cardMarksOf({ stored }), withDetail(label, detail)].filter((part) => part !== "").join(" ");
}

/** A question's options as the tool shows them, the recommended one first, as the tool asks for. */
function shownOptions({ options }: Question): string[] {
  return [...options.filter((option) => option.recommended), ...options.filter((option) => !option.recommended)].map(shownOption);
}

function textOf(question: Question): string {
  const text = questionText(question, foundSentence(question));
  return question.options.length > 0 ? text : `${text} Type ${question.other ?? "your answer"}.`;
}

function askedQuestion(question: Question): AskedQuestion {
  const options = shownOptions(question);
  if (options.length < ASK_TOOL.minOptions) options.push(NOT_HERE_TEXT);
  return { question: textOf(question), options, is_multi_select: question.kind === "pick_several" };
}

const isNone = (text: string): boolean => isNotHere(text) || text.trim().toLowerCase() === NOT_HERE_TEXT.toLowerCase();

/** The values the Human picked or typed for a question; none when they picked "none of these". */
function valuesOf(question: Question, given: unknown): string[] {
  if (question.options.length === 0) return typedTexts(given);
  const texts = givenTexts(question, given, (text) => (isNone(text) ? NOT_HERE : offeredOption(question, text)));
  const picked = texts.filter((text) => !isNone(text));
  if (picked.length > 0 && picked.length < texts.length) throw notHereAlone(question);
  return picked.map((text) => offeredOption(question, text)?.value ?? unofferedValue(question, text));
}

export const askQuestion: QuestionUi = {
  layOut({ questions }: Questionnaire): AskQuestionLayout {
    return {
      tool: ASK_TOOL.name,
      how: HOW,
      questions: questions.filter(({ options }) => options.length > 0).map(askedQuestion),
      in_a_message: questions.filter(({ options }) => options.length === 0).map((question) => ({ question: textOf(question) })),
      ids: Object.fromEntries(questions.map((question) => [textOf(question), question.id])),
    };
  },

  readAnswers(questionnaire: Questionnaire, given: Record<string, unknown>): Answers {
    const { questions } = questionnaire;
    const read = new Map<string, string[]>();
    for (const [key, answer] of Object.entries(given)) {
      const asked = questions.find((question) => question.id === key || textOf(question) === key) ?? questions.find((question) => question.id === idAsked(questionnaire, key));
      if (asked === undefined) throw unknownKey(questionnaire);
      const values = valuesOf(asked, answer);
      if (values.length > 0) read.set(asked.id, [...(read.get(asked.id) ?? []), ...values]);
    }
    return answersOf(questionnaire, read);
  },
};

/** Whether this tmb runs inside an Antigravity session: never known, as no variable agy sets for the commands it runs has been seen. */
export function inSession(_env: NodeJS.ProcessEnv): boolean {
  return false;
}

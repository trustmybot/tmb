// "Ask the Human" on Codex: a questionnaire laid out as the questions Codex's request_user_input_async
// takes, and its replies read back by question. The tool's name and facts live in host.ts.
import { type Answers, givenTexts, offeredOption, type Question, type Questionnaire, type QuestionUi, unofferedValue } from "../../engine/index.ts";
import { answersUnder, askedText, shownOptions, typedTexts } from "../common/index.ts";
import { ASK_TOOL, ASK_WAIT_MS } from "./host.ts";

/** One question, as request_user_input_async takes it; without options the user types a text. */
export type CodexQuestion = { title: string; options?: string[] };
/** A whole questionnaire for Codex: `questions` is the argument of one request_user_input_async call. */
export type AskUserLayout = {
  tool: string;
  how: string;
  questions: CodexQuestion[];
  /** Each question's title, and its stable id, which keys its answer even when the title changes. */
  ids: Record<string, string>;
};

const HOW =
  "In a terminal, Codex folds the card into one line, which names the key that opens it, Shift+Left by default: before you ask there, tell the user so. " +
  `Call ${ASK_TOOL.name} once, with questions exactly as they are. Stay in this turn and wait with ${ASK_TOOL.waitTool} of ${ASK_WAIT_MS} ms (${ASK_TOOL.waitMinutes} minutes), which ends early when a reply arrives as a message. ` +
  "A reply may answer only some of the questions, as in a terminal each answer comes as its own message: while any is open, sleep again for the same time. " +
  "Pass each answer, as it is, under its question or under that question's id in ids. " +
  "Leave a question the user skipped out of the answers: nothing is stored for it, and tmb asks it again. A question still open is not skipped. " +
  `When ${ASK_TOOL.name} is missing or refused, or a wait ends with no new reply, do not end the turn yet: pass the answers that came, call the tool that gave you these questions again with as_text, with only the open ids where it takes ask, and show the user that numbered text whole, every question with its options.`;

const takesSeveralPicks = ({ kind, options }: Question): boolean => kind === "pick_several" && options.length > 0;

function askedQuestion(question: Question): CodexQuestion {
  const title = askedText(question);
  return question.options.length === 0 ? { title } : { title, options: shownOptions(question) };
}

/** The values the user picked or typed for a question. */
function valuesOf(question: Question, given: unknown): string[] {
  if (question.options.length === 0) return typedTexts(given);
  return givenTexts(question, given).map((text) => offeredOption(question, text)?.value ?? unofferedValue(question, text));
}

export const requestUserInput: QuestionUi = {
  layOut({ questions }: Questionnaire): AskUserLayout | null {
    if (questions.some(takesSeveralPicks)) return null;
    return {
      tool: ASK_TOOL.name,
      how: HOW,
      questions: questions.map(askedQuestion),
      ids: Object.fromEntries(questions.map((question) => [askedText(question), question.id])),
    };
  },

  readAnswers(questionnaire: Questionnaire, given: Record<string, unknown>): Answers {
    return answersUnder(questionnaire, given, valuesOf);
  },
};

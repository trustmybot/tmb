// The planner's own questions to the user, on a host the tool server asks in forms for. The planner words
// them and records what comes of the answers; nothing is stored here.
import { type Actor, PLANNER_ROLE, type Store } from "../../record/index.ts";
import { type Answers, oneLineText, type Question } from "../../session/index.ts";
import { AS_TEXT_FIELD, withQuestions } from "./asked-questions.ts";
import type { OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";

/** The most questions of its own the planner asks at once. Setup's questions have their own limit. */
export const PLANNER_QUESTIONS_MAX = 4;
/** The most options of one of them. */
export const PLANNER_OPTIONS_MAX = 4;
/**
 * The most each text of a question may take, in columns of a terminal, where a wide character takes two: a form shows
 * them in a window of 80, so a question has about three lines, and an option with its detail two at most.
 */
export const PLANNER_TEXT_MAX = { topic: 24, question: 240, label: 30, detail: 100 } as const;

const TEXT = { type: "string", pattern: NOT_BLANK } as const;

export const questionAskUserSchema: InputSchema = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      description:
        `topic: a few words, its own for each question, which its answer comes under. options: two to ${PLANNER_OPTIONS_MAX}, each with its detail in one clause, at most one recommended; none for a typed answer. typed: true also takes an answer the user writes. At most ${PLANNER_TEXT_MAX.topic} columns for a topic, ${PLANNER_TEXT_MAX.question} for a question, ${PLANNER_TEXT_MAX.label} for a label, ${PLANNER_TEXT_MAX.detail} for a detail: background goes in your message before the call.`,
      minItems: 1,
      maxItems: PLANNER_QUESTIONS_MAX,
      items: {
        type: "object",
        properties: {
          topic: TEXT,
          question: TEXT,
          options: {
            type: "array",
            items: { type: "object", properties: { label: TEXT, detail: TEXT, recommended: { type: "boolean" } }, required: ["label", "detail"], additionalProperties: false },
          },
          typed: { type: "boolean" },
        },
        required: ["topic", "question"],
        additionalProperties: false,
      },
    },
    as_text: AS_TEXT_FIELD,
  },
  required: ["questions"],
  additionalProperties: false,
};

type GivenOption = { label: string; detail: string; recommended?: boolean };
type GivenQuestion = { topic: string; question: string; options?: GivenOption[]; typed?: boolean };

/** `answers`, by topic, where a form asked; else `ask`, the questions to show. */
export type QuestionAskUserResult = { ask?: unknown; answers?: Answers; then: string };

const ANSWERED = "The user answered in a form: answers holds what they picked or typed, by topic. Go on with it as it is. Nothing is recorded: record a decision yourself.";
const AS_TEXT = "Ask in your message now: show the user the text in ask as it is, and never say that a card or a form was shown. A number they answer is that option of its question.";
const WITH_UI = "Show the user the questions in ask with your question tool now, and say they were shown only once an answer is back.";

function refused(problem: string): HandlerError {
  return new HandlerError("invalid_input", `question_ask_user: ${problem}. Nothing was asked.`);
}

function firstRepeated(texts: readonly string[]): string | undefined {
  const keys = texts.map((text) => oneLineText(text).toLowerCase());
  return texts.find((_, at) => keys.indexOf(keys[at]!) < at);
}

const BACKGROUND = "put the background in your message before the call";

/** Refuses the first text of a question that is blank without its control characters or too long for a form, or its options where they are too many, naming it by its place. */
function checkTexts({ topic, question, options = [] }: GivenQuestion, at: number): void {
  const of = `question ${at + 1}`;
  if (options.length > PLANNER_OPTIONS_MAX) throw refused(`${of} has ${options.length} options, over the limit of ${PLANNER_OPTIONS_MAX}; ask for the main choice, and ${BACKGROUND}`);
  const texts: [string, string, keyof typeof PLANNER_TEXT_MAX][] = [
    [`the topic of ${of}`, topic, "topic"],
    [`the text of ${of}`, question, "question"],
    ...options.flatMap(({ label, detail }, option): [string, string, keyof typeof PLANNER_TEXT_MAX][] => [
      [`the label of option ${option + 1} of ${of}`, label, "label"],
      [`the detail of option ${option + 1} of ${of}`, detail, "detail"],
    ]),
  ];
  for (const [name, text, kind] of texts) {
    const shown = oneLineText(text);
    if (shown === "") throw refused(`${name} is blank; write it out`);
    const columns = Bun.stringWidth(shown);
    if (columns > PLANNER_TEXT_MAX[kind]) throw refused(`${name} takes ${columns} columns, over the limit of ${PLANNER_TEXT_MAX[kind]}; shorten it, and ${BACKGROUND}`);
  }
}

function questionOf({ topic, question, options = [], typed = false }: GivenQuestion): Question {
  if (options.length === 1) throw refused(`"${topic}" has one option; give two or more, or none for a typed answer`);
  if (options.filter(({ recommended }) => recommended).length > 1) throw refused(`"${topic}" recommends more than one option; recommend one at most`);
  const repeated = firstRepeated(options.map(({ label }) => label));
  if (repeated !== undefined) throw refused(`"${topic}" has two options "${repeated}"; give each its own label`);
  return {
    id: oneLineText(topic),
    topic: oneLineText(topic),
    leadIn: "",
    question: oneLineText(question),
    kind: "pick_one",
    options: options.map(({ label, detail, recommended }) => ({ value: oneLineText(label), label: oneLineText(label), detail: oneLineText(detail), ...(recommended ? { recommended } : {}) })),
    found: [],
    other: options.length === 0 ? "your answer" : typed ? "your own answer" : null,
    humanOnly: true,
    asked: "everywhere",
  };
}

export async function questionAskUser(_store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<QuestionAskUserResult> {
  if (actor.kind !== "agent" || actor.role !== PLANNER_ROLE) throw new HandlerError("refused", "only the planner asks the user with question_ask_user; put the question in your report. Nothing was asked.");
  const { questions: given, as_text } = validateInput<{ questions: GivenQuestion[]; as_text?: boolean }>("question_ask_user", questionAskUserSchema, input);
  if (context.unattended === true) throw new HandlerError("refused", "question_ask_user: no one can answer in this run, so nothing was asked. Take the default, the option you would recommend, and say in your report which you took.");
  given.forEach(checkTexts);
  const repeated = firstRepeated(given.map(({ topic }) => topic));
  if (repeated !== undefined) throw refused(`two questions have the topic "${repeated}"; give each its own`);
  return withQuestions<QuestionAskUserResult>(
    {
      questionnaire: { name: "planner's own", questions: given.map(questionOf) },
      answer: { ask: null, then: "" },
      step: { field: "then", ui: WITH_UI, text: AS_TEXT },
      form: { before: "", answered: ANSWERED, refusesKeys: true },
    },
    context,
    as_text,
  );
}

// The planner's own questions to the user, on a host the tool server asks in forms for. The planner words
// them and records what comes of the answers; nothing is stored here.
import { type Actor, PLANNER_ROLE, type Store } from "../../record/index.ts";
import type { Answers, Question } from "../../session/index.ts";
import { AS_TEXT_FIELD, withQuestions } from "./asked-questions.ts";
import type { OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";

/** The most questions of its own the planner asks at once. Setup's questions have their own limit. */
export const PLANNER_QUESTIONS_MAX = 4;

const TEXT = { type: "string", pattern: NOT_BLANK } as const;

export const questionAskUserSchema: InputSchema = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      description:
        "topic: a few words, its own for each question, which its answer comes under. options: two or more, each with its detail in one clause, at most one recommended; none for a typed answer. typed: true also takes an answer the user writes.",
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
  const keys = texts.map((text) => text.trim().toLowerCase());
  return texts.find((_, at) => keys.indexOf(keys[at]!) < at);
}

function questionOf({ topic, question, options = [], typed = false }: GivenQuestion): Question {
  if (options.length === 1) throw refused(`"${topic}" has one option; give two or more, or none for a typed answer`);
  if (options.filter(({ recommended }) => recommended).length > 1) throw refused(`"${topic}" recommends more than one option; recommend one at most`);
  const repeated = firstRepeated(options.map(({ label }) => label));
  if (repeated !== undefined) throw refused(`"${topic}" has two options "${repeated}"; give each its own label`);
  return {
    id: topic.trim(),
    topic: topic.trim(),
    leadIn: "",
    question: question.trim(),
    kind: "pick_one",
    options: options.map(({ label, detail, recommended }) => ({ value: label.trim(), label: label.trim(), detail: detail.trim(), ...(recommended ? { recommended } : {}) })),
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

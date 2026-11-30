// Onboard's questionnaire through the record's tools: the planner reads it whole, laid out for
// its host's question UI, shows it to the Human, and passes every answer back in one call.
// `tmb onboard` walks the same questionnaire on a terminal.
import { onboardQuestionnaire, type OnboardRecommended, onboardRecommended, sessionQuestions } from "../../session/onboard-questions.ts";
import { ONBOARD, onboardQuestionOf } from "../../session/onboard-question-ids.ts";
import { checkOnboardAnswer, onboardAnswers } from "../../session/onboard-answers.ts";
import type { Action } from "../../gates/index.ts";
import { runningName } from "../../platform/index.ts";
import { AnswerError, type Answers, type Question, type Questionnaire } from "../../session/index.ts";
import { mergedRoleModels, sameRoleModel } from "../../team/index.ts";
import { chooseReviewMode, readSettings, type RoleModels, SettingError, writeSetting } from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, validateInput } from "../input.ts";
import { type ProjectSetting, emptySettings } from "./settings.ts";

// --- onboard_questions --------------------------------------------------------------------

export const onboardQuestionsSchema: InputSchema = { type: "object", properties: {}, required: [], additionalProperties: false };

export type OnboardQuestionsResult = {
  questionnaire: string;
  /** The questions for the Human, laid out for the host's question UI; as tmb words them when the host has none. */
  ask: unknown;
  /** What to do with the answers. */
  then: string;
  /** tmb's values for the empty settings that have no question here, as settings_set takes them. */
  recommended: OnboardRecommended;
  /** What to do with `recommended`; left out when no setting without a question is empty. */
  no_question?: string;
};

/** The questions a session asks, with the stored answers first. */
function sessionQuestionnaire(store: Store, context: OperationContext): Questionnaire {
  return sessionQuestions(onboardQuestionnaire(context.projectDir, readSettings(store), context.modelAdvice));
}

export function onboardQuestions(store: Store, _actor: Actor, input: unknown, context: OperationContext): OnboardQuestionsResult {
  validateInput("onboard_questions", onboardQuestionsSchema, input);
  const settings = readSettings(store);
  const whole = onboardQuestionnaire(context.projectDir, settings, context.modelAdvice);
  const session = sessionQuestions(whole);
  const others = emptySettings(settings).filter((name: ProjectSetting) => name !== "review_mode");
  const recommended = onboardRecommended(whole, settings);
  const noQuestion =
    others.length === 0
      ? {}
      : {
          no_question:
            "The Human gets no question for the base branch, the checks or the shared folders. Apply `recommended` with settings_set, changed where what you read of the project says otherwise, " +
            "with the shared folders you name from the repo's own toolchain: the folders its install step fills, such as node_modules or .venv, as paths inside the repo. " +
            "Then install the dependencies in the main folder, and show the Human what you applied.",
        };
  // With no one to answer, no question is asked: each one here is the Human's alone.
  if (context.unattended === true) {
    return {
      questionnaire: ONBOARD,
      ask: [],
      then: `No one can answer in this run, so ask nothing and store no answer: what is stored stays. The Human answers with \`${runningName()} onboard\` on their terminal.`,
      recommended,
      ...noQuestion,
    };
  }
  return {
    questionnaire: ONBOARD,
    ask: context.questionUi === undefined ? session.questions : context.questionUi.layOut(session),
    then:
      "Show the Human every question as it is written, all of them before you store anything, then pass all their answers to onboard_answer in one call: " +
      (context.questionUi === undefined ? "each under its question's id." : "each under its question's text, as the question UI gave it.") +
      " An answer is the Human's own: never answer for them, and leave out a question they did not answer.",
    recommended,
    ...noQuestion,
  };
}

// --- onboard_answer -----------------------------------------------------------------------

export const onboardAnswerSchema: InputSchema = {
  type: "object",
  properties: {
    answers: {
      type: "object",
      description:
        "Every answer the Human gave to onboard_questions' questions, in one call: each under its question's text as shown to them (or the question's id), " +
        "the value being the option's label they picked, a list of labels where the question takes several, or the text they typed.",
      additionalProperties: {},
    },
  },
  required: ["answers"],
  additionalProperties: false,
};

export type OnboardAnswerResult = { stored: string[]; unchanged: string[] };

/** Storing an answer is setting what it is for: both of the settings actions, as a call may answer any question. */
export const ONBOARD_ANSWER_ACTIONS: readonly Action[] = ["settings.review-mode", "settings.set"];

/**
 * Stores the Human's answers to onboard's questions: all of them, or none when one is not an
 * answer its question takes. The record names the caller, and says the review mode came from the
 * Human through the planner.
 */
export function onboardAnswer(store: Store, actor: Actor, input: unknown, context: OperationContext): OnboardAnswerResult {
  const { answers: given } = validateInput<{ answers: Record<string, unknown> }>("onboard_answer", onboardAnswerSchema, input);
  if (Object.keys(given).length === 0) throw new HandlerError("invalid_input", "onboard_answer needs at least one answer; onboard_questions gives the questions");
  const questionnaire = sessionQuestionnaire(store, context);
  const byId = new Map<string, Question>(questionnaire.questions.map((question) => [question.id, question]));
  const checked: Answers = {};
  try {
    const read: Record<string, unknown> = context.questionUi === undefined ? given : context.questionUi.readAnswers(questionnaire, given);
    for (const [id, answer] of Object.entries(read)) {
      const question = byId.get(id);
      if (question === undefined) {
        throw new AnswerError(`${JSON.stringify(id)} is not one of the questions onboard_questions gave; they are ${[...byId.keys()].join(", ")}`);
      }
      checked[id] = checkOnboardAnswer(question, answer);
    }
  } catch (error) {
    if (error instanceof AnswerError) throw new HandlerError("invalid_input", `${error.message} Nothing was stored.`);
    throw error;
  }
  const answers = onboardAnswers(checked);
  // With no one to ask, no one chose: the planner never picks the review mode for the Human.
  if (context.unattended === true && answers.review_mode !== undefined && answers.review_mode !== readSettings(store).review_mode) {
    throw new HandlerError(
      "refused",
      `the review mode is the Human's choice, and no one can answer in this run; the Human sets it with \`${runningName()} onboard\` (\`${runningName()} onboard --review-mode <mode>\`, once they type yes on their terminal)`,
    );
  }
  const stored: string[] = [];
  const unchanged: string[] = [];
  try {
    store.transaction(() => {
      // The roles' models are one setting: each answered role's pair changes, and the others stay.
      const before: RoleModels | null = readSettings(store).role_models;
      const roles = Object.keys(answers.role_models);
      if (roles.length > 0) writeSetting(store, actor, "role_models", mergedRoleModels(before, answers.role_models));
      const after = readSettings(store).role_models;
      const roleChanged = (role: string) => {
        const was = before?.[role];
        const now = after?.[role];
        return before === null || (was === undefined ? now !== undefined : now === undefined || !sameRoleModel(was, now));
      };
      for (const id of Object.keys(checked)) {
        const question = onboardQuestionOf(id)!;
        const wrote =
          id === "review_mode"
            ? chooseReviewMode(store, actor, answers.review_mode, "planner")
            : id === "issue_sync"
              ? writeSetting(store, actor, "issue_sync", answers.issue_sync)
              : question.kind === "role_model"
                ? roleChanged(question.about!)
                : false;
        (wrote ? stored : unchanged).push(byId.get(id)!.topic);
      }
    });
  } catch (error) {
    if (error instanceof SettingError) throw new HandlerError("invalid_input", `${error.message} Nothing was stored.`);
    throw error;
  }
  return { stored, unchanged };
}

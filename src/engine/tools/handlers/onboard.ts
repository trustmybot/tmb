// Onboard's questionnaire through the record's tools: the planner reads the Human's questions,
// laid out for its host's question UI, shows them, and passes every answer back in one call. The
// workflow is no question: the planner applies the one branching_strategy_scan recommends.
import type { Permission } from "../../gates/index.ts";
import {
  AnswerError,
  type Answers,
  checkOnboardAnswer,
  ONBOARD,
  type OnboardAnswers,
  onboardAnswers,
  onboardQuestionnaire,
  onboardQuestionOf,
  type OnboardRecommended,
  onboardRecommended,
  type Question,
  type Questionnaire,
  sessionQuestions,
} from "../../session/index.ts";
import { mergedRoleModels, sameRoleModel } from "../../team/index.ts";
import { type HostRoleModels, readSettings, SettingError, type Settings, writeSetting } from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, validateInput } from "../input.ts";
import { type ProjectSetting, emptySettings } from "./settings.ts";

// --- settings_questions --------------------------------------------------------------------

export const onboardQuestionsSchema: InputSchema = { type: "object", properties: {}, required: [], additionalProperties: false };

export type OnboardQuestionsResult = {
  questionnaire: string;
  /** The questions for the Human, laid out for the host's question UI; as tmb words them when the host has none. */
  ask: unknown;
  /** What to do with the answers. */
  then: string;
  /** tmb's values for the empty settings that have no question here, as settings_set takes them. */
  recommended: OnboardRecommended;
  /** What to do with `recommended` and the workflow; left out when no setting without a question is empty. */
  no_question?: string;
};

/** The Human's questions as `settings` holds them, with the host's advice on models. */
function wholeQuestionnaire(settings: Settings, context: OperationContext): Questionnaire {
  return onboardQuestionnaire(context.projectDir, settings, { models: context.modelAdvice, host: context.host });
}

/** What the planner does with the empty settings no question covers: apply its own values, the workflow among them. */
function noQuestionText(empty: readonly ProjectSetting[]): string {
  const lines: string[] = [];
  if (empty.some((name) => name !== "branching_strategy")) {
    lines.push(
      "Apply `recommended` with settings_set, changed where what you read of the project says otherwise, " +
        "with the shared folders you name from the repo's own toolchain: the folders its install step fills, such as node_modules or .venv, as paths inside the repo. " +
        "Then install the dependencies in the main folder.",
    );
  }
  if (empty.includes("branching_strategy")) {
    lines.push("Run branching_strategy_scan, judge its preset, and set it as branching_strategy with settings_set.");
  }
  return `The Human gets no question for these. ${lines.join(" ")} Tell the Human what you applied and why.`;
}

export function onboardQuestions(store: Store, _actor: Actor, input: unknown, context: OperationContext): OnboardQuestionsResult {
  validateInput("settings_questions", onboardQuestionsSchema, input);
  const settings = readSettings(store);
  const whole = wholeQuestionnaire(settings, context);
  const session = sessionQuestions(whole);
  const empty = emptySettings(settings);
  const recommended = onboardRecommended(whole, settings);
  const noQuestion = empty.length === 0 ? {} : { no_question: noQuestionText(empty) };
  // With no one to answer, no question is asked: each one here is the Human's alone.
  if (context.unattended === true) {
    return {
      questionnaire: ONBOARD,
      ask: [],
      then: "No one can answer in this run, so ask nothing and store no answer: what is stored stays. The Human answers these questions in a session they attend, or sets the values in .tmb/config.toml.",
      recommended,
      ...noQuestion,
    };
  }
  return {
    questionnaire: ONBOARD,
    ask: context.questionUi === undefined ? session.questions : context.questionUi.layOut(session),
    then:
      "Show the Human every question as it is written, all of them before you store anything, then pass all their answers to settings_answer in one call: " +
      (context.questionUi === undefined ? "each under its question's id" : "each under its question's text, as the question UI gave it, or under its question's id, which still matches when the text changed") +
      ". An answer is the Human's own: never answer for them, and leave out a question they did not answer.",
    recommended,
    ...noQuestion,
  };
}

// --- settings_answer -----------------------------------------------------------------------

export const onboardAnswerSchema: InputSchema = {
  type: "object",
  properties: {
    answers: {
      type: "object",
      description: "Each answer under its question's text or id: the label(s) picked or text typed.",
      additionalProperties: {},
    },
  },
  required: ["answers"],
  additionalProperties: false,
};

export type OnboardAnswerResult = { stored: string[]; unchanged: string[] };

/** Storing an answer is setting what it is for; no answer sets the branching strategy. */
export const ONBOARD_ANSWER_PERMISSIONS: readonly Permission[] = ["settings.set"];

/** The ids of the workflow card and the question that set the branching strategy before it, neither asked now: `workflow`, `review_mode`, or either with `:<repo>`. */
function isWorkflowAnswer(id: string): boolean {
  const kind = id.includes(":") ? id.slice(0, id.indexOf(":")) : id;
  return kind === "workflow" || kind === "review_mode";
}

/**
 * Stores the Human's answers to onboard's questions: all of them, or none when one is not an
 * answer its question takes. The record names the caller.
 */
export function onboardAnswer(store: Store, actor: Actor, input: unknown, context: OperationContext): OnboardAnswerResult {
  const { answers: given } = validateInput<{ answers: Record<string, unknown> }>("settings_answer", onboardAnswerSchema, input);
  if (Object.keys(given).length === 0) throw new HandlerError("invalid_input", "settings_answer needs at least one answer; settings_questions gives the questions");
  const workflow = Object.keys(given).find(isWorkflowAnswer);
  if (workflow !== undefined) {
    throw new HandlerError(
      "invalid_input",
      `${JSON.stringify(workflow)} is no question: the planner applies the preset branching_strategy_scan recommends with settings_set, as branching_strategy or repos.<repo>.branching_strategy. Nothing was stored.`,
    );
  }
  const settings = readSettings(store);
  const questionnaire = sessionQuestions(wholeQuestionnaire(settings, context));
  const byId = new Map<string, Question>(questionnaire.questions.map((question) => [question.id, question]));
  const checked: Answers = {};
  let answers: OnboardAnswers;
  try {
    const read: Record<string, unknown> = context.questionUi === undefined ? given : context.questionUi.readAnswers(questionnaire, given);
    for (const [id, answer] of Object.entries(read)) {
      const question = byId.get(id);
      if (question === undefined) {
        throw new AnswerError(`${JSON.stringify(id)} is not one of the questions settings_questions gave; they are ${[...byId.keys()].join(", ")}`);
      }
      checked[id] = checkOnboardAnswer(question, answer);
    }
    answers = onboardAnswers(checked);
  } catch (error) {
    if (error instanceof AnswerError) throw new HandlerError("invalid_input", `${error.message} Nothing was stored.`);
    throw error;
  }
  const stored: string[] = [];
  const unchanged: string[] = [];
  try {
    store.transaction(() => {
      // The roles' models are one setting: each answered role's pair changes in the map of the host that offered it, and the others stay.
      const before: HostRoleModels | null = readSettings(store).role_models;
      const roles = Object.keys(answers.role_models);
      if (roles.length > 0 && context.host === undefined) throw new HandlerError("invalid_input", "a model is recorded under the host that offered it, and this call names no host. Nothing was stored.");
      const host = context.host ?? "";
      if (roles.length > 0) writeSetting(store, actor, "role_models", mergedRoleModels(before, host, answers.role_models));
      const after = readSettings(store).role_models;
      const roleChanged = (role: string) => {
        const was = before?.[host]?.[role];
        const now = after?.[host]?.[role];
        return before === null || (was === undefined ? now !== undefined : now === undefined || !sameRoleModel(was, now));
      };
      for (const id of Object.keys(checked)) {
        const question = onboardQuestionOf(id)!;
        const wrote = id === "issue_sync" ? writeSetting(store, actor, "issue_sync", answers.issue_sync) : question.kind === "role_model" ? roleChanged(question.about!) : false;
        (wrote ? stored : unchanged).push(byId.get(id)!.topic);
      }
    });
  } catch (error) {
    if (error instanceof SettingError) throw new HandlerError("invalid_input", `${error.message} Nothing was stored.`);
    throw error;
  }
  return { stored, unchanged };
}

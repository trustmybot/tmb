// Onboard's questionnaire through the record's tools: the planner reads it whole, laid out for
// its host's question UI, shows it to the Human, and passes every answer back in one call.
import type { Action } from "../../gates/index.ts";
import {
  AnswerError,
  type Answers,
  checkOnboardAnswer,
  ONBOARD,
  type OnboardAnswers,
  onboardAnswers,
  onboardQuestionId,
  onboardQuestionnaire,
  onboardQuestionOf,
  type OnboardRecommended,
  onboardRecommended,
  type Question,
  type Questionnaire,
  sessionQuestions,
  WORKSPACE_CARD,
  type WorkflowOverride,
} from "../../session/index.ts";
import { mergedRoleModels, sameRoleModel } from "../../team/index.ts";
import {
  chooseReviewMode,
  readSettings,
  type RepoPolicies,
  reviewModeChanges,
  type RoleModels,
  SettingError,
  type Settings,
  WORKFLOW_PRESETS,
  type WorkflowPresetId,
  workingRepos,
  WORKSPACE_REVIEW_MODE,
  writeRepos,
  writeSetting,
} from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { type ProjectSetting, UNATTENDED_REVIEW_MODE, emptySettings } from "./settings.ts";

// --- settings_questions --------------------------------------------------------------------

const PRESET_IDS = Object.keys(WORKFLOW_PRESETS) as WorkflowPresetId[];

/** The planner's own recommendation on a workflow card, as settings_questions and settings_answer take it. */
const RECOMMEND_FIELD = {
  type: "object",
  description:
    "Your own pick for a workflow card, in place of the scan's, after you judged the scan behind it: under the card's id (workflow, or workflow:<repo>), " +
    `{"preset": one of ${PRESET_IDS.join(", ")}, "why": your reasons, said to the Human}. Give settings_answer the same.`,
  additionalProperties: {},
} as const;

export const onboardQuestionsSchema: InputSchema = {
  type: "object",
  properties: {
    repos: {
      type: "array",
      description: "In a workspace: the repos the Human named on the repos card; the result then holds each one's workflow card.",
      items: { type: "string", pattern: NOT_BLANK },
    },
    recommend: RECOMMEND_FIELD,
  },
  required: [],
  additionalProperties: false,
};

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

/** The repos that get a workflow card of their own: a workspace's, when tmb works in several. */
function cardRepos(settings: Settings): string[] {
  const working = settings.repos === null ? [] : workingRepos(settings.repos);
  return working.length > 1 ? working : [];
}

/** The planner's recommendations by card, checked: each under a workflow card's id, a known preset and its reasons. */
function overridesOf(given: Record<string, unknown> | undefined, settings: Settings): Record<string, WorkflowOverride> {
  const overrides: Record<string, WorkflowOverride> = {};
  const repos = cardRepos(settings);
  const cards = [onboardQuestionId("workflow"), ...repos.map((repo) => onboardQuestionId("workflow", repo))];
  for (const [card, value] of Object.entries(given ?? {})) {
    if (!cards.includes(card)) throw new HandlerError("invalid_input", `recommend: ${JSON.stringify(card)} is no workflow card; the cards are ${cards.join(", ")}`);
    const { preset, why } = (typeof value === "object" && value !== null ? value : {}) as { preset?: unknown; why?: unknown };
    if (typeof preset !== "string" || !PRESET_IDS.includes(preset as WorkflowPresetId)) {
      throw new HandlerError("invalid_input", `recommend.${card}.preset must be one of ${PRESET_IDS.join(", ")}, got ${JSON.stringify(preset)}`);
    }
    if (typeof why !== "string" || why.trim() === "") throw new HandlerError("invalid_input", `recommend.${card}.why must give your reasons for ${preset}, as the Human reads them on the card`);
    overrides[onboardQuestionOf(card)!.about ?? WORKSPACE_CARD] = { preset: preset as WorkflowPresetId, why: why.trim() };
  }
  return overrides;
}

/** The whole questionnaire as `settings` holds it, the repos scanned once, with the planner's recommendations on its cards. */
function wholeQuestionnaire(settings: Settings, context: OperationContext, overrides: Record<string, WorkflowOverride>): Questionnaire {
  return onboardQuestionnaire(context.projectDir, settings, { models: context.modelAdvice, overrides });
}

export function onboardQuestions(store: Store, _actor: Actor, input: unknown, context: OperationContext): OnboardQuestionsResult {
  const { repos: named = [], recommend } = validateInput<{ repos?: string[]; recommend?: Record<string, unknown> }>("settings_questions", onboardQuestionsSchema, input);
  const settings = readSettings(store);
  const repos = cardRepos(settings);
  const unknown = named.filter((repo) => !repos.includes(repo));
  if (unknown.length > 0) {
    throw new HandlerError(
      "invalid_input",
      repos.length === 0
        ? "repos is for a workspace of several repos, and this project has one workflow card; leave repos out"
        : `${unknown.map((repo) => JSON.stringify(repo)).join(", ")} is no repo of the repos card; its repos are ${repos.join(", ")}`,
    );
  }
  const whole = wholeQuestionnaire(settings, context, overridesOf(recommend, settings));
  // A repo's own card is asked only for a repo the Human named on the repos card.
  const all = sessionQuestions(whole);
  const session: Questionnaire = {
    name: all.name,
    questions: all.questions.filter((question) => {
      const asked = onboardQuestionOf(question.id)!;
      return asked.kind !== "workflow" || asked.about === null || named.includes(asked.about);
    }),
  };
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
      then: `No one can answer in this run, so ask nothing and store no answer: what is stored stays. The Human answers the planner's questions in a session they attend, or sets the values in .tmb/config.toml.`,
      recommended,
      ...noQuestion,
    };
  }
  return {
    questionnaire: ONBOARD,
    ask: context.questionUi === undefined ? session.questions : context.questionUi.layOut(session),
    then:
      "Show the Human every question as it is written, all of them before you store anything, then pass all their answers to settings_answer in one call: " +
      (context.questionUi === undefined ? "each under its question's id" : "each under its question's text, as the question UI gave it") +
      ", with the same recommend you gave here." +
      (repos.length > 0 && named.length === 0
        ? " When the Human names repos on the repos card, call settings_questions again with them in repos, and show those repos' workflow cards before you store anything."
        : "") +
      " An answer is the Human's own: never answer for them, and leave out a question they did not answer.",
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
      description:
        "Every answer the Human gave to settings_questions' questions, in one call: each under its question's text as shown to them (or the question's id), " +
        "the value being the option's label they picked, a list of labels where the question takes several, or the text they typed.",
      additionalProperties: {},
    },
    recommend: RECOMMEND_FIELD,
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
  const { answers: given, recommend } = validateInput<{ answers: Record<string, unknown>; recommend?: Record<string, unknown> }>("settings_answer", onboardAnswerSchema, input);
  if (Object.keys(given).length === 0) throw new HandlerError("invalid_input", "settings_answer needs at least one answer; settings_questions gives the questions");
  // The workflow card replaced the review-mode question: its old id is named, with the new one.
  const retired = Object.keys(given).find((key) => key === "review_mode" || key.startsWith("review_mode:"));
  if (retired !== undefined) {
    const card = onboardQuestionId("workflow", retired.includes(":") ? retired.slice(retired.indexOf(":") + 1) : null);
    throw new HandlerError(
      "invalid_input",
      `${JSON.stringify(retired)} is no question now: the workflow card replaced it. Answer under ${JSON.stringify(card)} with a preset, one of ${PRESET_IDS.join(", ")}, and tmb stores the review mode it maps to. Nothing was stored.`,
    );
  }
  const settings = readSettings(store);
  const questionnaire = sessionQuestions(wholeQuestionnaire(settings, context, overridesOf(recommend, settings)));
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
    // A repo's own card counts only for a repo the repos card names, when it is answered too.
    const unnamed = Object.keys(answers.repos).filter((repo) => answers.repo_modes !== undefined && !answers.repo_modes.includes(repo));
    if (unnamed.length > 0) {
      throw new AnswerError(`the workflow card of ${unnamed.join(", ")} is answered, but the repos card does not name ${unnamed.length === 1 ? "it" : "them"}; a repo has its own workflow only when the Human names it there.`);
    }
  } catch (error) {
    if (error instanceof AnswerError) throw new HandlerError("invalid_input", `${error.message} Nothing was stored.`);
    throw error;
  }
  const repoModes = answers.repo_modes !== undefined || Object.keys(answers.repos).length > 0;
  // With no one to ask, no one chose: the planner never picks a workflow for the Human.
  if (context.unattended === true && ((answers.review_mode !== undefined && answers.review_mode !== settings.review_mode) || repoModes)) {
    throw new HandlerError("refused", UNATTENDED_REVIEW_MODE);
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
      const reposBefore = readSettings(store).repos;
      const changedRepos = repoModes && reposBefore !== null ? repoModeChanges(store, actor, reposBefore, answers) : [];
      for (const id of Object.keys(checked)) {
        const question = onboardQuestionOf(id)!;
        const wrote =
          question.kind === "workflow"
            ? question.about === null
              ? chooseReviewMode(store, actor, answers.review_mode, "planner")
              : changedRepos.includes(question.about)
            : question.kind === "repo_modes"
              ? changedRepos.some((repo) => answers.repos[repo] === undefined)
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

/**
 * Writes each repo's own review mode as the answers give it: a repo's card sets its own, or takes
 * it away for the workspace's; a repo the repos card does not name follows the workspace's. Returns
 * the repos whose own mode changed.
 */
function repoModeChanges(store: Store, actor: Actor, before: RepoPolicies, answers: OnboardAnswers): string[] {
  const next: RepoPolicies = { ...before };
  for (const repo of workingRepos(before)) {
    const { review_mode: own, ...rest } = before[repo]!;
    const answered = answers.repos[repo]?.review_mode;
    const followsWorkspace = answered === WORKSPACE_REVIEW_MODE || (answered === undefined && answers.repo_modes !== undefined && !answers.repo_modes.includes(repo));
    const mode = followsWorkspace ? undefined : (answered ?? own);
    next[repo] = mode === undefined ? rest : { ...rest, review_mode: mode };
  }
  if (!writeRepos(store, actor, next, "planner")) return [];
  return reviewModeChanges(before, readSettings(store).repos!);
}

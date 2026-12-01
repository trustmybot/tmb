// Onboard's answers: each one checked against its question and as the setting it becomes, and
// the checked answers sorted, by question id, into the settings they are for.
import { type Answer, AnswerError, type Answers, checkAnswer, type Question, YES } from "./questionnaire.ts";
import { onboardQuestionOf } from "./onboard-question-ids.ts";
import { reviewModeOfWorkflow } from "./onboard-workflow-questions.ts";
import { parseRoleModel } from "../team/index.ts";
import { type IssueSync, type ReviewMode, type RoleModel, roleModelText, SettingError, validateSetting, WORKSPACE_REVIEW_MODE } from "../workspace/index.ts";

/**
 * Checks one answer against its question, as checkAnswer does, and a typed value as the setting
 * it becomes. Throws AnswerError, so the Human can answer again.
 */
export function checkOnboardAnswer(question: Question, given: unknown): Answer {
  const answer = checkAnswer(question, given);
  const kind = onboardQuestionOf(question.id)?.kind;
  try {
    if (kind === "base_branch") return validateSetting("base_branch", answer);
    if (kind === "checks") return validateSetting("checks", answer);
    if (kind === "shared_folders") return validateSetting("shared_folders", answer);
    if (kind === "role_model") {
      return roleModelText(parseRoleModel(answer as string));
    }
  } catch (error) {
    if (error instanceof SettingError) throw new AnswerError(`${question.topic}: ${error.message}`);
    throw error;
  }
  return answer;
}

/** A repo's answers; `review_mode` is the mode its workflow card's answer stores, or the word for the workspace's. */
export type RepoAnswers = { base_branch?: string; checks?: string[]; shared_folders?: string[]; review_mode?: ReviewMode | typeof WORKSPACE_REVIEW_MODE };

/** Checked answers as the settings they are for; a question no one answered is left out. */
export type OnboardAnswers = {
  base_branch?: string;
  /** The review mode the workflow card's preset maps to. */
  review_mode?: ReviewMode;
  checks?: string[];
  shared_folders?: string[];
  issue_sync?: IssueSync;
  /** In a workspace of several repos: the repos named as taking a workflow of their own; a repo not named follows the workspace's. */
  repo_modes?: string[];
  /** Each role's model by the role's name: its pair, the session's included. */
  role_models: Record<string, RoleModel>;
  /** In a workspace: each repo's answers, by the repo's name. */
  repos: Record<string, RepoAnswers>;
  /** The folders whose pre-push hook the Human said yes to. */
  pushGates: string[];
};

/** Sorts checked answers, by question id, into the settings they are for. */
export function onboardAnswers(answers: Answers): OnboardAnswers {
  const sorted: OnboardAnswers = { role_models: {}, repos: {}, pushGates: [] };
  for (const [id, answer] of Object.entries(answers)) {
    const named = onboardQuestionOf(id);
    if (named === null) throw new AnswerError(`${JSON.stringify(id)} is not one of onboard's questions`);
    const { kind, about } = named;
    if (kind === "push_gate") {
      if (answer === YES && about !== null) sorted.pushGates.push(about);
      continue;
    }
    if (kind === "repo_modes") {
      sorted.repo_modes = Array.isArray(answer) ? answer : [answer];
      continue;
    }
    if (kind === "role_model") {
      if (about !== null) sorted.role_models[about] = parseRoleModel(answer as string);
      continue;
    }
    const into: Record<string, unknown> = about === null ? sorted : (sorted.repos[about] ??= {});
    // A workflow card's answer is a preset, stored as the review mode its built preset maps to.
    if (kind === "workflow") into.review_mode = reviewModeOfWorkflow(answer as string);
    else into[kind] = answer;
  }
  return sorted;
}

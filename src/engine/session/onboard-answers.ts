// Onboard's answers: each one checked against its question and as the setting it becomes, and
// the checked answers sorted, by question id, into the settings they are for.
import { checkAnswer } from "./answer-options.ts";
import { type Answer, AnswerError, type Answers, type Question, refusedAnswer, YES } from "./questionnaire.ts";
import { refusedNumber } from "./questionnaire-text.ts";
import type { ListsAnswer } from "./onboard-lists.ts";
import { onboardQuestionId, onboardQuestionOf } from "./onboard-question-ids.ts";
import { NO_ACCOUNT } from "./onboard-mode-questions.ts";
import { HOST_DEFAULT_MODEL, LOCAL_MODEL_CHOICE } from "./onboard-model-questions.ts";
import { type HostBilling, type HostBillings, keyShapeRefusal, type MentionsFrom, parseRoleModel, type RoleModel, roleModelText, SettingError, type SyncPreset, validateSetting } from "../workspace/index.ts";

/** Why an account answer is refused, before the question. */
const NO_LOGIN = "what was given is not a GitHub login (letters, digits and hyphens, up to 39, not starting with a hyphen), nor several with commas, so it does not answer";

/** The logins of one typed answer, which separates several with commas. */
const typedLogins = (typed: string): string[] => typed.split(",").map((login) => login.trim()).filter((login) => login !== "");

/**
 * Checks one answer against its question, as checkAnswer does, and a typed value as the setting
 * it becomes. Throws AnswerError, so the Human can answer again.
 */
export function checkOnboardAnswer(question: Question, given: unknown): Answer {
  const kind = onboardQuestionOf(question.id)?.kind;
  const answer = checkAnswer(question, given);
  try {
    // A text is taken as typed on many cards, so only the shape stops a pasted key (trustmybot/tmb#1059).
    const keyed = keyShapeRefusal(given);
    if (keyed !== null) throw keyed;
    if (kind === "account") {
      if (answer === NO_ACCOUNT) return [];
      const logins = typedLogins(answer as string);
      if (logins.some((login) => login.toLowerCase() === NO_ACCOUNT)) throw refusedAnswer(question, `"${NO_ACCOUNT}" is picked alone, not with a login, so what was given does not answer`);
      return validateSetting("account", logins);
    }
    if (kind === "base_branch") return validateSetting("base_branch", answer);
    if (kind === "checks") return validateSetting("checks", answer);
    if (kind === "shared_folders") return validateSetting("shared_folders", answer);
    // A number past the options known here, which may be fewer than the user was shown: no model is named so.
    if ((kind === "role_model" || kind === "local_model") && /^\d+$/.test(answer as string)) throw refusedNumber(question);
    if (kind === "role_model") return answer === HOST_DEFAULT_MODEL || answer === LOCAL_MODEL_CHOICE ? answer : roleModelText(parseRoleModel(answer as string));
    if (kind === "local_model") {
      const pair = parseRoleModel(answer as string);
      if (pair.server === undefined) throw refusedAnswer(question);
      return roleModelText(pair);
    }
  } catch (error) {
    if (error instanceof SettingError) throw kind === "account" ? refusedAnswer(question, NO_LOGIN) : refusedAnswer(question);
    throw error;
  }
  return answer;
}

/** A repo's answers. */
export type RepoAnswers = { base_branch?: string; checks?: string[]; shared_folders?: string[] };

/** Checked answers as the settings they are for; a question no one answered is left out. */
export type OnboardAnswers = {
  /** The Human's logins; empty to leave the account unset. */
  account?: string[];
  base_branch?: string;
  checks?: string[];
  shared_folders?: string[];
  issue_sync?: SyncPreset;
  mentions_from?: MentionsFrom;
  lists?: ListsAnswer;
  /** Each role's model by the role's name: its pair, the session's included, or null for the host's default, which is no pair; the handler records them under the host that offered them. */
  role_models: Record<string, RoleModel | null>;
  /** The roles to run on a local model that no answer names yet. */
  localToName: string[];
  /** How each answered host is billed, by its id. */
  host_billing: HostBillings;
  /** In a workspace: each repo's answers, by the repo's name. */
  repos: Record<string, RepoAnswers>;
  /** The Human's yes to tmb's line in the pre-push hooks the question named. */
  pushGate: boolean;
};

/** Sorts checked answers, by question id, into the settings they are for. */
export function onboardAnswers(answers: Answers): OnboardAnswers {
  const sorted: OnboardAnswers = { role_models: {}, localToName: [], host_billing: {}, repos: {}, pushGate: false };
  for (const [id, answer] of Object.entries(answers)) {
    const named = onboardQuestionOf(id);
    if (named === null) throw new AnswerError("an answer is under an id that is not one of onboard's questions");
    const { kind, about } = named;
    if (kind === "push_gate") {
      sorted.pushGate = answer === YES;
      continue;
    }
    if (kind === "role_model" && answer === LOCAL_MODEL_CHOICE) {
      if (about !== null && answers[onboardQuestionId("local_model", about)] === undefined) sorted.localToName.push(about);
      continue;
    }
    if (kind === "role_model" || kind === "local_model") {
      if (about !== null) sorted.role_models[about] = answer === HOST_DEFAULT_MODEL ? null : parseRoleModel(answer as string);
      continue;
    }
    if (kind === "host_billing") {
      if (about !== null) sorted.host_billing[about] = answer as HostBilling;
      continue;
    }
    const into: Record<string, unknown> = about === null ? sorted : (sorted.repos[about] ??= {});
    into[kind] = answer;
  }
  return sorted;
}

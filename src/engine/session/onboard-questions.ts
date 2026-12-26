// Onboard's questionnaire, built once from the project's state: what each question says, the
// options with the recommended one first and why, and the actual values tmb found. The planner
// shows the Human's questions on the host's cards (docs/flows/2_ONBOARD.md).
import { FALLBACK_BASE_BRANCH } from "../workspace/index.ts";
import { foreignHooks } from "../gates/index.ts";
import { type Question, type Questionnaire } from "./questionnaire.ts";
import { repoDirOf, workingRepos } from "../workspace/index.ts";
import type { FoundLocalServer, ModelAdvice } from "../team/index.ts";
import type { FromRemote, IssueFields, IssueTypes, LabelList, RepoPolicies, Settings } from "../workspace/index.ts";
import { ONBOARD, type OnboardKind, onboardQuestionId } from "./onboard-question-ids.ts";
import { listsQuestion, type ListsRead } from "./onboard-lists.ts";
import { hostBillingQuestions } from "./onboard-billing-questions.ts";
import { accountQuestion, issueSyncQuestion, mentionsQuestion } from "./onboard-mode-questions.ts";
import { roleModelQuestions } from "./onboard-model-questions.ts";
import { baseBranchQuestion, checksQuestion, pushGateQuestion, sharedFoldersQuestion } from "./onboard-repo-questions.ts";

/** What the questionnaire is built with besides the settings: the host's advice on models. */
export type OnboardInputs = {
  /** The host's advice on its models, from its adapter; without it no role's model is asked. */
  models?: ModelAdvice;
  /** The id of the host that gave `models`: the stored pairs its questions show are that host's. */
  host?: string;
  /** The repos with no label list and their remotes' kept lists (listsReads); without them the lists are not asked. */
  lists?: readonly ListsRead[];
  /** Whether the account belongs to the project (accountBelongs), for whose mentions tmb recommends; null or left out when that is not known. */
  accountBelongs?: boolean | null;
  /** The logins `gh` is signed in as, for the account to be proposed from; without them it is not asked. */
  logins?: readonly string[];
  /** Local model servers found on this machine, offered for each subagent role on hosts that take a local server. */
  localModels?: readonly FoundLocalServer[];
  /** Set to read answers: each role's model question is there on a host that takes a local server, though nothing was searched. */
  answering?: boolean;
};

/**
 * Onboard's whole questionnaire for the project as `settings` holds it. In a workspace each repo
 * tmb works in has its own base branch, checks and shared folders. Reads the project's git and
 * files; changes nothing.
 */
export function onboardQuestionnaire(projectDir: string, settings: Settings, inputs: OnboardInputs = {}): Questionnaire {
  const questions: Question[] = [];
  const repos = settings.repos;
  if (repos === null) {
    questions.push(baseBranchQuestion(projectDir, null, settings.base_branch, null), checksQuestion(projectDir, null, settings.checks), sharedFoldersQuestion(null, settings.shared_folders));
  } else {
    const working = workingRepos(repos);
    for (const repo of working) {
      const policy = repos[repo]!;
      const dir = repoDirOf(projectDir, repo);
      questions.push(
        baseBranchQuestion(dir, repo, policy.base_branch ?? null, FALLBACK_BASE_BRANCH),
        checksQuestion(dir, repo, policy.checks ?? null),
        sharedFoldersQuestion(repo, policy.shared_folders ?? null),
      );
    }
  }
  const lists = listsQuestion(inputs.lists ?? []);
  const mentions = mentionsQuestion(settings.sync, inputs.accountBelongs ?? null);
  const account = settings.account === null ? accountQuestion(inputs.logins ?? []) : null;
  questions.push(...(account === null ? [] : [account]), issueSyncQuestion(settings.sync), ...(mentions === null ? [] : [mentions]), ...(lists === null ? [] : [lists]), ...roleModelQuestions(inputs.models, inputs.host === undefined ? null : (settings.role_models?.[inputs.host] ?? null), { host: inputs.host, localModels: inputs.localModels, answering: inputs.answering }), ...hostBillingQuestions(settings));
  // A hook in another language is left alone, so it takes no question.
  for (const hook of foreignHooks(projectDir, repos)) if (hook.program === null) questions.push(pushGateQuestion(hook.dir, hook.file));
  return { name: ONBOARD, questions };
}

/** The questions a session asks on the host's cards; the rest are asked only on a terminal. */
export function sessionQuestions(questionnaire: Questionnaire): Questionnaire {
  return { name: questionnaire.name, questions: questionnaire.questions.filter((question) => question.asked === "everywhere") };
}

/** The values tmb recommends for the settings that have no card in a session and are still empty. */
export type OnboardRecommended = { base_branch?: string; checks?: string[]; labels?: LabelList | FromRemote; types?: IssueTypes | FromRemote; fields?: IssueFields | FromRemote; repos?: RepoPolicies };

/**
 * What tmb recommends for the empty settings a session shows no card for: the base branch git
 * points at and the checks the project's files name. None in a workspace, where init gave each
 * repo its own; the shared folders are the planner's to name. The handler adds the lists of a repo
 * that holds tmb's own.
 */
export function onboardRecommended(questionnaire: Questionnaire, settings: Settings): OnboardRecommended {
  if (settings.repos !== null) return {};
  const recommended: OnboardRecommended = {};
  const of = (kind: OnboardKind) => questionnaire.questions.find((question) => question.id === onboardQuestionId(kind));
  const base = of("base_branch")?.options.find((option) => option.recommended);
  if (settings.base_branch === null && base !== undefined) recommended.base_branch = base.value;
  if (settings.checks === null) recommended.checks = (of("checks")?.options ?? []).filter((option) => option.recommended).map((option) => option.value);
  return recommended;
}

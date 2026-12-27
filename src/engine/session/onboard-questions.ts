// Onboard's questionnaire, built once from the project's state: what each question says, the
// options with the recommended one first and why, and the actual values tmb found. The planner
// shows the Human's questions on the host's cards (docs/flows/2_ONBOARD.md).
import { DEFAULT_SYNC_PRESET, FALLBACK_BASE_BRANCH, type MentionsFrom, type SyncSettings } from "../workspace/index.ts";
import { foreignHooks } from "../gates/index.ts";
import { type Question, type Questionnaire } from "./questionnaire.ts";
import { repoDirOf, workingRepos } from "../workspace/index.ts";
import type { FoundLocalServer, ModelAdvice } from "../team/index.ts";
import type { FromRemote, IssueFields, IssueTypes, LabelList, RepoPolicies, Settings } from "../workspace/index.ts";
import { ONBOARD, type OnboardKind, onboardQuestionId } from "./onboard-question-ids.ts";
import { listsQuestion, type ListsRead } from "./onboard-lists.ts";
import { hostBillingQuestions } from "./onboard-billing-questions.ts";
import { accountQuestion, issueSyncQuestion, mentionsQuestion, syncUnset } from "./onboard-mode-questions.ts";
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
  /** Local model servers found on this machine, for each subagent role's question on hosts that take a local server. */
  localModels?: readonly FoundLocalServer[];
  /** Set to read answers: the questions only an older session's card asks are there too, how each host is billed and, on a host that takes a local server though nothing was searched, each role's model and which local one. */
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
  questions.push(...(account === null ? [] : [account]), issueSyncQuestion(settings.sync), ...(mentions === null ? [] : [mentions]), ...(lists === null ? [] : [lists]), ...roleModelQuestions(inputs.models, inputs.host === undefined ? null : (settings.role_models?.[inputs.host] ?? null), { host: inputs.host, localModels: inputs.localModels, answering: inputs.answering }), ...(inputs.answering === true ? hostBillingQuestions(settings) : []));
  // A hook in another language is left alone, so it takes no question.
  for (const hook of foreignHooks(projectDir, repos)) if (hook.program === null) questions.push(pushGateQuestion(hook.dir, hook.file));
  return { name: ONBOARD, questions };
}

/** The questions whose answers a session takes, those only an older session's card asked included; the rest are asked only on a terminal. */
export function sessionQuestions(questionnaire: Questionnaire): Questionnaire {
  return { name: questionnaire.name, questions: questionnaire.questions.filter((question) => question.asked === "everywhere") };
}

/** The values tmb recommends for the settings that are still unset. */
export type OnboardRecommended = { account?: string[]; sync?: SyncSettings; base_branch?: string; checks?: string[]; labels?: LabelList | FromRemote; types?: IssueTypes | FromRemote; fields?: IssueFields | FromRemote; repos?: RepoPolicies };

const recommendedOption = (questionnaire: Questionnaire, kind: OnboardKind) =>
  questionnaire.questions.find((question) => question.id === onboardQuestionId(kind))?.options.find((option) => option.recommended);

/**
 * tmb's defaults for the unset settings on the remote, which a session the Human attends sets with no
 * question: the one login `gh` is signed in as, the default sync preset, and under `participating`
 * whose mentions count, with why.
 */
export function remoteDefaults(questionnaire: Questionnaire, settings: Settings): { values: Pick<OnboardRecommended, "account" | "sync">; mentionsReason?: string } {
  const account = recommendedOption(questionnaire, "account");
  const mentions = settings.sync?.mentions_from === undefined ? recommendedOption(questionnaire, "mentions_from") : undefined;
  const sync: SyncSettings | null = syncUnset(settings.sync) ? { preset: DEFAULT_SYNC_PRESET } : mentions === undefined ? null : { mentions_from: mentions.value as MentionsFrom };
  return {
    values: { ...(account === undefined ? {} : { account: [account.value] }), ...(sync === null ? {} : { sync }) },
    ...(mentions === undefined ? {} : { mentionsReason: mentions.reason }),
  };
}

/**
 * What tmb recommends for the empty settings of the project itself: the base branch git points at and
 * the checks the project's files name. None in a workspace, where init gave each repo its own; the
 * shared folders are the planner's to name.
 */
export function onboardRecommended(questionnaire: Questionnaire, settings: Settings): OnboardRecommended {
  if (settings.repos !== null) return {};
  const recommended: OnboardRecommended = {};
  const base = recommendedOption(questionnaire, "base_branch");
  if (settings.base_branch === null && base !== undefined) recommended.base_branch = base.value;
  if (settings.checks === null) recommended.checks = (questionnaire.questions.find((question) => question.id === onboardQuestionId("checks"))?.options ?? []).filter((option) => option.recommended).map((option) => option.value);
  return recommended;
}

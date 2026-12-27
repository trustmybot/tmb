// Onboard's questionnaire, built once from the project's state: what each question says, the
// options with the recommended one first and why, and the actual values tmb found. The planner
// shows the Human's questions on the host's cards (docs/flows/2_ONBOARD.md).
import { DEFAULT_SYNC_PRESET, FALLBACK_BASE_BRANCH, type MentionsFrom, type SyncSettings } from "../workspace/index.ts";
import { foreignHooks, hookPath } from "../gates/index.ts";
import { type Question, type Questionnaire } from "./questionnaire.ts";
import { joinedLabels } from "./questionnaire-text.ts";
import { repoDirOf, workingRepos } from "../workspace/index.ts";
import type { FoundLocalServer, ModelAdvice } from "../team/index.ts";
import type { FromRemote, IssueFields, IssueTypes, LabelList, RepoPolicies, Settings } from "../workspace/index.ts";
import { ONBOARD, type OnboardKind, onboardQuestionId, onboardQuestionOf } from "./onboard-question-ids.ts";
import { listsQuestion, type ListsRead } from "./onboard-lists.ts";
import { hostBillingQuestions } from "./onboard-billing-questions.ts";
import { accountQuestion, issueSyncQuestion, mentionsQuestion, syncUnset } from "./onboard-mode-questions.ts";
import { roleModelQuestions } from "./onboard-model-questions.ts";
import { type AskedHook, baseBranchQuestion, checksQuestion, hookFound, namesHook, pushGateQuestion, sharedFoldersQuestion } from "./onboard-repo-questions.ts";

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
  /** What the answers read are under, each a question's text or id: the push gate's question is then the one that was asked, though the hooks may have changed since. */
  answered?: readonly string[];
};

/** The repos whose hooks the push gate's question may name: `repo` null for the project itself. */
function gateRepos(projectDir: string, repos: RepoPolicies | null): { repo: string | null; dir: string }[] {
  return repos === null ? [{ repo: null, dir: projectDir }] : workingRepos(repos).map((repo) => ({ repo, dir: repoDirOf(projectDir, repo) }));
}

/** The hooks that take tmb's line now. One in another language is left alone, so it takes no question. */
function hooksToAsk(projectDir: string, repos: RepoPolicies | null): AskedHook[] {
  const shell = foreignHooks(projectDir, repos).filter((hook) => hook.program === null);
  return gateRepos(projectDir, repos).flatMap(({ repo, dir }) => {
    const hook = shell.find((each) => each.dir === dir);
    return hook === undefined ? [] : [{ repo, file: hook.file }];
  });
}

/** The hooks the push gate's question named when it was asked, read from the text or the id its answer is under: a yes covers no other. */
export function hooksAnswered(projectDir: string, repos: RepoPolicies | null, answered: readonly string[]): AskedHook[] {
  const named = answered.flatMap((key): (string | null)[] => {
    const id = onboardQuestionOf(key);
    if (id?.kind !== "push_gate") return [];
    return id.about === null ? [null] : (joinedLabels(id.about, (name) => repos !== null && Object.hasOwn(repos, name)) ?? []);
  });
  // Each repo's hook takes a git call to find.
  if (named.length === 0 && !answered.some(namesHook)) return [];
  return gateRepos(projectDir, repos).flatMap(({ repo, dir }) => {
    const hook = { repo, file: hookPath(dir) ?? dir };
    return named.includes(repo) || answered.some((key) => key.includes(hookFound(hook))) ? [hook] : [];
  });
}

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
  const hooks = inputs.answered === undefined ? hooksToAsk(projectDir, repos) : hooksAnswered(projectDir, repos, inputs.answered);
  if (hooks.length > 0) questions.push(pushGateQuestion(hooks));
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

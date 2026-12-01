// Onboard's questionnaire, built once from the project's state: what each question says, the
// options with the recommended one first and why, and the actual values tmb found. The planner
// shows the Human's questions on the host's cards; the workflow is no question, as the planner
// applies the one branching_strategy_scan recommends (docs/flows/2_ONBOARD.md).
import { FALLBACK_BASE_BRANCH } from "../workspace/index.ts";
import { foreignHooks } from "../gates/index.ts";
import { githubRepoOf } from "../platform/index.ts";
import { type Question, type Questionnaire } from "./questionnaire.ts";
import { repoDirOf, workingRepos } from "../workspace/index.ts";
import type { ModelAdvice } from "../team/index.ts";
import type { Settings } from "../workspace/index.ts";
import { ONBOARD, type OnboardKind, onboardQuestionId } from "./onboard-question-ids.ts";
import { issueSyncQuestion } from "./onboard-mode-questions.ts";
import { roleModelQuestions } from "./onboard-model-questions.ts";
import { baseBranchQuestion, checksQuestion, pushGateQuestion, sharedFoldersQuestion } from "./onboard-repo-questions.ts";

/** What the questionnaire is built with besides the settings: the host's advice on models. */
export type OnboardInputs = {
  /** The host's advice on its models, from its adapter; without it no role's model is asked. */
  models?: ModelAdvice;
};

/** The GitHub repo, as owner/name, that a folder's origin names; null for none or another host. */
function githubRepoIn(dir: string): string | null {
  const repo = githubRepoOf(dir);
  return repo === null || !/(^|\.)github\./.test(repo.host) ? null : `${repo.owner}/${repo.name}`;
}

/**
 * Onboard's whole questionnaire for the project as `settings` holds it. In a workspace each repo
 * tmb works in has its own base branch, checks and shared folders. Reads the project's git and
 * files; changes nothing.
 */
export function onboardQuestionnaire(projectDir: string, settings: Settings, inputs: OnboardInputs = {}): Questionnaire {
  const questions: Question[] = [];
  const repos = settings.repos;
  let dirs: string[];
  if (repos === null) {
    dirs = [projectDir];
    questions.push(baseBranchQuestion(projectDir, null, settings.base_branch, null), checksQuestion(projectDir, null, settings.checks), sharedFoldersQuestion(null, settings.shared_folders));
  } else {
    const working = workingRepos(repos);
    dirs = working.map((repo) => repoDirOf(projectDir, repo));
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
  const githubRepos = [...new Set(dirs.flatMap((dir) => githubRepoIn(dir) ?? []))];
  questions.push(issueSyncQuestion(settings.issue_sync, githubRepos), ...roleModelQuestions(inputs.models, settings.role_models));
  // A hook in another language is left alone, so it takes no question.
  for (const hook of foreignHooks(projectDir, repos)) if (hook.program === null) questions.push(pushGateQuestion(hook.dir, hook.file));
  return { name: ONBOARD, questions };
}

/** The questions a session asks on the host's cards; the rest are asked only on a terminal. */
export function sessionQuestions(questionnaire: Questionnaire): Questionnaire {
  return { name: questionnaire.name, questions: questionnaire.questions.filter((question) => question.asked === "everywhere") };
}

/** The values tmb recommends for the settings that have no card in a session and are still empty. */
export type OnboardRecommended = { base_branch?: string; checks?: string[] };

/**
 * What tmb recommends for the empty settings a session shows no card for: the base branch git
 * points at and the checks the project's files name. None in a workspace, where init gave each
 * repo its own; the shared folders are the planner's to name.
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

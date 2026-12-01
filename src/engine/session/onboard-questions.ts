// Onboard's questionnaire, built once from the project's state: what each question says, the
// options with the recommended one first and why, and the actual values tmb found. The planner
// shows it on the host's cards and `tmb onboard` walks it on a terminal; both ask the same thing.
import { FALLBACK_BASE_BRANCH, scanWorkflow } from "../workspace/index.ts";
import { foreignHooks } from "../gates/index.ts";
import { type Answers, type Question, type Questionnaire } from "./questionnaire.ts";
import { repoDirOf, workingRepos } from "../workspace/index.ts";
import type { ModelAdvice } from "../team/index.ts";
import type { Settings } from "../workspace/index.ts";
import { ONBOARD, type OnboardKind, onboardQuestionId, onboardQuestionOf } from "./onboard-question-ids.ts";
import { issueSyncQuestion } from "./onboard-mode-questions.ts";
import { type NamedScan, repoWorkflowQuestion, repoWorkflowsQuestion, type WorkflowOverride, type WorkflowScan, workflowQuestion } from "./onboard-workflow-questions.ts";
import { roleModelQuestions } from "./onboard-model-questions.ts";
import { baseBranchQuestion, checksQuestion, pushGateQuestion, sharedFoldersQuestion } from "./onboard-repo-questions.ts";

/** Reads one repo's branching facts and the preset they point to; a test passes a fake. */
export type ScanRepo = (dir: string) => WorkflowScan;

/** What the questionnaire is built with besides the settings: the host's advice on models, the scan, and the planner's own recommendations. */
export type OnboardInputs = {
  /** The host's advice on its models, from its adapter; without it no role's model is asked. */
  models?: ModelAdvice;
  /** Reads a repo's branching facts; scanWorkflow by default. Each repo is scanned once per questionnaire. */
  scan?: ScanRepo;
  /** The planner's own recommendation for a workflow card, by repo; the key "" is the project's or the workspace's card. */
  overrides?: Readonly<Record<string, WorkflowOverride>>;
};

/** The key of the project's or the workspace's card in `overrides`. */
export const WORKSPACE_CARD = "";

/**
 * Onboard's whole questionnaire for the project as `settings` holds it. In a workspace each repo
 * tmb works in has its own base branch, checks and shared folders, and, with several of them, its
 * own workflow card, asked for the repos the Human names on the repos card. The workflow cards come
 * from a scan of each repo's branches, read once here. Reads the project's git and files, and
 * GitHub through gh when signed in; changes nothing.
 */
export function onboardQuestionnaire(projectDir: string, settings: Settings, inputs: OnboardInputs = {}): Questionnaire {
  const scan = inputs.scan ?? scanWorkflow;
  const overrides = inputs.overrides ?? {};
  const questions: Question[] = [];
  const repos = settings.repos;
  let scans: NamedScan[];
  if (repos === null) {
    scans = [{ repo: null, scan: scan(projectDir) }];
    questions.push(
      baseBranchQuestion(projectDir, null, settings.base_branch, null),
      workflowQuestion(scans, settings.review_mode, overrides[WORKSPACE_CARD]),
      checksQuestion(projectDir, null, settings.checks),
      sharedFoldersQuestion(null, settings.shared_folders),
    );
  } else {
    const working = workingRepos(repos);
    scans = working.map((repo) => ({ repo, scan: scan(repoDirOf(projectDir, repo)) }));
    questions.push(workflowQuestion(scans, settings.review_mode, overrides[WORKSPACE_CARD]));
    if (working.length > 1) questions.push(repoWorkflowsQuestion(working, new Set(working.filter((repo) => repos[repo]!.review_mode !== undefined))));
    for (const [at, repo] of working.entries()) {
      const policy = repos[repo]!;
      const dir = repoDirOf(projectDir, repo);
      questions.push(
        baseBranchQuestion(dir, repo, policy.base_branch ?? null, FALLBACK_BASE_BRANCH),
        checksQuestion(dir, repo, policy.checks ?? null),
        sharedFoldersQuestion(repo, policy.shared_folders ?? null),
      );
      if (working.length > 1) questions.push(repoWorkflowQuestion({ repo, scan: scans[at]!.scan }, policy.review_mode, overrides[repo]));
    }
  }
  const githubRepos = [...new Set(scans.flatMap(({ scan: one }) => (one.evidence.github === null ? [] : [one.evidence.github.repo])))];
  questions.push(issueSyncQuestion(settings.issue_sync, githubRepos), ...roleModelQuestions(inputs.models, settings.role_models));
  // A hook in another language is left alone, so it takes no question.
  for (const hook of foreignHooks(projectDir, repos)) if (hook.program === null) questions.push(pushGateQuestion(hook.dir, hook.file));
  return { name: ONBOARD, questions };
}

/** Whether a question is passed over, given the answers so far: a repo's own workflow card is asked only when the repos card names the repo. */
export function onboardPassedOver(question: Question, answers: Answers): boolean {
  const named = onboardQuestionOf(question.id);
  if (named?.kind !== "workflow" || named.about === null) return false;
  const picked = answers[onboardQuestionId("repo_modes")];
  return !(Array.isArray(picked) ? picked : picked === undefined ? [] : [picked]).includes(named.about);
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

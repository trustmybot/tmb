// Onboard's questionnaire, built once from the project's state: what each question says, the
// options with the recommended one first and why, and the actual values tmb found. The planner
// shows it on the host's cards and `tmb onboard` walks it on a terminal; both ask the same thing.
import { detectBaseBranchWithEvidence, FALLBACK_BASE_BRANCH } from "../workspace/index.ts";
import { detectChecks } from "../gates/index.ts";
import { foreignHooks } from "../gates/push-gate.ts";
import { type Answer, AnswerError, type Answers, checkAnswer, NO, type Question, type Questionnaire, type QuestionOption, YES } from "./questionnaire.ts";
import { repoDirOf, workingRepos } from "../workspace/index.ts";
import { type ModelAdvice, parseRoleModel, SESSION_MODEL, sameRoleModel } from "../team/index.ts";
import { SUBAGENT_ROLES } from "../team/index.ts";
import {
  AVAILABLE_REVIEW_MODES,
  DEFAULT_ISSUE_SYNC,
  ISSUE_SYNC_COSTS,
  ISSUE_SYNC_MODES,
  type IssueSync,
  RECOMMENDED_REVIEW_MODE,
  REVIEW_MODE_COSTS,
  type ReviewMode,
  type RoleModel,
  roleModelText,
  type RoleModels,
  SettingError,
  type Settings,
  validateSetting,
  WORKSPACE_REVIEW_MODE,
} from "../workspace/index.ts";

/** The questionnaire's name, and the kinds of question it holds: a question's id is its kind, or `<kind>:<repo or folder>`. */
export const ONBOARD = "onboard";
export const ONBOARD_KINDS = ["review_mode", "repo_modes", "issue_sync", "role_model", "base_branch", "checks", "shared_folders", "push_gate"] as const;
export type OnboardKind = (typeof ONBOARD_KINDS)[number];

/** A question's id: its kind, and the repo or folder it is about when it is not about the whole project. */
export function onboardQuestionId(kind: OnboardKind, about: string | null = null): string {
  return about === null ? kind : `${kind}:${about}`;
}

/** The kind and the repo or folder a question id names; null for an id that is not onboard's. */
export function onboardQuestionOf(id: string): { kind: OnboardKind; about: string | null } | null {
  const at = id.indexOf(":");
  const kind = at === -1 ? id : id.slice(0, at);
  if (!ONBOARD_KINDS.includes(kind as OnboardKind)) return null;
  return { kind: kind as OnboardKind, about: at === -1 ? null : id.slice(at + 1) };
}

const MODE_LABELS: Record<ReviewMode, string> = { agile: "Once per feature (agile)", truest: "Every task (truest)" };
const SYNC_LABELS: Record<IssueSync, string> = { open: "Open issues", all: "All issues", off: "None" };

function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The stored option first, then the recommended one, then the rest in the order given. */
function inOrder(options: QuestionOption[]): QuestionOption[] {
  const rank = (option: QuestionOption) => (option.stored ? 0 : option.recommended ? 1 : 2);
  return options.map((option, at) => ({ option, at })).sort((a, b) => rank(a.option) - rank(b.option) || a.at - b.at).map(({ option }) => option);
}

function reviewModeQuestion(stored: ReviewMode | null): Question {
  return {
    id: onboardQuestionId("review_mode"),
    topic: "Review mode",
    leadIn:
      "tmb splits a feature into tasks, and has a second agent review the code your agents write before it can merge. How often it reviews, which tmb calls the review mode, decides how many tokens the project uses, so the choice is yours.",
    question: "How often should changes be reviewed?",
    kind: "pick_one",
    options: inOrder(
      AVAILABLE_REVIEW_MODES.map((mode) => ({
        value: mode,
        label: MODE_LABELS[mode],
        detail: sentence(REVIEW_MODE_COSTS[mode]),
        ...(mode === RECOMMENDED_REVIEW_MODE ? { recommended: true as const, reason: "the whole branch is still reviewed before it merges, for the fewer tokens" } : {}),
        ...(mode === stored ? { stored: true as const } : {}),
      })),
    ),
    found: [],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}

/**
 * The one offer in a workspace of several repos, asked after the workspace's review mode: whether
 * any repo takes a mode of its own. Each repo is asked its mode only on a yes; a no leaves every
 * repo asked about on the workspace's. Enter is yes while a repo has a mode of its own, else no.
 */
function repoModesQuestion(anyOwn: boolean): Question {
  return {
    id: onboardQuestionId("repo_modes"),
    topic: "Repo reviews",
    leadIn:
      "This workspace holds several repos. How often changes are reviewed is answered once for the whole workspace, and a repo can have an answer of its own, to be reviewed more or less often than the rest.",
    question: "Should any repo be reviewed more or less often than the rest of the workspace?",
    kind: "pick_one",
    options: inOrder([
      {
        value: NO,
        label: "No, one answer for every repo",
        detail: "Every repo follows the workspace's answer, and a repo that has its own now gives it up.",
        recommended: true,
        reason: "one answer for every repo is the simplest to follow",
        ...(anyOwn ? {} : { stored: true as const }),
      },
      {
        value: YES,
        label: "Yes, ask me for each repo",
        detail: "tmb asks about each repo in turn, and each one keeps the workspace's answer or takes its own.",
        ...(anyOwn ? { stored: true as const } : {}),
      },
    ]),
    found: [],
    other: null,
    humanOnly: true,
    asked: "terminal",
  };
}

/** A repo's own review mode in a workspace of several repos: the workspace's, or one of its own. */
function repoReviewModeQuestion(repo: string, stored: ReviewMode | undefined): Question {
  return {
    id: onboardQuestionId("review_mode", repo),
    topic: `${repo} review`,
    leadIn: `tmb has a second agent review the code your agents write before it can merge, and a repo can be reviewed more or less often than the rest of the workspace. This question is about the repo ${repo}.`,
    question: `How often should changes in ${repo} be reviewed?`,
    kind: "pick_one",
    options: inOrder([
      {
        value: WORKSPACE_REVIEW_MODE,
        label: "Same as the workspace",
        detail: "It follows the answer you gave for the whole workspace, now and when that changes.",
        recommended: true,
        reason: "one answer for every repo is the simplest to follow",
        ...(stored === undefined ? { stored: true as const } : {}),
      },
      ...AVAILABLE_REVIEW_MODES.map((mode) => ({
        value: mode,
        label: MODE_LABELS[mode],
        detail: sentence(REVIEW_MODE_COSTS[mode]),
        ...(mode === stored ? { stored: true as const } : {}),
      })),
    ]),
    found: [],
    other: null,
    humanOnly: true,
    asked: "terminal",
  };
}

function issueSyncQuestion(stored: IssueSync | null): Question {
  return {
    id: onboardQuestionId("issue_sync"),
    topic: "Issue sync",
    leadIn: "tmb keeps its own record of the project's issues, and can copy the issues of the project's GitHub repo into it, so your agents see them.",
    question: "Which of the GitHub repo's issues should tmb copy in?",
    kind: "pick_one",
    options: inOrder(
      ISSUE_SYNC_MODES.map((mode) => ({
        value: mode,
        label: SYNC_LABELS[mode],
        detail: sentence(ISSUE_SYNC_COSTS[mode]),
        ...(mode === DEFAULT_ISSUE_SYNC ? { recommended: true as const, reason: "your agents see the work that is open, and the copy stays fast and small" } : {}),
        ...(mode === stored ? { stored: true as const } : {}),
      })),
    ),
    found: [],
    other: null,
    humanOnly: true,
    asked: "everywhere",
  };
}

/** What each subagent role tmb ships does, for the question on its model; a role not here is named alone. */
const ROLE_WORK: Readonly<Record<string, { topic: string; does: string }>> = {
  worker: { topic: "Worker model", does: "tmb hands each task to the worker, a separate agent that writes the task's code." },
  reviewer: { topic: "Review model", does: "tmb has the reviewer, a separate agent, check the code your agents wrote before it can merge." },
};

/**
 * The model and effort a subagent role runs on: the pairs the host's adapter offers, its recommended
 * one first, then the session's own. `stored` is the role's pair, null for the session's, or
 * undefined while the setting was never chosen.
 */
function roleModelQuestion(role: string, advice: ModelAdvice, stored: RoleModel | null | undefined): Question | null {
  const choices = advice.choices(role);
  if (choices.length === 0) return null;
  const work = ROLE_WORK[role] ?? { topic: `${role} model`, does: `tmb starts the ${role}, a separate agent, for the work the project created it for.` };
  const options: QuestionOption[] = choices.map((choice, at) => ({
    value: roleModelText(choice),
    label: choice.label,
    detail: choice.detail,
    ...(at === 0 ? { recommended: true as const, reason: choice.reason ?? "it is the pair your host recommends for this work" } : {}),
    ...(stored !== null && stored !== undefined && sameRoleModel(choice, stored) ? { stored: true as const } : {}),
  }));
  // A pair the Human typed, which the host does not offer, is offered too, so Enter keeps it.
  if (stored !== null && stored !== undefined && !choices.some((choice) => sameRoleModel(choice, stored))) {
    options.push({ value: roleModelText(stored), label: stored.effort === undefined ? stored.model : `${stored.model}, ${stored.effort} effort`, detail: "The model you typed earlier.", stored: true });
  }
  options.push({
    value: SESSION_MODEL,
    label: "Same as this session",
    detail: "No model of its own: it runs on whatever model and effort the session that starts it runs on, which may be the dearest one.",
    ...(stored === null ? { stored: true as const } : {}),
  });
  return {
    id: onboardQuestionId("role_model", role),
    topic: work.topic,
    leadIn: `${work.does} It can run on an AI model and an effort of its own, whatever this session runs on: a stronger model or a higher effort does harder work and uses more tokens.`,
    question: `Which model and effort should the ${role} run on?`,
    kind: "pick_one",
    options: inOrder(options),
    found: [],
    other: "a model's name as your host knows it, or a model's name, a colon and an effort",
    humanOnly: true,
    asked: "everywhere",
  };
}

/** The questions on the models of the subagent roles tmb ships, as the host's adapter offers them; none without its advice. */
function roleModelQuestions(advice: ModelAdvice | undefined, stored: RoleModels | null): Question[] {
  if (advice === undefined) return [];
  return SUBAGENT_ROLES.map((role) => roleModelQuestion(role.name, advice, stored === null ? undefined : (stored[role.name] ?? null))).filter((question): question is Question => question !== null);
}

/** `repo` is null in a single-repo project; `fallback` is the branch offered when neither the record nor git names one. */
function baseBranchQuestion(dir: string, repo: string | null, stored: string | null, fallback: string | null): Question {
  const detected = detectBaseBranchWithEvidence(dir);
  const options: QuestionOption[] = [];
  if (stored !== null) options.push({ value: stored, label: stored, detail: "The branch pull requests merge into today.", stored: true });
  if (detected !== null && detected.branch !== stored) {
    options.push({ value: detected.branch, label: detected.branch, detail: "The branch git points at.", recommended: true, reason: `it is ${detected.from}` });
  } else if (detected !== null) {
    options[0] = { ...options[0]!, recommended: true, reason: `git points at it too: it is ${detected.from}` };
  }
  if (options.length === 0 && fallback !== null) {
    options.push({ value: fallback, label: fallback, detail: "The usual name of a repo's main line.", recommended: true, reason: "git names no branch here, and this is the usual name" });
  }
  const where = repo === null ? "" : ` in the repo ${repo}`;
  return {
    id: onboardQuestionId("base_branch", repo),
    topic: repo === null ? "Base branch" : `${repo} base`,
    leadIn: `tmb starts every piece of work${where} from one branch and opens its pull requests into the same branch: the base branch.`,
    question: `Which branch do pull requests${where} merge into?`,
    kind: "pick_one",
    options: inOrder(options),
    found: detected === null ? [] : [`git points at the branch ${detected.branch} (${detected.from})`],
    other: "another branch's name",
    humanOnly: false,
    asked: "terminal",
  };
}

function checksQuestion(dir: string, repo: string | null, stored: string[] | null): Question {
  const detected = detectChecks(dir);
  const options: QuestionOption[] = (stored ?? []).map((check) => ({ value: check, label: check, detail: "Runs today before a piece of work is accepted.", stored: true as const }));
  for (const check of detected) {
    if (stored?.includes(check)) continue;
    options.push({ value: check, label: check, detail: "A command the project's own files name.", recommended: true, reason: "the project already runs it" });
  }
  options.push({
    value: "none",
    label: "No checks",
    detail: "tmb accepts work without running anything, so nothing catches a broken change before the review.",
    clears: true,
    ...(stored !== null && stored.length === 0 ? { stored: true as const } : {}),
  });
  const where = repo === null ? "" : ` in the repo ${repo}`;
  return {
    id: onboardQuestionId("checks", repo),
    topic: repo === null ? "Checks" : `${repo} checks`,
    leadIn: `Checks are the shell commands, such as the tests and the linter, that must pass before tmb accepts a piece of work${where}.`,
    question: `Which commands should run as checks${where}?`,
    kind: "pick_several",
    options: inOrder(options),
    found: detected.length === 0 ? ["no command in the project's files"] : detected.map((check) => `the command \`${check}\``),
    other: "another shell command",
    humanOnly: false,
    asked: "terminal",
  };
}

function sharedFoldersQuestion(repo: string | null, stored: string[] | null): Question {
  const where = repo === null ? "" : ` in the repo ${repo}`;
  return {
    id: onboardQuestionId("shared_folders", repo),
    topic: repo === null ? "Shared folders" : `${repo} folders`,
    leadIn: `Each piece of work${where} is done in its own copy of the repo. Shared folders are the folders, such as the dependency folders node_modules or .venv, that every copy links from the main folder instead of installing them again.`,
    question: `Which folders${where} should every copy link from the main folder?`,
    kind: "pick_several",
    options: inOrder([
      ...(stored ?? []).map((folder) => ({ value: folder, label: folder, detail: "Linked into every copy today.", stored: true as const })),
      {
        value: "none",
        label: "No shared folders",
        detail: "Every copy starts without the dependencies, and each piece of work installs them again.",
        clears: true as const,
        ...(stored !== null && stored.length === 0 ? { stored: true as const } : {}),
      },
    ]),
    found: [],
    other: "a folder's path inside the repo",
    humanOnly: false,
    asked: "terminal",
  };
}

/** The Human's yes to tmb adding its one line to a pre-push hook that is another tool's. */
function pushGateQuestion(dir: string, file: string): Question {
  return {
    id: onboardQuestionId("push_gate", dir),
    topic: "Push gate",
    leadIn: `tmb's push gate stops a push that would put work no one reviewed on the base branch. It runs from git's pre-push hook, and in ${dir} that hook, ${file}, is another tool's, so the gate is off there.`,
    question: "Should tmb add its one line to that hook?",
    kind: "consent",
    options: [
      { value: YES, label: "Yes, add the line", detail: "Every push from there asks tmb first; the rest of the hook runs as before." },
      { value: NO, label: "No, leave the hook", detail: "The gate stays off there: a push reaches the remote without tmb's review." },
    ],
    found: [],
    other: null,
    humanOnly: true,
    asked: "terminal",
  };
}

/**
 * Onboard's whole questionnaire for the project as `settings` holds it. In a workspace each repo
 * tmb works in has its own base branch, checks and shared folders, and, with several of them, its
 * own review mode. `models` is the host's advice on its models, from its adapter; without it no
 * role's model is asked. Reads the project's git and files; changes nothing.
 */
export function onboardQuestionnaire(projectDir: string, settings: Settings, models?: ModelAdvice): Questionnaire {
  const questions: Question[] = [];
  const repos = settings.repos;
  if (repos === null) {
    questions.push(
      baseBranchQuestion(projectDir, null, settings.base_branch, null),
      reviewModeQuestion(settings.review_mode),
      checksQuestion(projectDir, null, settings.checks),
      sharedFoldersQuestion(null, settings.shared_folders),
    );
  } else {
    questions.push(reviewModeQuestion(settings.review_mode));
    const working = workingRepos(repos);
    if (working.length > 1) questions.push(repoModesQuestion(working.some((repo) => repos[repo]!.review_mode !== undefined)));
    for (const repo of working) {
      const policy = repos[repo]!;
      const dir = repoDirOf(projectDir, repo);
      questions.push(
        baseBranchQuestion(dir, repo, policy.base_branch ?? null, FALLBACK_BASE_BRANCH),
        checksQuestion(dir, repo, policy.checks ?? null),
        sharedFoldersQuestion(repo, policy.shared_folders ?? null),
      );
      if (working.length > 1) questions.push(repoReviewModeQuestion(repo, policy.review_mode));
    }
  }
  questions.push(issueSyncQuestion(settings.issue_sync), ...roleModelQuestions(models, settings.role_models));
  // A hook in another language is left alone, so it takes no question.
  for (const hook of foreignHooks(projectDir, repos)) if (hook.program === null) questions.push(pushGateQuestion(hook.dir, hook.file));
  return { name: ONBOARD, questions };
}

/** Whether a question is passed over, given the answers so far: a repo's own review mode is asked only after a yes to the offer. */
export function onboardPassedOver(question: Question, answers: Answers): boolean {
  const named = onboardQuestionOf(question.id);
  return named?.kind === "review_mode" && named.about !== null && answers[onboardQuestionId("repo_modes")] !== YES;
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
      const pair = parseRoleModel(answer as string);
      return pair === null ? SESSION_MODEL : roleModelText(pair);
    }
  } catch (error) {
    if (error instanceof SettingError) throw new AnswerError(`${question.topic}: ${error.message}`);
    throw error;
  }
  return answer;
}

/** A repo's answers; `review_mode` is its own mode, or the word for the workspace's. */
export type RepoAnswers = { base_branch?: string; checks?: string[]; shared_folders?: string[]; review_mode?: ReviewMode | typeof WORKSPACE_REVIEW_MODE };

/** Checked answers as the settings they are for; a question no one answered is left out. */
export type OnboardAnswers = {
  base_branch?: string;
  review_mode?: ReviewMode;
  checks?: string[];
  shared_folders?: string[];
  issue_sync?: IssueSync;
  /** In a workspace of several repos: whether any repo takes a review mode of its own; a no takes each asked repo's own away. */
  repo_modes?: boolean;
  /** Each role's model by the role's name: its pair, or null for the session's. */
  role_models: Record<string, RoleModel | null>;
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
      sorted.repo_modes = answer === YES;
      continue;
    }
    if (kind === "role_model") {
      if (about !== null) sorted.role_models[about] = parseRoleModel(answer as string);
      continue;
    }
    const into: Record<string, unknown> = about === null ? sorted : (sorted.repos[about] ??= {});
    into[kind] = answer;
  }
  return sorted;
}

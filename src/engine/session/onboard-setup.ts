// What setup may ask: onboard's questions in two groups, ranked, and the ones the planner picks of
// them. The rule is in docs/flows/2_ONBOARD.md ("What setup may ask").
import { runGit } from "../platform/index.ts";
import { listRepos, listsSource, repoDirOf, type Settings } from "../workspace/index.ts";
import { syncUnset } from "./onboard-mode-questions.ts";
import { type OnboardKind, onboardQuestionOf } from "./onboard-question-ids.ts";
import { AnswerError, type Question, type Questionnaire } from "./questionnaire.ts";

/** The groups, in the order they are shown, each with its kinds of question ranked by the harm a wrong value does when nobody is asked. */
const RANKING = {
  remote: ["base_branch", "account", "issue_sync", "mentions_from", "lists"],
  workspace: ["push_gate", "checks", "shared_folders"],
} as const satisfies Record<string, readonly OnboardKind[]>;
export type SetupGroupName = keyof typeof RANKING;
const GROUP_NAMES = Object.keys(RANKING) as SetupGroupName[];

/** The most groups one setup shows, and the most questions in each. */
export const SETUP_LIMITS = { groups: GROUP_NAMES.length, questions: 4 } as const;

export type SetupGroup = { group: SetupGroupName; questions: Question[] };

/** A question the planner may ask, with the value tmb sets when it does not, null for none, and what tmb found that bears on it. */
export type MayAsk = { id: string; question: string; sets: string | string[] | null; found: string[] };

/** Whether nothing is stored that answers a question. */
function isOpen(question: Question, settings: Settings): boolean {
  return onboardQuestionOf(question.id)!.kind === "issue_sync" ? syncUnset(settings.sync) : !question.options.some((option) => option.stored);
}

const hasRemote = (dir: string): boolean => runGit(dir, ["remote"]).stdout.trim() !== "";

/** The session's questions with no stored answer, by group and in rank order; a group with none is left out, as the remote's is with no remote. */
export function setupGroups(questionnaire: Questionnaire, projectDir: string, settings: Settings): SetupGroup[] {
  const open = questionnaire.questions.filter((question) => question.asked === "everywhere" && isOpen(question, settings));
  let onGitHub: boolean | undefined;
  /** Whether the remote a question is about is there: the repo's own for its base branch, else one on GitHub. */
  const hasItsRemote = (question: Question): boolean => {
    const { kind, about } = onboardQuestionOf(question.id)!;
    if (kind === "base_branch") return hasRemote(about === null ? projectDir : repoDirOf(projectDir, about));
    return (onGitHub ??= listRepos(settings).some((repo) => listsSource(projectDir, settings, repo).remote !== null));
  };
  return GROUP_NAMES.map((group) => ({
    group,
    questions: RANKING[group]
      .flatMap((kind) => open.filter((question) => onboardQuestionOf(question.id)!.kind === kind))
      .filter((question) => group !== "remote" || hasItsRemote(question)),
  })).filter(({ questions }) => questions.length > 0);
}

/** What the planner weighs beside the question's own findings. */
function bearing(question: Question): string[] {
  const { kind } = onboardQuestionOf(question.id)!;
  const recommended = question.options.filter((option) => option.recommended);
  if (kind === "account" && recommended.length === 0) return [`gh is signed in as several logins: ${question.options.filter((option) => !option.clears && option.value !== "none").map((option) => option.value).join(", ")}`];
  if (kind === "checks" && recommended.length === 0) return ["the project's files name no command"];
  if (kind === "shared_folders") return ["tmb detects no folder: the repo's install step says which it fills"];
  return [...new Set(recommended.flatMap((option) => option.reason ?? []))];
}

export function mayAsk(question: Question): MayAsk {
  const values = question.options.filter((option) => option.recommended).map((option) => option.value);
  const sets = question.kind === "pick_several" ? values : values[0];
  return { id: question.id, question: question.question, sets: sets === undefined || sets.length === 0 ? null : sets, found: [...question.found, ...bearing(question)] };
}

/** The questions `ids` pick, in their groups and rank order. Throws AnswerError for an id that may not be asked now, and for more of one group than it takes. */
export function pickedGroups(groups: readonly SetupGroup[], ids: readonly string[]): SetupGroup[] {
  const known = groups.flatMap(({ questions }) => questions.map(({ id }) => id));
  const unknown = ids.filter((id) => !known.includes(id));
  if (unknown.length > 0) {
    throw new AnswerError(`${unknown.join(", ")}: no question that may be asked now. ${known.length === 0 ? "There is none" : `They are ${known.join(", ")}`}.`);
  }
  const picked = groups.map(({ group, questions }) => ({ group, questions: questions.filter(({ id }) => ids.includes(id)) })).filter(({ questions }) => questions.length > 0);
  for (const { group, questions } of picked) {
    if (questions.length > SETUP_LIMITS.questions) {
      throw new AnswerError(`the ${group} group takes at most ${SETUP_LIMITS.questions} questions, and ${questions.length} are picked: ${questions.map(({ id }) => id).join(", ")}. Leave out those whose wrong value does the least harm, which come last.`);
    }
  }
  return picked;
}

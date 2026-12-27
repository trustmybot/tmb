// What setup may ask: onboard's questions in two groups, ranked, and the ones the planner picks of
// them, with the models' questions, which are never listed and are asked by their ids. The rule is in docs/flows/2_ONBOARD.md ("What setup may ask").
import { runGit } from "../platform/index.ts";
import { listRepos, listsSource, repoDirOf, type Settings } from "../workspace/index.ts";
import { LOCAL_MODEL_CHOICE } from "./onboard-model-questions.ts";
import { syncUnset } from "./onboard-mode-questions.ts";
import { MAX_OPTIONS } from "./onboard-options.ts";
import { type OnboardKind, onboardQuestionOf } from "./onboard-question-ids.ts";
import { AnswerError, type Question, type Questionnaire } from "./questionnaire.ts";

/** The groups, in the order they are shown, each with its kinds of question ranked by the harm a wrong value does when nobody is asked. */
const RANKING = {
  remote: ["base_branch", "account", "issue_sync", "mentions_from", "lists"],
  workspace: ["push_gate", "checks", "shared_folders"],
} as const satisfies Record<string, readonly OnboardKind[]>;
export type SetupGroupName = keyof typeof RANKING;
const GROUP_NAMES = Object.keys(RANKING) as SetupGroupName[];

/** The most groups one setup shows, the most questions in each, which a call that asks about models holds in all, and the most options of a question. */
export const SETUP_LIMITS = { groups: GROUP_NAMES.length, questions: 4, options: MAX_OPTIONS } as const;

export type SetupGroup = { group: SetupGroupName; questions: Question[] };
/** What one call asks about together: a group of setup's, or the models. */
export type AskedGroup = { group: SetupGroupName | "models"; questions: Question[] };

/** Whether an id is one of a role's model questions, asked only when the user wants another model. */
export function isModelQuestion(id: string): boolean {
  const kind = onboardQuestionOf(id)?.kind;
  return kind === "role_model" || kind === "local_model";
}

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

/** The question with no more options than one shows, the others named in `found` as text to type; the one that clears and the local model's stay. */
function withinOptions(question: Question): Question {
  const { options } = question;
  if (options.length <= SETUP_LIMITS.options) return question;
  const stays = (option: Question["options"][number]) => option.clears === true || option.value === LOCAL_MODEL_CHOICE;
  const others = options.filter((option) => !stays(option));
  const dropped = others.slice(SETUP_LIMITS.options - (options.length - others.length));
  return { ...question, options: options.filter((option) => !dropped.includes(option)), found: [...question.found, `more answers to type: ${dropped.map(({ label }) => label).join(", ")}`] };
}

/** Why ids pick no question: those that may be picked, and for a model's what the user can do instead. */
function unknownIds(unknown: readonly string[], known: readonly string[], models: readonly string[]): AnswerError {
  const wanted = unknown.some(isModelQuestion) ? " There is no model to offer for a role whose question is missing here: this host names none, or no local model it can use was found on this machine. The user can still name one, which settings_set stores in role_models, a local one with its server." : "";
  return new AnswerError(
    `${unknown.join(", ")}: no question that may be asked now. ${known.length === 0 ? "There is none" : `They are ${known.join(", ")}`}.` +
      `${models.length === 0 ? "" : ` When the user wants another model: ${models.join(", ")}.`}${wanted}`,
  );
}

/**
 * The questions `ids` pick, in their groups and rank order, then those of `models`. Throws AnswerError
 * for an id that may not be asked now, and for more questions than a group, or a call on models, takes.
 */
export function pickedGroups(groups: readonly SetupGroup[], ids: readonly string[], models: readonly Question[] = []): AskedGroup[] {
  const known = groups.flatMap(({ questions }) => questions.map(({ id }) => id));
  const modelIds = models.map(({ id }) => id);
  const unknown = ids.filter((id) => !known.includes(id) && !modelIds.includes(id));
  if (unknown.length > 0) throw unknownIds(unknown, known, modelIds);
  const all: AskedGroup[] = [...groups, { group: "models", questions: [...models] }];
  const picked = all.map(({ group, questions }) => ({ group, questions: questions.filter(({ id }) => ids.includes(id)).map(withinOptions) })).filter(({ questions }) => questions.length > 0);
  for (const { group, questions } of picked) {
    if (questions.length > SETUP_LIMITS.questions) {
      throw new AnswerError(`the ${group} group takes at most ${SETUP_LIMITS.questions} questions, and ${questions.length} are picked: ${questions.map(({ id }) => id).join(", ")}. Leave out those whose wrong value does the least harm, which come last.`);
    }
  }
  const count = picked.reduce((sum, { questions }) => sum + questions.length, 0);
  if (count > SETUP_LIMITS.questions && picked.some(({ group }) => group === "models")) {
    throw new AnswerError(`a call that asks about models takes at most ${SETUP_LIMITS.questions} questions, and ${count} are picked. Ask about the models in a call of their own.`);
  }
  return picked;
}

// Onboarding's questions for tests: a project in which setup has one to ask, and the questions an older
// session's cards hold, which setup no longer asks and settings_answer still reads.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { keepBackfillAccount, LOCAL_MODEL_CHOICE, type OnboardInputs, onboardQuestionnaire, type Question, type Questionnaire, type QuestionOption, readSettings, sessionQuestions, writeSetting } from "../../src/engine/index.ts";
import type { Store } from "../../src/engine/record/index.ts";
import { emptyRepo } from "./project.ts";

/** An origin on GitHub in `repo`, and the login a poll's batched ask named for it. */
export function signedIn(store: Store, repo: string, remote: string, login: string): void {
  execFileSync("git", ["-C", repo, "remote", "add", "origin", `https://github.com/${remote}.git`]);
  keepBackfillAccount(store, `github.com/${remote}`, login);
}

/** The logins of severalLogins, in the order they are offered. */
export const LOGINS = ["api-login", "web-login"] as const;

/** Makes the project a workspace whose two repos are signed in as two logins, so setup asks which is the user's. */
export function severalLogins(store: Store, project: string): void {
  for (const [at, name] of ["api", "web"].entries()) {
    emptyRepo(path.join(project, name), "main");
    signedIn(store, path.join(project, name), `octo/${name}`, LOGINS[at]!);
  }
  writeSetting(store, { kind: "human" }, "repos", { api: { base_branch: "main" }, web: { base_branch: "main" } });
}

/** A role's model question as an older session laid it out: the recommended pair first, and each local model found an option of its own. */
function olderModelQuestion(question: Question, { localModels = [] }: OnboardInputs): Question {
  const now = question.options.filter(({ value }) => value !== LOCAL_MODEL_CHOICE);
  const local = localModels
    .flatMap(({ name, url, models }) => models.map(({ model }): QuestionOption => ({ value: `${model} at ${url}`, label: `${model} at ${url}`, detail: `On this machine, through ${name}`, whole: true })))
    .filter(({ value }) => !now.some((option) => option.value === value));
  return { ...question, options: [...now.filter(({ recommended }) => recommended), ...now.filter(({ recommended }) => !recommended), ...local] };
}

/** The questions on an older session's cards, which held none on a repo's own setup, as the settings now word them. */
export function olderSessionQuestions(store: Store, project: string, inputs: OnboardInputs = {}): Questionnaire {
  const { name, questions } = sessionQuestions(onboardQuestionnaire(project, readSettings(store), { ...inputs, answering: true }));
  const older = questions.filter(({ id }) => !/^(base_branch|checks|shared_folders|local_model)\b/.test(id));
  return { name, questions: older.map((question) => (question.id.startsWith("role_model:") ? olderModelQuestion(question, inputs) : question)) };
}

/** What settings_questions gives for one group it lays out. */
export type Shown<Layout> = { group: string; show: Layout }[];

// Onboarding's questions for tests: a project in which setup has one to ask, and the questions an older
// session's cards hold, which setup no longer asks and settings_answer still reads.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { keepBackfillAccount, type OnboardInputs, onboardQuestionnaire, type Questionnaire, readSettings, sessionQuestions, writeSetting } from "../../src/engine/index.ts";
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

/** The questions on an older session's cards, which held none on a repo's own setup, as the settings now word them. */
export function olderSessionQuestions(store: Store, project: string, inputs: OnboardInputs = {}): Questionnaire {
  const { name, questions } = sessionQuestions(onboardQuestionnaire(project, readSettings(store), { ...inputs, answering: true }));
  return { name, questions: questions.filter(({ id }) => !/^(base_branch|checks|shared_folders)\b/.test(id)) };
}

/** What settings_questions gives for one group it lays out. */
export type Shown<Layout> = { group: string; show: Layout }[];

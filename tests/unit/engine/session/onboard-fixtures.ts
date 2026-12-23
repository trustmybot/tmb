// Shared setup for the onboard test files, moved verbatim from the file they were split from.
import { afterEach, beforeEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError } from "../../../../src/engine/tools/handlers/index.ts";
import { AnswerError, type Answers, foundSentence, type ModelAdvice, onboardQuestionnaire, type Question, type QuestionUi, readSettings, type Settings } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { emptyRepo } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

export const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "test" };
export const HUMAN: Actor = { kind: "human" };

export let project: string;
export let store: Store;

/** What a made-up host's question UI lays a questionnaire out as: one card, and each question's id by its text. */
export type CardLayout = {
  tool: string;
  cards: { questions: { header: string; question: string; options: { label: string; description: string }[] }[] }[];
  ids: Record<string, string>;
};

const MARK = " (Recommended)";
const textOf = (question: Question) => [question.leadIn, foundSentence(question), question.question].filter((part) => part !== "").join(" ");

/** A made-up host's question UI: each question as it is worded, answered by its text or its id, with a label or a value. */
export const questionUi: QuestionUi = {
  layOut(questionnaire): CardLayout {
    const cards = questionnaire.questions.map((question) => ({
      header: question.topic,
      question: textOf(question),
      options: question.options.map((option) => ({ label: `${option.label}${option.recommended ? MARK : ""}`, description: option.detail })),
    }));
    return { tool: "made_up_question_tool", cards: [{ questions: cards }], ids: Object.fromEntries(questionnaire.questions.map((question) => [textOf(question), question.id])) };
  },
  readAnswers(questionnaire, given): Answers {
    return Object.fromEntries(
      Object.entries(given).map(([key, answer]) => {
        const question = questionnaire.questions.find((each) => each.id === key || textOf(each) === key);
        if (question === undefined) throw new AnswerError(`${JSON.stringify(key)} is no question on the cards`);
        const picked = question.options.find((option) => answer === option.label || answer === `${option.label}${MARK}`);
        return [question.id, picked?.value ?? String(answer)];
      }),
    );
  },
};

export const context = (more: { unattended?: boolean; ui?: boolean } = {}) => ({ projectDir: project, unattended: more.unattended, questionUi: more.ui === false ? undefined : questionUi, host: "host-a" });
export const questions = (settings: Settings = readSettings(store)) => onboardQuestionnaire(project, settings).questions;
export const byId = (id: string, settings?: Settings) => questions(settings).find((question) => question.id === id)!;

export function refusal(run: () => unknown): HandlerError {
  try {
    run();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

/** Every piece of text a question shows the Human. */
export function shown(question: Question): string[] {
  return [question.topic, question.leadIn, question.question, ...question.found, ...(question.other === null ? [] : [question.other]), ...question.options.flatMap((option) => [option.label, option.detail, option.reason ?? ""])];
}

/** A host's advice with made-up names: the engine words the questions from whatever the adapter offers. */
export const ADVICE: ModelAdvice = {
  choices: (role) =>
    role === "worker" || role === "reviewer"
      ? [
          { model: "model-a", effort: "mid", label: "Model A, mid effort", detail: "A fair pair for most work.", reason: "it suits this work" },
          { model: "model-b", label: "Model B", detail: "A cheaper model for light work." },
        ]
      : [],
  startOn: "Name the model on that one start.",
};

/** The per-test setup every test file of this subject runs; bun runs all files in one process, so each file calls it. */
export function setUpEachTest(): void {
  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-onboard-questions-"));
    emptyRepo(project, "trunk");
    writeFileSync(path.join(project, "Cargo.toml"), "");
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
  });

  afterEach(() => {
    store.close();
    rmSync(project, { recursive: true, force: true });
  });
}

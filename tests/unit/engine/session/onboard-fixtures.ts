// Shared setup for the onboard test files, moved verbatim from the file they were split from.
import { afterEach, beforeEach } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askUserQuestion } from "../../../../src/adapters/claude-code/ask-user-question.ts";
import { HandlerError } from "../../../../src/engine/tools/handlers/index.ts";
import { type ModelAdvice, onboardQuestionnaire, openProjectStore, type Question, readSettings, type Settings } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";

export const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "test" };
export const HUMAN: Actor = { kind: "human" };

export let project: string;
export let store: Store;

export const context = (more: { unattended?: boolean; ui?: boolean } = {}) => ({ projectDir: project, unattended: more.unattended, questionUi: more.ui === false ? undefined : askUserQuestion, host: "host-a" });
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
    execFileSync("git", ["init", "-q", "-b", "trunk", project]);
    writeFileSync(path.join(project, "Cargo.toml"), "");
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw opened.error;
    store = opened.store;
  });

  afterEach(() => {
    store.close();
    rmSync(project, { recursive: true, force: true });
  });
}

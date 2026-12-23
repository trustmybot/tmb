// Onboarding on Claude Code end to end: the engine's questions over the adapter's model offers, laid
// out for AskUserQuestion, the Human's picks stored, and each shipped role's pair in its agent file.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askUserQuestion, type AskUserQuestionLayout } from "../../../src/adapters/claude-code/ask-user-question.ts";
import { ASK_TOOL } from "../../../src/adapters/claude-code/host.ts";
import { adapter } from "../../../src/adapters/claude-code/index.ts";
import { onboardAnswer, onboardQuestions } from "../../../src/engine/tools/handlers/index.ts";
import { readSettings, subagentRolesOf } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { openRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-claude-models-"));
  execFileSync("git", ["init", "-q", "-b", "main", project]);
  const opened = openRecord({}, project);
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = () => ({ projectDir: project, questionUi: askUserQuestion, modelAdvice: adapter.recommendModels, host: adapter.id });

describe("the session's questions on Claude Code", () => {
  test("ask issue sync, the worker's model and the reviewer's on one card, and no workflow, Opus at medium effort first, within the tool's limits", async () => {
    const layout = (await onboardQuestions(store, PLANNER, {}, context())).ask as AskUserQuestionLayout;
    expect(layout.tool).toBe(ASK_TOOL.name);
    expect(layout.cards).toHaveLength(1);
    const asked = layout.cards.flatMap((card) => card.questions);
    expect(asked.map((question) => question.header)).toEqual(["Issue sync", "Worker model", "Review model"]);
    for (const model of asked.slice(1)) {
      expect(model.options.map((option) => option.label)).toEqual(["Opus, medium effort (Recommended)", "Opus, high effort", "Sonnet, medium effort", "Same as this session"]);
      expect(model.multiSelect).toBe(false);
    }
    for (const card of layout.cards) {
      expect(card.questions.length).toBeLessThanOrEqual(ASK_TOOL.maxQuestions);
      for (const question of card.questions) {
        expect(question.header.length).toBeLessThanOrEqual(ASK_TOOL.headerLength);
        expect(question.options.length).toBeGreaterThanOrEqual(ASK_TOOL.minOptions);
        expect(question.options.length).toBeLessThanOrEqual(ASK_TOOL.maxOptions);
        for (const option of question.options) expect(option.label.length).toBeLessThanOrEqual(ASK_TOOL.labelLength);
      }
    }
  });

  test("the Human's picks are stored, and each role's agent file then carries its model and effort", async () => {
    const layout = (await onboardQuestions(store, PLANNER, {}, context())).ask as AskUserQuestionLayout;
    const answers: Record<string, string> = {};
    for (const question of layout.cards.flatMap((card) => card.questions)) {
      if (question.header === "Worker model") answers[question.question] = question.options[0]!.label;
      if (question.header === "Review model") answers[question.question] = "Same as this session";
    }
    onboardAnswer(store, PLANNER, { answers }, context());
    expect(readSettings(store).role_models).toEqual({ "claude-code": { worker: { model: "claude-opus-5-5", effort: "medium" }, reviewer: { model: "session" } } });
    adapter.writeRoles(project, subagentRolesOf(store, adapter.id));
    const worker = readFileSync(path.join(project, ".claude", "agents", "worker.md"), "utf8");
    const reviewer = readFileSync(path.join(project, ".claude", "agents", "reviewer.md"), "utf8");
    expect(worker).toContain('model: "claude-opus-5-5"');
    expect(worker).toContain('effort: "medium"');
    // "Same as this session" runs the reviewer on the session's model and effort, whatever its header names.
    expect(reviewer).toContain('model: "inherit"');
    expect(reviewer).not.toMatch(/^effort:/m);
  });
});

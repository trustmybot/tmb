// "Recommend models" on Claude Code: the pairs onboarding offers for the worker and the reviewer,
// the session's questions laid out within AskUserQuestion's limits, and each role's pair written
// into its agent file.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askUserQuestion, type AskUserQuestionLayout } from "../../../../src/adapters/claude-code/ask-user-question.ts";
import { ASK_TOOL, MODELS } from "../../../../src/adapters/claude-code/host.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { START_ON_ANOTHER_MODEL } from "../../../../src/adapters/claude-code/models.ts";
import { onboardAnswer, onboardQuestions, settingsSet } from "../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, readSettings, SUBAGENT_ROLES, subagentRolesOf, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const HUMAN: Actor = { kind: "human" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-claude-models-"));
  execFileSync("git", ["init", "-q", "-b", "main", project]);
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = () => ({ projectDir: project, questionUi: askUserQuestion, modelAdvice: adapter.recommendModels, host: adapter.id });

describe("the models Claude Code recommends", () => {
  test("Opus at medium effort first for the worker and the reviewer, then the others; none for another role", () => {
    for (const role of ["worker", "reviewer"]) {
      const choices = adapter.recommendModels.choices(role);
      expect(choices[0]).toMatchObject({ model: "claude-opus-5-5", effort: "medium", label: "Opus, medium effort" });
      expect(choices[0]!.reason).toBeDefined();
      expect(choices.map((choice) => `${choice.model}:${choice.effort}`)).toEqual(["claude-opus-5-5:medium", "claude-opus-5-5:high", "claude-sonnet-5-5:medium"]);
      for (const choice of choices) {
        // tmb writes a full model ID, never an alias; Claude Code still takes an alias the Human types.
        expect(choice.model).toMatch(/^claude-(opus|sonnet)-\d+-\d+$/);
        expect(MODELS.aliases as readonly string[]).not.toContain(choice.model);
        expect(MODELS.efforts as readonly string[]).toContain(choice.effort!);
      }
    }
    expect(adapter.recommendModels.choices("designer")).toEqual([]);
    expect(adapter.recommendModels.choices("planner")).toEqual([]);
  });

  test("the planner is told how one Agent start names another model or effort", () => {
    expect(adapter.recommendModels.startOn).toBe(START_ON_ANOTHER_MODEL);
    expect(START_ON_ANOTHER_MODEL).toContain("`model` (an alias: opus, sonnet, haiku or fable)");
    expect(START_ON_ANOTHER_MODEL).toContain("`effort` (low, medium, high, xhigh or max)");
    expect(START_ON_ANOTHER_MODEL).toContain("Agent tool call");
  });
});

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

  test("on a second run the stored pair is first; a typed pair is offered and stays within the limits", async () => {
    writeSetting(store, HUMAN, "role_models", { "claude-code": { worker: { model: "claude-sonnet-5-5", effort: "medium" }, reviewer: { model: "claude-opus-5-5", effort: "max" } } });
    const layout = (await onboardQuestions(store, PLANNER, {}, context())).ask as AskUserQuestionLayout;
    const asked = layout.cards.flatMap((card) => card.questions);
    const worker = asked.find((question) => question.header === "Worker model")!;
    expect(worker.options[0]!.label).toStartWith("Sonnet, medium effort");
    const reviewer = asked.filter((question) => question.header.startsWith("Review…"));
    // Five choices are more than one question holds, so the reviewer's is split in two.
    expect(reviewer).toHaveLength(2);
    expect(reviewer[0]!.options[0]!.label).toStartWith("claude-opus-5-5, max effort");
    for (const card of layout.cards) {
      expect(card.questions.length).toBeLessThanOrEqual(ASK_TOOL.maxQuestions);
      for (const question of card.questions) expect(question.options.length).toBeLessThanOrEqual(ASK_TOOL.maxOptions);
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

  // trustmybot/tmb#564: the tool path stores the session word as the CLI does, so the agent file gets inherit.
  test("settings_set with the session word in any case stores the canonical session pair, and the worker's agent file gets inherit", () => {
    settingsSet(store, PLANNER, { role_models: { "claude-code": { worker: { model: "Session" }, reviewer: { model: " SESSION " } } } }, { projectDir: project });
    expect(readSettings(store).role_models).toEqual({ "claude-code": { worker: { model: "session" }, reviewer: { model: "session" } } });
    adapter.writeRoles(project, subagentRolesOf(store, adapter.id));
    const worker = readFileSync(path.join(project, ".claude", "agents", "worker.md"), "utf8").split(/^---$/m)[1]!;
    expect(worker).toMatch(/^model: "inherit"$/m);
    expect(worker).not.toContain("Session");
    // On the session's pair the role runs on the session's own effort, so its file names none.
    expect(worker).not.toMatch(/^effort:/m);
  });
});

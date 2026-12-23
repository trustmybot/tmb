// Onboard's questionnaire (trustmybot/tmb#535): built once in the engine from the project's state,
// with no workflow card, as the planner applies the workflow (2_ONBOARD.md, "The planner recommends
// the workflow"), and the rules every card follows (trustmybot/tmb#441).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  defaultAnswer,
  onboardAnswers,
  onboardQuestionnaire,
  type ModelAdvice,
  onboardRecommended,
  type Question,
  readSettings,
  sessionQuestions,
  SETTING_NAMES,
  type Settings,
  writeSetting,
} from "../../../../src/engine/index.ts";
import { byId, HUMAN, project, questions, setUpEachTest, shown, store } from "./onboard-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

/** A host's offers of models for the roles, as an adapter gives them. */
const MODELS: ModelAdvice = {
  choices: (role) =>
    role === "worker" || role === "reviewer"
      ? [
          { model: "model-a", effort: "mid", label: "Model A, mid effort", detail: "Careful work for a fair number of tokens", reason: "it suits this work" },
          { model: "model-b", label: "Model B", detail: "Fewest tokens, may miss more on hard work" },
        ]
      : [],
  startOn: "Name the model on that one start.",
};

const cards = (settings: Settings = readSettings(store)) => onboardQuestionnaire(project, settings, { models: MODELS });
const card = (id: string, settings?: Settings) => cards(settings).questions.find((question) => question.id === id)!;
const workspace = (apiStrategy?: "github-flow"): Settings => ({ ...readSettings(store), repos: { api: { base_branch: "dev", ...(apiStrategy === undefined ? {} : { branching_strategy: apiStrategy }) }, web: { base_branch: "main" } } });

/** Every card a session shows: issue sync and each role's model, in a project of one repo and in a workspace. */
function sessionCards(): Question[] {
  return [...sessionQuestions(cards()).questions, ...sessionQuestions(cards(workspace("github-flow"))).questions];
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.?!])\s+/).filter((sentence) => sentence.trim() !== "");
}

describe("onboard's questionnaire", () => {
  test("is one list of every question, each a question with options, the recommended one first and its reason; a terminal question has a lead-in", () => {
    const all = questions();
    expect(all.map((question) => question.id)).toEqual(["base_branch", "checks", "shared_folders", "issue_sync"]);
    for (const question of all) {
      if (question.asked === "terminal") expect(question.leadIn.length).toBeGreaterThan(40);
      expect(question.question.endsWith("?")).toBe(true);
      for (const option of question.options) expect(option.detail.length).toBeGreaterThan(10);
    }
    const sync = byId("issue_sync");
    expect(sync.options.map((option) => option.value)).toEqual(["open", "all", "off"]);
    expect(sync.options[0]!.recommended).toBe(true);
    expect(sync.options[0]!.reason).toBeDefined();
  });

  test("carries the actual values tmb found: the branch git points at and the commands the project's files name", () => {
    const base = byId("base_branch");
    expect(base.found).toEqual(["git points at the branch trunk (the current branch, as origin names no default branch)"]);
    expect(base.options[0]).toMatchObject({ value: "trunk", recommended: true });
    expect(base.other).toBe("another branch's name");
    const checks = byId("checks");
    expect(checks.kind).toBe("pick_several");
    expect(checks.found).toEqual(["the command `cargo test`"]);
    expect(checks.options.map((option) => option.value)).toEqual(["cargo test", "none"]);
    expect(checks.options[0]).toMatchObject({ recommended: true, reason: "the project already runs it" });
    expect(checks.options[1]!.clears).toBe(true);
    expect(defaultAnswer(checks)).toEqual(["cargo test"]);
  });

  test("on a second run puts the stored value first, marked, and Enter keeps it", () => {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow", "onboard");
    writeSetting(store, HUMAN, "base_branch", "release");
    writeSetting(store, HUMAN, "checks", ["make check"]);
    writeSetting(store, HUMAN, "shared_folders", []);
    writeSetting(store, HUMAN, "issue_sync", "off");
    expect(byId("base_branch").options.map((option) => [option.value, option.stored ?? false])).toEqual([["release", true], ["trunk", false]]);
    expect(byId("issue_sync").options[0]).toMatchObject({ value: "off", stored: true });
    const checks = byId("checks");
    expect(checks.options.map((option) => option.value)).toEqual(["make check", "cargo test", "none"]);
    expect(defaultAnswer(checks)).toEqual(["make check"]);
    const folders = byId("shared_folders");
    expect(folders.options[0]).toMatchObject({ label: "No shared folders", stored: true });
    expect(defaultAnswer(folders)).toEqual([]);
  });

  test("a consent question recommends nothing and has no answer Enter takes", () => {
    const hook = path.join(project, ".git", "hooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const consent = questions().at(-1)!;
    expect(consent.id).toBe(`push_gate:${project}`);
    expect(consent.kind).toBe("consent");
    expect(consent.options.map((option) => option.value)).toEqual(["yes", "no"]);
    expect(consent.options.some((option) => option.recommended)).toBe(false);
    expect(defaultAnswer(consent)).toBeNull();
    expect(consent.leadIn).toContain(hook);
  });

  test("words no question with a settings key or a term of tmb's it does not explain", () => {
    const hook = path.join(project, ".git", "hooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    for (const question of questions()) {
      // The folder's own path is the Human's, not tmb's wording.
      const text = shown(question).join("\n").replaceAll(project, "");
      // A settings key is told from plain words by its underscore.
      for (const key of SETTING_NAMES.filter((name) => name.includes("_"))) expect(text).not.toContain(key);
      expect(text).not.toMatch(/\b(planner|worker|worktree|settings?|bro|onboard)\b/i);
    }
    expect(byId("base_branch").leadIn).toContain("the base branch");
    expect(byId("checks").leadIn).toStartWith("Checks are the shell commands");
    expect(byId("shared_folders").leadIn).toContain("Shared folders are the folders");
    expect(questions().at(-1)!.leadIn).toStartWith("tmb's push gate stops a push");
  });

  test("a session asks issue sync and no workflow; tmb recommends values for the empty settings with no card", () => {
    const whole = onboardQuestionnaire(project, readSettings(store));
    expect(sessionQuestions(whole).questions.map((question) => question.id)).toEqual(["issue_sync"]);
    expect(onboardRecommended(whole, readSettings(store))).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
    writeSetting(store, HUMAN, "base_branch", "release");
    writeSetting(store, HUMAN, "checks", []);
    expect(onboardRecommended(onboardQuestionnaire(project, readSettings(store)), readSettings(store))).toEqual({});
  });

  test("its answers hold no review mode: a workflow or review_mode id is no question of onboard's", () => {
    expect(() => onboardAnswers({ workflow: "one-per-topic" })).toThrow('"workflow" is not one of onboard\'s questions');
    expect(() => onboardAnswers({ "workflow:api": "one-per-task" })).toThrow('"workflow:api" is not one of onboard\'s questions');
    expect(() => onboardAnswers({ branching_strategy: "feature-branch" })).toThrow('"branching_strategy" is not one of onboard\'s questions');
    expect(() => onboardAnswers({ review_mode: "agile" })).toThrow('"review_mode" is not one of onboard\'s questions');
    expect(() => onboardAnswers({ repo_modes: ["api"] })).toThrow('"repo_modes" is not one of onboard\'s questions');
  });
});

describe("in a workspace", () => {
  test("each repo tmb works in has its own questions, named for it, and no workflow or repos card", () => {
    const settings: Settings = { ...readSettings(store), repos: { api: { base_branch: "dev", checks: ["make"], branching_strategy: "github-flow" }, web: { base_branch: "main" }, old: { exempt: true } } };
    const ids = cards(settings).questions.map((question) => question.id);
    expect(ids).toEqual(["base_branch:api", "checks:api", "shared_folders:api", "base_branch:web", "checks:web", "shared_folders:web", "issue_sync", "role_model:worker", "role_model:reviewer"]);
    expect(byId("base_branch:api", settings).options[0]).toMatchObject({ value: "dev", stored: true });
    expect(sessionQuestions(cards(settings)).questions.map((question) => question.id)).toEqual(["issue_sync", "role_model:worker", "role_model:reviewer"]);
    expect(onboardRecommended(onboardQuestionnaire(project, settings), settings)).toEqual({});
  });
});

// trustmybot/tmb#441, as the Human's decision of 2026-12-18 shortens it: one test per rule, over every card a session shows.
describe("every card", () => {
  test("asks in one line, with no lead-in and no list of what tmb found", () => {
    for (const question of sessionCards()) {
      expect(question.leadIn).toBe("");
      expect(question.found).toEqual([]);
      expect(sentences(question.question)).toHaveLength(1);
      expect(question.question).not.toContain("\n");
      expect(question.question.length).toBeLessThanOrEqual(60);
    }
  });

  test("names no GitHub repo, even when origin names one", () => {
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/me/app.git"]);
    expect(card("issue_sync").found).toEqual([]);
    expect(shown(card("issue_sync")).join("\n")).not.toContain("me/app");
  });

  test("gives each option one short clause, with no reason for the recommended one in it", () => {
    for (const question of sessionCards()) {
      for (const option of question.options) {
        expect(option.detail.length).toBeLessThanOrEqual(50);
        expect(option.detail).not.toMatch(/[.;:]/);
        expect(option.detail).not.toContain("Recommended because");
      }
    }
  });

  test("keeps the worker's and the reviewer's model as two separate questions", () => {
    const models = sessionQuestions(cards()).questions.filter((question) => question.id.startsWith("role_model:"));
    expect(models.map((question) => [question.id, question.question])).toEqual([
      ["role_model:worker", "Model and effort for the worker?"],
      ["role_model:reviewer", "Model and effort for the reviewer?"],
    ]);
  });

  test("is in plain short words, with no setting name or file format", () => {
    for (const question of sessionCards()) {
      const text = shown(question).join("\n");
      for (const key of SETTING_NAMES.filter((name) => name.includes("_"))) expect(text).not.toContain(key);
      expect(text).not.toMatch(/\b(toml|json|yaml|config)\b|\.tmb\b/i);
    }
  });
});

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
  onboardRecommended,
  type Question,
  readSettings,
  sessionQuestions,
  SETTING_NAMES,
  type Settings,
  writeSetting,
} from "../../../../src/engine/index.ts";
import { claudeCodeModels } from "../../../../src/adapters/claude-code/models.ts";
import { byId, HUMAN, project, questions, setUpEachTest, shown, store } from "./onboard-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const cards = (settings: Settings = readSettings(store)) => onboardQuestionnaire(project, settings, { models: claudeCodeModels });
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
  test("is one list of every question, each with a lead-in, a question, and options with the recommended one first and its reason", () => {
    const all = questions();
    expect(all.map((question) => question.id)).toEqual(["base_branch", "checks", "shared_folders", "issue_sync"]);
    for (const question of all) {
      expect(question.leadIn.length).toBeGreaterThan(40);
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

// trustmybot/tmb#441: one test per rule, over every card a session shows.
describe("every card", () => {
  test("opens with what tmb does here, in one or two sentences", () => {
    for (const question of sessionCards()) {
      expect(question.leadIn).toStartWith("tmb ");
      expect(sentences(question.leadIn).length).toBeLessThanOrEqual(2);
    }
  });

  test("says once what each of tmb's own names on it means", () => {
    const cardsShown = sessionCards();
    const once = (text: string, phrase: string) => expect(text.split(phrase).length - 1).toBe(1);
    for (const question of cardsShown) {
      const text = shown(question).join("\n");
      if (question.id === "issue_sync") once(text, "what tmb calls issue sync");
      if (question.id === "role_model:worker") once(text, "the worker, a separate agent");
      if (question.id === "role_model:reviewer") once(text, "the reviewer, a separate agent");
    }
    expect(cardsShown.some((question) => question.id.startsWith("role_model:"))).toBe(true);
  });

  test("gives each option one short line of its benefit and one of its risk or cost", () => {
    for (const question of sessionCards()) {
      for (const option of question.options) {
        for (const line of [option.benefit, option.cost]) {
          expect(line).toBeDefined();
          expect(sentences(line!)).toHaveLength(1);
          expect(line!.length).toBeLessThanOrEqual(100);
          expect(option.detail).toContain(line!);
        }
      }
    }
  });

  test("shows the actual values: the GitHub repo origin names", () => {
    expect(card("issue_sync").found).toEqual([]);
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/me/app.git"]);
    expect(card("issue_sync").found).toEqual(["the GitHub repo me/app"]);
  });

  test("is in plain short sentences, with no setting name or file format", () => {
    for (const question of sessionCards()) {
      const text = shown(question).join("\n");
      for (const key of SETTING_NAMES.filter((name) => name.includes("_"))) expect(text).not.toContain(key);
      expect(text).not.toMatch(/\b(toml|json|yaml|config)\b|\.tmb\b/i);
      for (const piece of [question.leadIn, question.question, ...question.options.flatMap((option) => [option.benefit!, option.cost!])]) {
        for (const sentence of sentences(piece)) expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(30);
      }
    }
  });
});

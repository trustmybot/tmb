// The two tools the planner reads onboard's questionnaire and answers it with (trustmybot/tmb#535):
// settings_questions and settings_answer. The workflow is no question: the planner applies it with
// settings_set (the Human, 2026-12-01: "don't ask user questions, the Planner recommend").
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { AskUserQuestionLayout } from "../../../../src/adapters/claude-code/ask-user-question.ts";
import { OPERATIONS, onboardAnswer, onboardQuestions } from "../../../../src/engine/tools/handlers/index.ts";
import { type Question, readSettings, writeSetting } from "../../../../src/engine/index.ts";
import { context, HUMAN, PLANNER, refusal, setUpEachTest, store, WORKER } from "./onboard-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("settings_questions", () => {
  test("returns the Human's questions as one document, laid out for the host's question UI, with the recommended values and no workflow card", async () => {
    const result = await onboardQuestions(store, PLANNER, {}, context());
    const layout = result.ask as AskUserQuestionLayout;
    expect(layout.tool).toBe("AskUserQuestion");
    expect(layout.cards).toHaveLength(1);
    expect(layout.cards[0]!.questions.map((question) => question.header)).toEqual(["Issue sync"]);
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
    expect(result.no_question).toContain("Apply `recommended` with settings_set");
    expect(result.no_question).toContain("Run branching_strategy_scan, judge its preset, and set it as branching_strategy with settings_set.");
    expect(result.then).toContain("settings_answer in one call");
    // It is one JSON document: what the tool server sends is its text.
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  test("with no question UI, gives the questions as tmb words them, answered by id", async () => {
    const result = await onboardQuestions(store, PLANNER, {}, context({ ui: false }));
    expect((result.ask as Question[]).map((question) => question.id)).toEqual(["issue_sync"]);
    expect(result.then).toContain("each under its question's id");
  });

  test("takes no recommend and no repos: its schema is empty and closed", async () => {
    expect(Object.keys(OPERATIONS.settings_questions.inputSchema.properties ?? {})).toEqual([]);
    await expect(onboardQuestions(store, PLANNER, { recommend: { workflow: { preset: "one-per-task", why: "x" } } }, context())).rejects.toMatchObject({ code: "invalid_input" });
    await expect(onboardQuestions(store, PLANNER, { repos: ["api"] }, context())).rejects.toMatchObject({ code: "invalid_input" });
  });

  test("names the scan only while the review mode is empty", async () => {
    writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
    const result = await onboardQuestions(store, PLANNER, {}, context());
    expect(result.no_question).toContain("Apply `recommended`");
    expect(result.no_question).not.toContain("branching_strategy_scan");
    writeSetting(store, HUMAN, "base_branch", "trunk");
    writeSetting(store, HUMAN, "checks", []);
    expect((await onboardQuestions(store, PLANNER, {}, context())).no_question).toBeUndefined();
  });

  test("in an unattended run, gives nothing to ask, and still has the planner apply the workflow", async () => {
    const result = await onboardQuestions(store, PLANNER, {}, context({ unattended: true }));
    expect(result.ask).toEqual([]);
    expect(result.then).toContain("No one can answer in this run");
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
    expect(result.no_question).toContain("branching_strategy_scan");
  });
});

describe("settings_answer", () => {
  /** The Human's picks on the cards: each question's text with the label picked. */
  async function picks(labels: Record<string, string>): Promise<Record<string, string>> {
    const layout = (await onboardQuestions(store, PLANNER, {}, context())).ask as AskUserQuestionLayout;
    const answers: Record<string, string> = {};
    for (const question of layout.cards.flatMap((card) => card.questions)) {
      const topic = Object.keys(labels).find((name) => question.header === name || question.header.startsWith(`${name} `));
      const option = topic === undefined ? undefined : question.options.find((candidate) => candidate.label.startsWith(labels[topic]!));
      if (option !== undefined) answers[question.question] = option.label;
    }
    return answers;
  }

  test("stores every answer in one call, recorded as the caller's", async () => {
    const result = onboardAnswer(store, PLANNER, { answers: await picks({ "Issue sync": "All issues" }) }, context());
    expect(result).toEqual({ stored: ["Issue sync"], unchanged: [] });
    expect(readSettings(store)).toMatchObject({ branching_strategy: null, issue_sync: "all" });
    expect(store.listSettingChanges().map((change) => change.createdBy)).toEqual([PLANNER]);
    // The same answer again changes nothing.
    expect(onboardAnswer(store, PLANNER, { answers: await picks({ "Issue sync": "All issues" }) }, context())).toEqual({ stored: [], unchanged: ["Issue sync"] });
  });

  test("takes answers by question id too", () => {
    onboardAnswer(store, PLANNER, { answers: { issue_sync: "off" } }, context({ ui: false }));
    expect(readSettings(store).issue_sync).toBe("off");
  });

  test("through the question UI, takes a card's answer under its question's stable id as well as under its text", async () => {
    const layout = (await onboardQuestions(store, PLANNER, {}, context())).ask as AskUserQuestionLayout;
    const text = layout.cards[0]!.questions[0]!.question;
    expect(layout.ids[text]).toBe("issue_sync");
    expect(onboardAnswer(store, PLANNER, { answers: { issue_sync: "All issues" } }, context())).toEqual({ stored: ["Issue sync"], unchanged: [] });
    expect(readSettings(store).issue_sync).toBe("all");
    expect(onboardAnswer(store, PLANNER, { answers: { [text]: "None" } }, context())).toEqual({ stored: ["Issue sync"], unchanged: [] });
    expect(readSettings(store).issue_sync).toBe("off");
  });

  test("refuses an answer under workflow, workflow:<repo> or review_mode, storing nothing and naming settings_set", () => {
    for (const id of ["workflow", "workflow:api", "review_mode", "review_mode:api"]) {
      const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { [id]: "one-per-task", issue_sync: "all" } }, context({ ui: false })));
      expect(refused.code).toBe("invalid_input");
      expect(refused.message).toBe(
        `${JSON.stringify(id)} is no question: the planner applies the preset branching_strategy_scan recommends with settings_set, as branching_strategy or repos.<repo>.branching_strategy. Nothing was stored.`,
      );
    }
    expect(readSettings(store)).toMatchObject({ branching_strategy: null, issue_sync: null });
    expect(store.listSettingChanges()).toEqual([]);
  });

  test("takes no recommend", () => {
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { issue_sync: "all" }, recommend: {} }, context({ ui: false }))).code).toBe("invalid_input");
    expect(readSettings(store).issue_sync).toBeNull();
  });

  test("with one bad answer, stores none of them", () => {
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { issue_sync: "sometimes" } }, context({ ui: false })));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toContain('"sometimes" is not an answer');
    expect(refused.message).toContain("Its answers are: Open issues, All issues, None.");
    expect(refused.message).toEndWith("Nothing was stored.");
    expect(readSettings(store).issue_sync).toBeNull();
    expect(store.listSettingChanges()).toEqual([]);
    // A question that is not on the cards, and a call with no answer, are refused the same way.
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "Which colour?": "blue", issue_sync: "all" } }, context())).code).toBe("invalid_input");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { base_branch: "main", issue_sync: "all" } }, context({ ui: false }))).message).toContain("is not one of the questions settings_questions gave");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: {} }, context())).message).toContain("needs at least one answer");
    expect(readSettings(store).issue_sync).toBeNull();
  });

  test("in an unattended run, stores the answers it is given", () => {
    expect(onboardAnswer(store, PLANNER, { answers: { issue_sync: "all" } }, context({ ui: false, unattended: true }))).toEqual({ stored: ["Issue sync"], unchanged: [] });
  });

  test("is the planner's: another role is refused", () => {
    expect(refusal(() => OPERATIONS.settings_answer.run(store, WORKER, { answers: { issue_sync: "all" } }, context())).message).toContain("the worker may not");
    expect(readSettings(store).issue_sync).toBeNull();
  });
});

describe("in a workspace", () => {
  const workspace = () => writeSetting(store, HUMAN, "repos", { api: { base_branch: "dev" }, web: { base_branch: "main" } });

  test("settings_questions gives no repos card and no repo's workflow card", async () => {
    workspace();
    const result = await onboardQuestions(store, PLANNER, {}, context({ ui: false }));
    expect((result.ask as Question[]).map((question) => question.id)).toEqual(["issue_sync"]);
    expect(result.no_question).toContain("branching_strategy_scan");
  });
});

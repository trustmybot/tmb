// The two tools the planner reads onboard's questionnaire and answers it with (trustmybot/tmb#535):
// settings_questions and settings_answer.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { AskUserQuestionLayout } from "../../../../src/adapters/claude-code/ask-user-question.ts";
import { OPERATIONS, onboardAnswer, onboardQuestions } from "../../../../src/engine/tools/handlers/index.ts";
import { type Question, readSettings, reviewModeChosenVia, writeSetting } from "../../../../src/engine/index.ts";
import { WORKFLOW_PRESETS } from "../../../../src/engine/workspace/index.ts";
import { context, HUMAN, PLANNER, refusal, setUpEachTest, store, WORKER } from "./onboard-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const PRESETS = Object.keys(WORKFLOW_PRESETS).join(", ");

describe("settings_questions", () => {
  test("returns the whole questionnaire as one document, laid out for the host's question UI, with the recommended values", () => {
    const result = onboardQuestions(store, PLANNER, {}, context());
    const layout = result.ask as AskUserQuestionLayout;
    expect(layout.tool).toBe("AskUserQuestion");
    expect(layout.cards).toHaveLength(1);
    // The workflow card's nine presets do not fit one card: it is asked in three parts.
    expect(layout.cards[0]!.questions.map((question) => question.header)).toEqual(["Workflow 1/3", "Workflow 2/3", "Workflow 3/3", "Issue sync"]);
    expect(layout.cards[0]!.questions[0]!.options[0]!.label).toBe("One per topic (Recommended)");
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
    expect(result.no_question).toContain("Apply `recommended` with settings_set");
    expect(result.then).toContain("settings_answer in one call");
    expect(result.then).toContain("with the same recommend you gave here");
    // It is one JSON document: what the tool server sends is its text.
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  test("with no question UI, gives the questions as tmb words them, answered by id", () => {
    const result = onboardQuestions(store, PLANNER, {}, context({ ui: false }));
    expect((result.ask as Question[]).map((question) => question.id)).toEqual(["workflow", "issue_sync"]);
    expect(result.then).toContain("each under its question's id");
  });

  test("puts the planner's own recommendation, with its reasons, on the workflow card", () => {
    const result = onboardQuestions(store, PLANNER, { recommend: { workflow: { preset: "one-per-task", why: "the Human wants every change reviewed" } } }, context({ ui: false }));
    const workflow = (result.ask as Question[])[0]!;
    expect(workflow.options[0]).toMatchObject({ value: "one-per-task", recommended: true });
    expect(workflow.options[0]!.reason).toStartWith("the Human wants every change reviewed");
  });

  test("refuses a recommendation that is no preset, has no reasons, or is for no workflow card", () => {
    const unknown = refusal(() => onboardQuestions(store, PLANNER, { recommend: { workflow: { preset: "weekly", why: "x" } } }, context()));
    expect(unknown.code).toBe("invalid_input");
    expect(unknown.message).toBe(`recommend.workflow.preset must be one of ${PRESETS}, got "weekly"`);
    expect(refusal(() => onboardQuestions(store, PLANNER, { recommend: { workflow: { preset: "one-per-task", why: " " } } }, context())).message).toContain("recommend.workflow.why must give your reasons");
    expect(refusal(() => onboardQuestions(store, PLANNER, { recommend: { issue_sync: { preset: "one-per-task", why: "x" } } }, context())).message).toBe('recommend: "issue_sync" is no workflow card; the cards are workflow');
    expect(refusal(() => onboardQuestions(store, PLANNER, { repos: ["api"] }, context())).message).toContain("leave repos out");
  });

  test("in an unattended run, gives nothing to ask", () => {
    const result = onboardQuestions(store, PLANNER, {}, context({ unattended: true }));
    expect(result.ask).toEqual([]);
    expect(result.then).toContain("No one can answer in this run");
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
  });
});

describe("settings_answer", () => {
  /** The Human's picks on the cards: each question's text with the label picked, the part of a split question that holds it. */
  function picks(labels: Record<string, string>, input: Record<string, unknown> = {}): Record<string, string> {
    const layout = onboardQuestions(store, PLANNER, input, context()).ask as AskUserQuestionLayout;
    const answers: Record<string, string> = {};
    for (const question of layout.cards.flatMap((card) => card.questions)) {
      const topic = Object.keys(labels).find((name) => question.header === name || question.header.startsWith(`${name} `));
      const option = topic === undefined ? undefined : question.options.find((candidate) => candidate.label.startsWith(labels[topic]!));
      if (option !== undefined) answers[question.question] = option.label;
    }
    return answers;
  }

  test("stores every answer in one call, the workflow's preset as the review mode it maps to, the Human's through the planner", () => {
    const result = onboardAnswer(store, PLANNER, { answers: picks({ Workflow: "One per task", "Issue sync": "All issues" }) }, context());
    expect(result).toEqual({ stored: ["Workflow", "Issue sync"], unchanged: [] });
    expect(readSettings(store)).toMatchObject({ review_mode: "truest", issue_sync: "all" });
    expect(reviewModeChosenVia(store)).toBe("planner");
    expect(store.listSettingChanges().map((change) => change.createdBy)).toEqual([PLANNER, PLANNER]);
    // The same answers again change nothing, and the stored one is now the first option.
    expect(onboardAnswer(store, PLANNER, { answers: picks({ Workflow: "One per task" }) }, context())).toEqual({ stored: [], unchanged: ["Workflow"] });
    const layout = onboardQuestions(store, PLANNER, {}, context()).ask as AskUserQuestionLayout;
    expect(layout.cards[0]!.questions[0]!.options[0]!.label).toStartWith("One per task");
    expect(layout.cards[0]!.questions[0]!.options[0]!.label).toContain("stored now");
  });

  test("stores a planned preset as the built one it maps to", () => {
    onboardAnswer(store, PLANNER, { answers: picks({ Workflow: "Stacked pull requests" }) }, context());
    expect(readSettings(store).review_mode).toBe("truest");
    onboardAnswer(store, PLANNER, { answers: { workflow: "gitflow" } }, context({ ui: false }));
    expect(readSettings(store).review_mode).toBe("agile");
  });

  test("takes answers by question id and preset too", () => {
    onboardAnswer(store, PLANNER, { answers: { workflow: "one-per-topic" } }, context());
    onboardAnswer(store, PLANNER, { answers: { issue_sync: "off" } }, context({ ui: false }));
    expect(readSettings(store)).toMatchObject({ review_mode: "agile", issue_sync: "off" });
  });

  test("refuses an answer that is no preset, naming the presets", () => {
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { workflow: "weekly" } }, context({ ui: false })));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toContain('"weekly" is not an answer');
    expect(refused.message).toContain("One per topic");
    expect(refused.message).toContain("Stacked pull requests (planned)");
    expect(refused.message).toEndWith("Nothing was stored.");
    expect(readSettings(store).review_mode).toBeNull();
  });

  test("refuses the review-mode question's old id, naming the workflow card that replaced it", () => {
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { review_mode: "agile", issue_sync: "all" } }, context({ ui: false })));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toBe(`"review_mode" is no question now: the workflow card replaced it. Answer under "workflow" with a preset, one of ${PRESETS}, and tmb stores the review mode it maps to. Nothing was stored.`);
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "review_mode:api": "truest" } }, context())).message).toContain('Answer under "workflow:api"');
    expect(readSettings(store)).toMatchObject({ review_mode: null, issue_sync: null });
  });

  test("with one bad answer, stores none of them", () => {
    const answers = { ...picks({ Workflow: "One per topic" }), issue_sync: "sometimes" };
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers }, context()));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toContain('"sometimes" is not an answer');
    expect(refused.message).toContain("Its answers are: Open issues, All issues, None.");
    expect(refused.message).toEndWith("Nothing was stored.");
    expect(readSettings(store)).toMatchObject({ review_mode: null, issue_sync: null });
    expect(store.listSettingChanges()).toEqual([]);
    // A question that is not on the cards, and a call with no answer, are refused the same way.
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "Which colour?": "blue", workflow: "one-per-topic" } }, context())).code).toBe("invalid_input");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { base_branch: "main", workflow: "one-per-topic" } }, context({ ui: false }))).message).toContain("is not one of the questions settings_questions gave");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: {} }, context())).message).toContain("needs at least one answer");
    expect(readSettings(store).review_mode).toBeNull();
  });

  test("matches the cards the planner's recommendation laid out", () => {
    const recommend = { workflow: { preset: "one-per-task", why: "the Human wants every change reviewed" } };
    onboardAnswer(store, PLANNER, { answers: picks({ Workflow: "One per task" }, { recommend }), recommend }, context());
    expect(readSettings(store).review_mode).toBe("truest");
  });

  test("in an unattended run, refuses the workflow and stores nothing", () => {
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { workflow: "one-per-topic", issue_sync: "all" } }, context({ unattended: true })));
    expect(refused.code).toBe("refused");
    expect(refused.message).toBe(
      "the review mode is the Human's choice, and no one can answer in this run; the Human answers the planner's questions in a session they attend, or sets review_mode in .tmb/config.toml before the run",
    );
    expect(readSettings(store)).toMatchObject({ review_mode: null, issue_sync: null });
  });

  test("is the planner's: another role is refused", () => {
    expect(refusal(() => OPERATIONS.settings_answer.run(store, WORKER, { answers: { workflow: "one-per-topic" } }, context())).message).toContain("the worker may not set the review mode");
    expect(readSettings(store).review_mode).toBeNull();
  });
});

describe("in a workspace", () => {
  const workspace = () => writeSetting(store, HUMAN, "repos", { api: { base_branch: "dev" }, web: { base_branch: "main" } });

  test("settings_questions gives the repos card, and each named repo's workflow card when called with repos", () => {
    workspace();
    const first = onboardQuestions(store, PLANNER, {}, context({ ui: false }));
    expect((first.ask as Question[]).map((question) => question.id)).toEqual(["workflow", "repo_modes", "issue_sync"]);
    expect(first.then).toContain("call settings_questions again with them in repos");
    const second = onboardQuestions(store, PLANNER, { repos: ["api"] }, context({ ui: false }));
    expect((second.ask as Question[]).map((question) => question.id)).toEqual(["workflow", "repo_modes", "workflow:api", "issue_sync"]);
    expect(refusal(() => onboardQuestions(store, PLANNER, { repos: ["db"] }, context())).message).toBe('"db" is no repo of the repos card; its repos are api, web');
  });

  test("settings_answer stores a repo's own workflow, recorded as the planner's", () => {
    workspace();
    const result = onboardAnswer(store, PLANNER, { answers: { workflow: "one-per-topic", repo_modes: ["api"], "workflow:api": "one-per-task" } }, context({ ui: false }));
    expect(result).toEqual({ stored: ["Workflow", "api workflow"], unchanged: ["Repo workflows"] });
    expect(readSettings(store).review_mode).toBe("agile");
    expect(readSettings(store).repos).toMatchObject({ api: { base_branch: "dev", review_mode: "truest" }, web: { base_branch: "main" } });
    const apiChange = store.listSettingChanges().find((change) => change.key === "review_mode" && change.repo === "api")!;
    expect(apiChange).toMatchObject({ how: "planner", newValue: '"truest"' });
    // The repos card naming none takes the repo's own away.
    const back = onboardAnswer(store, PLANNER, { answers: { repo_modes: [] } }, context({ ui: false }));
    expect(back.stored).toEqual(["Repo workflows"]);
    expect(readSettings(store).repos!.api!.review_mode).toBeUndefined();
  });

  test("settings_answer refuses a repo's workflow card the repos card does not name", () => {
    workspace();
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { repo_modes: ["web"], "workflow:api": "one-per-task" } }, context({ ui: false })));
    expect(refused.message).toBe("the workflow card of api is answered, but the repos card does not name it; a repo has its own workflow only when the Human names it there. Nothing was stored.");
    expect(readSettings(store).repos!.api!.review_mode).toBeUndefined();
  });

  test("in an unattended run, settings_answer refuses a repo's workflow", () => {
    workspace();
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { repo_modes: ["api"], "workflow:api": "one-per-task" } }, context({ ui: false, unattended: true }))).code).toBe("refused");
  });
});

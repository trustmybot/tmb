// The two tools the planner reads onboard's questionnaire and answers it with (trustmybot/tmb#535):
// settings_questions and settings_answer.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { AskUserQuestionLayout } from "../../../../src/adapters/claude-code/ask-user-question.ts";
import { OPERATIONS, onboardAnswer, onboardQuestions } from "../../../../src/engine/tools/handlers/index.ts";
import { type Question, readSettings, reviewModeChosenVia } from "../../../../src/engine/index.ts";
import { context, PLANNER, questions, refusal, setUpEachTest, store, WORKER } from "./onboard-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("settings_questions", () => {
  test("returns the whole questionnaire as one document, laid out for the host's question UI, with the recommended values", () => {
    const result = onboardQuestions(store, PLANNER, {}, context());
    const layout = result.ask as AskUserQuestionLayout;
    expect(layout.tool).toBe("AskUserQuestion");
    expect(layout.cards).toHaveLength(1);
    expect(layout.cards[0]!.questions.map((question) => question.header)).toEqual(["Review mode", "Issue sync"]);
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
    expect(result.no_question).toContain("Apply `recommended` with settings_set");
    expect(result.then).toContain("settings_answer in one call");
    // It is one JSON document: what the tool server sends is its text.
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  test("with no question UI, gives the questions as tmb words them, answered by id", () => {
    const result = onboardQuestions(store, PLANNER, {}, context({ ui: false }));
    expect((result.ask as Question[]).map((question) => question.id)).toEqual(["review_mode", "issue_sync"]);
    expect(result.then).toContain("each under its question's id");
  });

  test("in an unattended run, gives nothing to ask", () => {
    const result = onboardQuestions(store, PLANNER, {}, context({ unattended: true }));
    expect(result.ask).toEqual([]);
    expect(result.then).toContain("No one can answer in this run");
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
  });
});

describe("settings_answer", () => {
  /** The Human's picks on the cards: each question's text with the label picked. */
  function picks(labels: Record<string, string>): Record<string, string> {
    const layout = onboardQuestions(store, PLANNER, {}, context()).ask as AskUserQuestionLayout;
    const answers: Record<string, string> = {};
    for (const question of layout.cards.flatMap((card) => card.questions)) {
      const label = labels[question.header];
      if (label !== undefined) answers[question.question] = question.options.find((option) => option.label.startsWith(label))!.label;
    }
    return answers;
  }

  test("stores every answer in one call, the review mode as the Human's through the planner", () => {
    const result = onboardAnswer(store, PLANNER, { answers: picks({ "Review mode": "Every task", "Issue sync": "All issues" }) }, context());
    expect(result).toEqual({ stored: ["Review mode", "Issue sync"], unchanged: [] });
    expect(readSettings(store)).toMatchObject({ review_mode: "truest", issue_sync: "all" });
    expect(reviewModeChosenVia(store)).toBe("planner");
    expect(store.listSettingChanges().map((change) => change.createdBy)).toEqual([PLANNER, PLANNER]);
    // The same answers again change nothing, and the stored ones are now the first options.
    expect(onboardAnswer(store, PLANNER, { answers: picks({ "Review mode": "Every task" }) }, context())).toEqual({ stored: [], unchanged: ["Review mode"] });
    const layout = onboardQuestions(store, PLANNER, {}, context()).ask as AskUserQuestionLayout;
    expect(layout.cards[0]!.questions[0]!.options[0]!.label).toBe("Every task (truest) (stored now)");
  });

  test("takes answers by question id and option value too", () => {
    onboardAnswer(store, PLANNER, { answers: { review_mode: "agile" } }, context());
    onboardAnswer(store, PLANNER, { answers: { issue_sync: "off" } }, context({ ui: false }));
    expect(readSettings(store)).toMatchObject({ review_mode: "agile", issue_sync: "off" });
  });

  test("with one bad answer, stores none of them", () => {
    const answers = { ...picks({ "Review mode": "Once per feature" }), issue_sync: "sometimes" };
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers }, context()));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toContain('"sometimes" is not an answer');
    expect(refused.message).toContain("Its answers are: Open issues, All issues, None.");
    expect(refused.message).toEndWith("Nothing was stored.");
    expect(readSettings(store)).toMatchObject({ review_mode: null, issue_sync: null });
    expect(store.listSettingChanges()).toEqual([]);
    // A question that is not on the cards, and a call with no answer, are refused the same way.
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "Which colour?": "blue", review_mode: "agile" } }, context())).code).toBe("invalid_input");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { base_branch: "main", review_mode: "agile" } }, context({ ui: false }))).message).toContain("is not one of the questions settings_questions gave");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: {} }, context())).message).toContain("needs at least one answer");
    expect(readSettings(store).review_mode).toBeNull();
  });

  test("in an unattended run, refuses the review mode and stores nothing", () => {
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { review_mode: "agile", issue_sync: "all" } }, context({ unattended: true })));
    expect(refused.code).toBe("refused");
    expect(refused.message).toBe(
      "the review mode is the Human's choice, and no one can answer in this run; the Human answers the planner's questions in a session they attend, or sets review_mode in .tmb/config.toml before the run",
    );
    expect(readSettings(store)).toMatchObject({ review_mode: null, issue_sync: null });
  });

  test("is the planner's: another role is refused", () => {
    expect(refusal(() => OPERATIONS.settings_answer.run(store, WORKER, { answers: { review_mode: "agile" } }, context())).message).toContain("the worker may not set the review mode");
    expect(readSettings(store).review_mode).toBeNull();
  });
});

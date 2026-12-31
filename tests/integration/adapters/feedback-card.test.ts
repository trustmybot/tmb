// The question on a drafted bug report as Claude Code's card, and the card's own answers read back by
// feedback_send. gh is a stub throughout.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type AskUserQuestionLayout, askUserQuestion } from "../../../src/adapters/claude-code/ask-user-question.ts";
import type { TextLayout } from "../../../src/engine/index.ts";
import { feedbackDraft, feedbackSend } from "../../../src/engine/tools/handlers/index.ts";
import { DRAFT_INPUT, fakeEnv, fakeGithub, PLANNER, project, refusal, setUpEachTest, withStore } from "../../lib/feedback.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const FAILING = { ...DRAFT_INPUT, command: "task_close", error: "Error: boom", github_query: "Error: boom" };
const issues = (count: number) => Array.from({ length: count }, (_, at) => ({ url: `https://github.com/trustmybot/tmb/issues/${at + 1}`, title: "The same title", login: "mia", role: "MEMBER" }));

function setUp(count: number) {
  const env = fakeEnv({ github: fakeGithub(true, issues(count)) });
  return { context: { projectDir: project, feedback: env, questionUi: askUserQuestion, shownQuestions: new Map() }, sent: () => [env.github.issues.length, env.github.comments.map(({ url }) => url)] };
}

describe("the feedback report's card", () => {
  test("holds every option, and each picked label does what it says", async () => {
    for (const [at, outcome] of [[1, [0, [issues(1)[0]!.url]]], [2, [0, []]], [0, [1, []]]] as const) {
      const { context, sent } = setUp(1);
      await withStore(async (store) => {
        const { draft_id, ask } = await feedbackDraft(store, PLANNER, { ...FAILING, error: `Error: ${at}` }, context);
        const [question, ...rest] = (ask as AskUserQuestionLayout).cards.flatMap((card) => card.questions);
        expect(rest).toEqual([]);
        expect(question!.options.map(({ label }) => label)).toEqual(["Send a new report", "Add to trustmybot/tmb#1", "Send nothing"]);
        feedbackSend(store, PLANNER, { draft_id, answer: { [question!.question]: question!.options[at]!.label } }, context);
        expect(sent()).toEqual(outcome as unknown as ReturnType<typeof sent>);
      });
    }
  });

  test("split over two parts takes one pick, and sends nothing on none, on two or on a typed answer", async () => {
    const { context, sent } = setUp(4);
    await withStore(async (store) => {
      const { draft_id, ask } = await feedbackDraft(store, PLANNER, FAILING, context);
      const [first, second] = (ask as AskUserQuestionLayout).cards[0]!.questions;
      const both = (one: string, two: string) => ({ draft_id, answer: { [first!.question]: one, [second!.question]: two } });
      for (const [one, two] of [["None of these", "None of these"], ["Send a new report", "Send nothing"], ["quokka", "None of these"], ["yes", "yes"]] as const) {
        const error = await refusal(() => feedbackSend(store, PLANNER, both(one, two), context));
        expect(error.code).toBe("invalid_input");
        expect(error.message).not.toContain("quokka");
      }
      for (const answer of ["yes", "None of these", { quokka: "new" }, {}]) expect((await refusal(() => feedbackSend(store, PLANNER, { draft_id, answer }, context))).message).not.toContain("quokka");
      expect(sent()).toEqual([0, []]);
      feedbackSend(store, PLANNER, both("None of these", "Add to trustmybot/tmb#3"), context);
      expect(sent()).toEqual([0, [issues(4)[2]!.url]]);
    });
  });

  test("answered with a number of the text shown when the card could not be, takes that option", async () => {
    const { context, sent } = setUp(4);
    await withStore(async (store) => {
      const { draft_id } = await feedbackDraft(store, PLANNER, { ...FAILING, as_text: true }, context);
      feedbackSend(store, PLANNER, { draft_id, answer: "4" }, context);
      expect(sent()).toEqual([0, [issues(4)[2]!.url]]);
    });
  });

  test("sends nothing on a number in any form while its own draft was last shown as a card or is not known to be shown, and as_text for it reads the number", async () => {
    const { context, sent } = setUp(3);
    await withStore(async (store) => {
      const { draft_id, ask } = await feedbackDraft(store, PLANNER, FAILING, context);
      const [first, second] = (ask as AskUserQuestionLayout).cards[0]!.questions.map(({ question }) => question);
      expect((ask as AskUserQuestionLayout).cards[0]!.questions[1]!.options.map(({ label }) => label)).toEqual(["Add to trustmybot/tmb#3", "Send nothing", "None of these"]);
      const given = ["2", { send: 2 }, { send: ["1"] }, { [second!]: "1" }, { [second!]: 2 }, { [first!]: "4" }, { [first!]: "None of these", [second!]: "2" }, { "What should tmb do with this report?": "1" }];
      const allRefused = async (on: typeof context) => {
        for (const answer of given) expect((await refusal(() => feedbackSend(store, PLANNER, { draft_id, answer }, on))).message, JSON.stringify(answer)).toMatch(/option's label.*as_text.*Nothing was sent/);
        expect(sent()).toEqual([0, []]);
      };
      await allRefused(context);
      await feedbackDraft(store, PLANNER, { ...FAILING, as_text: true }, context);
      await allRefused(context);
      await allRefused({ ...context, shownQuestions: new Map() });
      await feedbackDraft(store, PLANNER, { draft_id, as_text: true }, context);
      await feedbackDraft(store, PLANNER, { draft_id }, context);
      await allRefused(context);
      const { ask: numbered } = await feedbackDraft(store, PLANNER, { draft_id, as_text: true }, context);
      expect((numbered as TextLayout).text).toContain("  2. Add to trustmybot/tmb#1: ");
      feedbackSend(store, PLANNER, { draft_id, answer: { [second!]: "2" } }, context);
      expect(sent()).toEqual([0, [issues(3)[0]!.url]]);
    });
  });
});

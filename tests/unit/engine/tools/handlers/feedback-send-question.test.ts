// The question on a drafted report: one card or one numbered text from feedback_draft, asked again
// without a second draft, and each form of its answer read by feedback_send, an old build's included.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync } from "node:fs";
import path from "node:path";
import type { Question, TextLayout } from "../../../../../src/engine/index.ts";
import { feedbackDraft, feedbackSend, type OperationContext } from "../../../../../src/engine/tools/handlers/index.ts";
import { ToolSession } from "../../../../../src/engine/tools/server.ts";
import { questionsAsGiven } from "../../../../lib/questions-as-given.ts";
import { type CardLayout, questionUi as cards } from "../../../../lib/onboard-fixtures.ts";
import { DRAFT_INPUT, fakeEnv, fakeGithub, PLANNER, project, refusal, setUpEachTest, stateDir, withStore } from "../../feedback/feedback-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const FAILING = { ...DRAFT_INPUT, command: "task_close", error: "Error: boom", github_query: "Error: boom" };
const issue = (number: number, title = `Issue ${number}`) => ({ url: `https://github.com/trustmybot/tmb/issues/${number}`, title, login: "mia", role: "MEMBER" });
const ISSUE = issue(77, "task_close crashes on undefined id");
const NEW_URL = "https://github.com/trustmybot/tmb/issues/901";
const draftsKept = () => readdirSync(path.join(stateDir, "feedback")).filter((file) => file.endsWith(".json")).length;

function setUp(found = [ISSUE], more: Partial<OperationContext> = {}) {
  const env = fakeEnv({ github: fakeGithub(true, found) });
  const context: OperationContext = { projectDir: project, feedback: env, questionUi: cards, shownQuestions: new Map(), ...more };
  return { env, context, sent: () => [env.github.issues.length, env.github.comments.map(({ url }) => url)] };
}

describe("feedback_draft's question", () => {
  test("is one consent question that recommends nothing, takes no typed answer and says what a yes confirms", async () => {
    const { context } = setUp([ISSUE], { questionUi: questionsAsGiven });
    await withStore(async (store) => {
      const [question, ...rest] = (await feedbackDraft(store, PLANNER, FAILING, context)).ask as Question[];
      expect(rest).toEqual([]);
      expect(question).toMatchObject({ id: "send", kind: "consent", humanOnly: true, other: null });
      expect(question!.options.map(({ value }) => value)).toEqual(["new", ISSUE.url, "none"]);
      expect(question!.options.some(({ recommended }) => recommended)).toBe(false);
      expect(question!.options[1]!.detail).toContain(ISSUE.title);
      expect(question!.options[1]!.detail).toContain(ISSUE.url);
      for (const said of ["public issue on trustmybot/tmb", "public comment", "read it whole", "no secrets, private code or personal paths"]) expect(question!.leadIn).toContain(said);
    });
  });

  test("names a withheld match by its writer and role, and leaves out a match with no link", async () => {
    const { context } = setUp([{ ...ISSUE, title: "quokka", login: "sam", role: "NONE" }], { questionUi: questionsAsGiven });
    await withStore(async (store) => {
      const [question] = (await feedbackDraft(store, PLANNER, FAILING, context)).ask as Question[];
      expect(question!.options[1]!.detail).toContain('opened by "sam", role NONE');
      expect(JSON.stringify(question)).not.toContain("quokka");
      store.recordFeedbackReport(PLANNER, { route: "form", url: null, detail: { title: "A form", signature: { command: "task_close", errorLine: "Error: boom" } } });
      const draft = await feedbackDraft(store, PLANNER, { ...DRAFT_INPUT, command: "task_close", error: "Error: boom" }, context);
      expect(draft.matches).toHaveLength(1);
      expect((draft.ask as Question[])[0]!.options.map(({ value }) => value)).toEqual(["new", "none"]);
    });
  });

  test("is a card on a host with a question UI, and numbered text without one or with as_text, with no second draft", async () => {
    const { context } = setUp();
    await withStore(async (store) => {
      const draft = await feedbackDraft(store, PLANNER, FAILING, context);
      expect((draft.ask as CardLayout).cards).toHaveLength(1);
      expect((draft.ask as CardLayout).cards[0]!.questions[0]!.options.map(({ label }) => label)).toEqual(["Send a new report", "Add to trustmybot/tmb#77", "Send nothing"]);
      const again = await feedbackDraft(store, PLANNER, { draft_id: draft.draft_id, as_text: true }, context);
      expect(draftsKept()).toBe(1);
      const { text } = again.ask as TextLayout;
      expect(text).toContain(`  2. Add to trustmybot/tmb#77: ${ISSUE.title}`);
      expect({ ...again, ask: null }).toEqual({ ...draft, ask: null });
      const noUi = await feedbackDraft(store, PLANNER, { draft_id: draft.draft_id }, { ...context, questionUi: undefined });
      expect(noUi.ask).toEqual(again.ask);
      expect((await feedbackDraft(store, PLANNER, { ...FAILING, as_text: true }, context)).ask).toEqual(again.ask);
    });
  });

  test("is asked again only for a draft that is there and unsent, with nothing in it changed, and never unattended", async () => {
    const { context } = setUp();
    await withStore(async (store) => {
      const { draft_id } = await feedbackDraft(store, PLANNER, FAILING, context);
      expect((await refusal(() => feedbackDraft(store, PLANNER, { as_text: true }, context))).message).toBe("feedback_draft needs summary, what_happened");
      expect((await refusal(() => feedbackDraft(store, PLANNER, { summary: "It broke." }, context))).message).toBe("feedback_draft needs what_happened");
      expect((await refusal(() => feedbackDraft(store, PLANNER, { draft_id, what_happened: "Other words." }, context))).message).toContain("leave draft_id out to draft again");
      expect((await refusal(() => feedbackDraft(store, PLANNER, { draft_id: "20261120-100000-abcdef" }, context))).code).toBe("not_found");
      expect(await feedbackDraft(store, PLANNER, { draft_id }, { ...context, unattended: true })).not.toHaveProperty("ask");
      feedbackSend(store, PLANNER, { draft_id, answer: "new" }, context);
      expect((await refusal(() => feedbackDraft(store, PLANNER, { draft_id }, context))).message).toContain("already filed");
      expect(draftsKept()).toBe(1);
    });
  });
});

describe("feedback_send's answer", () => {
  const QUESTION = "What should tmb do with this report?";
  const PICKS: [string, string | Record<string, unknown>, unknown][] = [
    ["new", "new", [1, []]],
    ["new, by its label", "Send a new report", [1, []]],
    ["new, by its number", "1", [1, []]],
    ["a match, by its url", ISSUE.url, [0, [ISSUE.url]]],
    ["a match, by its label", "Add to trustmybot/tmb#77", [0, [ISSUE.url]]],
    ["a match, by its number under the id", { send: 2 }, [0, [ISSUE.url]]],
    ["a match, by its label under the question", { [QUESTION]: "Add to trustmybot/tmb#77" }, [0, [ISSUE.url]]],
    ["nothing", "none", [0, []]],
    ["nothing, by its number under the question", { [QUESTION]: "3" }, [0, []]],
  ];

  test.each(PICKS)("%s, does that on a host with a question UI and without one", async (_what, answer, outcome) => {
    for (const questionUi of [questionsAsGiven, undefined]) {
      const { context, sent } = setUp([ISSUE], { questionUi });
      await withStore(async (store) => {
        // Its own error on each host, so the other's report is no match of this draft.
        const { draft_id } = await feedbackDraft(store, PLANNER, { ...FAILING, error: `Error: ${questionUi === undefined}`, as_text: true }, context);
        const result = feedbackSend(store, PLANNER, { draft_id, answer }, context);
        expect(sent()).toEqual(outcome as ReturnType<typeof sent>);
        if (result.route === "none") {
          expect(result.next).toContain("Nothing was sent");
          expect(feedbackSend(store, PLANNER, { draft_id, answer: "new" }, context)).toMatchObject({ route: "issue", url: NEW_URL });
        }
      });
    }
  });

  test("is read by its own draft's options, not by those of a draft shown later", async () => {
    const first = setUp([issue(1), issue(2)]);
    await withStore(async (store) => {
      const { draft_id } = await feedbackDraft(store, PLANNER, { ...FAILING, as_text: true }, first.context);
      const later = { ...first.context, feedback: fakeEnv({ github: fakeGithub(true, [issue(2), issue(1)]) }) };
      await feedbackDraft(store, PLANNER, { ...FAILING, as_text: true }, later);
      feedbackSend(store, PLANNER, { draft_id, answer: "2" }, first.context);
      expect(first.sent()).toEqual([0, [issue(1).url]]);
    });
  });

  test("that is no clear pick sends nothing and is not repeated", async () => {
    for (const questionUi of [questionsAsGiven, undefined]) {
      const { context, sent } = setUp([ISSUE], { questionUi });
      await withStore(async (store) => {
        const { draft_id } = await feedbackDraft(store, PLANNER, FAILING, context);
        const unclear = ["yes", "quokka", "0", "4", " ", issue(1).url, {}, { send: "quokka" }, { quokka: "new" }, { send: ["new", "none"] }, { send: "none", [QUESTION]: "new" }, { send: "new", quokka: "new" }, 1, ["new"], null, undefined];
        for (const answer of unclear) {
          const error = await refusal(() => feedbackSend(store, PLANNER, { draft_id, answer }, context));
          expect(error.code).toBe("invalid_input");
          expect(error.message).not.toContain("quokka");
        }
        expect(sent()).toEqual([0, []]);
      });
    }
  });

  test("is refused unattended and with the program off, whatever it is", async () => {
    const { env, context, sent } = setUp();
    await withStore(async (store) => {
      const { draft_id } = await feedbackDraft(store, PLANNER, FAILING, context);
      for (const answer of ["new", ISSUE.url]) {
        for (const more of [{ unattended: true }, { feedback: { ...env, env: { TMB_NO_FEEDBACK: "1" } } }]) {
          expect((await refusal(() => feedbackSend(store, PLANNER, { draft_id, answer }, { ...context, ...more }))).code).toBe("refused");
        }
      }
      expect(sent()).toEqual([0, []]);
    });
  });
});

describe("feedback_send's former inputs", () => {
  test("send a new report or add to a match as before, and are refused as before", async () => {
    const { env, sent } = setUp();
    await withStore(async (store) => {
      const session = new ToolSession(project, "claude-code", false, env);
      const send = (input: Record<string, unknown>) => session.call("feedback_send", { role: "planner", ...input });
      try {
        const { draft_id } = await feedbackDraft(store, PLANNER, FAILING, { projectDir: project, feedback: env });
        const refused = [{ human_answer: "no" }, { add_to: ISSUE.url }, { human_answer: "yes", add_to: "" }, { human_answer: "yes", add_to: "new" }, { human_answer: "yes", add_to: "2" }, { human_answer: "yes", add_to: issue(1).url }, { human_answer: "yes", answer: "new" }];
        for (const input of refused) expect((await send({ draft_id, ...input })).isError).toBe(true);
        expect(sent()).toEqual([0, []]);
        expect((await send({ draft_id, human_answer: "yes", add_to: ` ${ISSUE.url} ` })).isError).toBeFalsy();
        expect(sent()).toEqual([0, [ISSUE.url]]);
        const other = await feedbackDraft(store, PLANNER, FAILING, { projectDir: project, feedback: env });
        expect((await send({ draft_id: other.draft_id, human_answer: "yes" })).isError).toBeFalsy();
        expect(sent()).toEqual([1, [ISSUE.url]]);
      } finally {
        session.close();
      }
    });
  });
});

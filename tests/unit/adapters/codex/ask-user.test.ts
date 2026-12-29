// "Ask the Human" on Codex: a questionnaire laid out for Codex's request_user_input_async, and its replies
// read back by question (trustmybot/tmb#1324).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type AskUserLayout, requestUserInput } from "../../../../src/adapters/codex/ask-user.ts";
import { adapter } from "../../../../src/adapters/codex/index.ts";
import type { Question, Questionnaire, QuestionOption } from "../../../../src/engine/index.ts";

setDefaultTimeout(30_000);

const pick = (value: string, more: Partial<QuestionOption> = {}): QuestionOption => ({ value, label: `Pick ${value}`, detail: `Uses ${value}`, ...more });
const asked = (id: string, more: Partial<Question> = {}): Question => ({ id, topic: `About ${id}`, leadIn: "", question: `Which ${id} is it?`, kind: "pick_one", options: [pick("x"), pick("y")], found: [], other: null, humanOnly: false, asked: "everywhere", ...more });
const several = asked("many", { kind: "pick_several", other: "another command" });

const ALL: Questionnaire = {
  name: "test",
  questions: [
    asked("store", { leadIn: "tmb keeps one.", found: ["the folder data"], options: [pick("x"), pick("y", { recommended: true })] }),
    asked("kept", { options: [pick("x", { stored: true }), pick("y", { recommended: true, stored: true }), pick("z", { detail: "" })], other: "another one" }),
    asked("lone", { options: [pick("x")] }),
    asked("typed", { options: [], other: "a name" }),
  ],
};

const layout = (questionnaire = ALL) => requestUserInput.layOut(questionnaire) as AskUserLayout;
const read = (given: Record<string, unknown>, questionnaire = ALL) => requestUserInput.readAnswers(questionnaire, given);

describe("laying a questionnaire out for request_user_input_async", () => {
  test("gives every question of one call its title and its options, one text each with its marks, the recommended one first", () => {
    const { tool, questions } = layout();
    expect(tool).toBe("request_user_input_async");
    expect(questions).toEqual([
      { title: "tmb keeps one. tmb found: the folder data. Which store is it?", options: ["(Recommended) Pick y: Uses y", "Pick x: Uses x"] },
      { title: "Which kept is it?", options: ["(Recommended) (stored now) Pick y: Uses y", "(stored now) Pick x: Uses x", "Pick z"] },
      { title: "Which lone is it?", options: ["Pick x: Uses x"] },
      { title: "Which typed is it? Type a name." },
    ]);
  });

  test("names each question's id by its title, and says to wait in the turn, what a skip means and when to ask as text", () => {
    const { ids, how, questions } = layout();
    expect(Object.entries(ids)).toEqual(questions.map(({ title }, at) => [title, ALL.questions[at]!.id]));
    expect(how).toContain("Stay in this turn and wait with clock.sleep of 300000 ms (5 minutes), which ends early when a reply arrives");
    expect(how).toContain("Leave a question the user skipped out of the answers");
  });

  test("has the planner sleep again while a reply leaves questions open, then keep the answers it has and ask the open ones as text", () => {
    const { how } = layout();
    expect(how).toContain("A reply may answer only some of the questions, as in a terminal each answer comes as its own message: while any is open, sleep again for the same time.");
    expect(how).toContain("A question still open is not skipped.");
    expect(how).toMatch(/missing or refused, or a wait ends with no new reply, do not end the turn yet: pass the answers that came, call .* again with as_text, with only the open ids where it takes ask, and show the user that numbered text whole, every question with its options/);
  });

  test("has the planner tell a user in a terminal how to open the folded card, before it asks", () => {
    const { how, tool } = layout();
    expect(how).toContain("In a terminal, Codex folds the card into one line, which names the key that opens it, Shift+Left by default: before you ask there, tell the user so.");
    expect(how.indexOf("Shift+Left")).toBeLessThan(how.indexOf(`Call ${tool}`));
  });

  test("lays nothing out for a set with a question to pick several of, unless that one has no options", () => {
    expect(requestUserInput.layOut({ name: "test", questions: [...ALL.questions, several] })).toBeNull();
    expect(layout({ name: "test", questions: [{ ...several, options: [] }] }).questions).toEqual([{ title: "Which many is it? Type another command." }]);
  });
});

describe("reading the replies", () => {
  test("takes each option by its whole text, under the title or the id", () => {
    for (const { title, options = [] } of layout().questions) {
      const { id, options: offered } = ALL.questions.find((question) => title.includes(question.question))!;
      for (const text of options) for (const key of [title, id]) expect(read({ [key]: text })).toEqual({ [id]: offered.find(({ label }) => text.includes(label))!.value });
    }
  });

  test("keeps a typed text as it was typed, reads one that names an option as that option, and gives a skipped question no answer", () => {
    expect(read({ kept: "make a, b", "Which typed is it? Type a name.": "ann: the first" })).toEqual({ kept: "make a, b", typed: "ann: the first" });
    expect(read({ kept: "pick x" })).toEqual({ kept: "x" });
    expect(read({})).toEqual({});
  });

  test("takes an answer under the title a question had before what tmb found changed", () => {
    expect(read({ "tmb keeps one. tmb found: the folder old. Which store is it?": "Pick x: Uses x" })).toEqual({ store: "x" });
  });

  test("reads the picks of a question shown as numbered text apart", () => {
    expect(read({ many: "Pick x, make verify" }, { name: "test", questions: [several] })).toEqual({ many: ["x", "make verify"] });
  });

  test("refuses an answer it cannot place, and repeats nothing given", () => {
    const secret = "made-up-secret-0000";
    for (const [given, why] of [
      [{ [secret]: "Pick x" }, "under its id: store, kept, lone, typed"],
      [{ store: ["Pick x", "Pick y"] }, "takes one answer"],
      [{ store: { secret } }, "not an answer"],
      [{ store: `Pick x: ${secret}` }, "not an answer"],
    ] as const) {
      expect(() => read(given)).toThrow(why);
      expect(() => read(given)).not.toThrow(secret);
    }
  });
});

test("the adapter asks this way, and never takes a command for one a Codex session runs", () => {
  expect(adapter.askHuman.layOut(ALL)).toEqual(layout());
  expect(adapter.askHuman.inSession({ CODEX_HOME: "/x" })).toBe(false);
});

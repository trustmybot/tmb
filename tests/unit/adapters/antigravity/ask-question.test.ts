// "Ask the Human" on Antigravity: a questionnaire laid out for agy's ask_question tool, and the tool's
// answers read back by question (trustmybot/tmb#1135). The answers' form is the program's word, not a real call's.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { askQuestion, type AskQuestionLayout, inSession } from "../../../../src/adapters/antigravity/ask-question.ts";
import { adapter } from "../../../../src/adapters/antigravity/index.ts";
import type { Question, Questionnaire, QuestionOption } from "../../../../src/engine/index.ts";

setDefaultTimeout(30_000);

const option = (value: string, more: Partial<QuestionOption> = {}): QuestionOption => ({ value, label: `Label ${value}`, detail: `What ${value} gives, and costs`, ...more });

function question(id: string, more: Partial<Question> = {}): Question {
  return { id, topic: `Topic ${id}`, leadIn: "", question: `Which ${id}?`, kind: "pick_one", options: [option("a"), option("b")], found: [], other: null, humanOnly: false, asked: "everywhere", ...more };
}

const ALL: Questionnaire = {
  name: "test",
  questions: [
    question("one", { leadIn: "What tmb does.", found: ["the branch main"], options: [option("a", { recommended: true }), option("b")] }),
    question("again", { options: [option("b", { stored: true }), option("a", { recommended: true })] }),
    question("kept", { options: [option("a", { stored: true, recommended: true }), option("b", { detail: "" })] }),
    question("several", { kind: "pick_several", options: ["a", "b", "c", "d", "e", "f"].map((value) => option(value)), other: "another command" }),
    question("lone", { options: [option("a")] }),
    question("typed", { options: [], other: "a name" }),
  ],
};

const layout = (questionnaire = ALL) => askQuestion.layOut(questionnaire) as AskQuestionLayout;
const read = (given: Record<string, unknown>, questionnaire = ALL) => askQuestion.readAnswers(questionnaire, given);
const only = (more: Partial<Question>): Questionnaire => ({ name: "test", questions: [question("model", more)] });

describe("laying a questionnaire out for ask_question", () => {
  test("gives every question of one call, none split, each option one text with its mark, label and detail", () => {
    const { tool, questions, in_a_message } = layout();
    expect(tool).toBe("ask_question");
    expect(questions).toEqual([
      { question: "What tmb does. tmb found: the branch main. Which one?", options: ["(Recommended) Label a: What a gives, and costs", "Label b: What b gives, and costs"], is_multi_select: false },
      { question: "Which again?", options: ["(Recommended) Label a: What a gives, and costs", "(stored now) Label b: What b gives, and costs"], is_multi_select: false },
      { question: "Which kept?", options: ["(Recommended) (stored now) Label a: What a gives, and costs", "Label b"], is_multi_select: false },
      { question: "Which several?", options: ["a", "b", "c", "d", "e", "f"].map((value) => `Label ${value}: What ${value} gives, and costs`), is_multi_select: true },
      { question: "Which lone?", options: ["Label a: What a gives, and costs", "None of these: Leave this as it is."], is_multi_select: false },
    ]);
    expect(in_a_message).toEqual([{ question: "Which typed? Type a name." }]);
  });

  test("names each question's id by its text, and says what a skip, a cancelled call and a missing tool ask of the planner", () => {
    const { ids, how, questions, in_a_message } = layout();
    expect(Object.keys(ids)).toEqual([...questions, ...in_a_message].map((asked) => asked.question));
    expect(Object.values(ids)).toEqual(ALL.questions.map(({ id }) => id));
    expect(how).toContain("Leave a question the user skipped out of the answers");
    expect(how).toMatch(/missing, refused or cancelled, nothing is answered: .* with as_text/);
  });
});

describe("reading ask_question's answers", () => {
  test("takes every option by its whole text, its label or its value, with and without its mark, under the text or the id", () => {
    for (const { id, kind, options } of ALL.questions.filter((asked) => asked.options.length > 0)) {
      const asked = layout().questions.find((each) => each.question.endsWith(`Which ${id}?`))!;
      for (const { value, label, detail } of options) {
        const plain = detail === "" ? label : `${label}: ${detail}`;
        const shown = asked.options.find((text) => text.endsWith(plain))!;
        for (const text of [shown, plain, label, value, `(Recommended) ${label}`, `(stored now) ${plain}`, `(recommended) (Stored now) ${label}`, ` ${shown} `]) {
          for (const key of [id, asked.question]) expect(read({ [key]: text }), `${key}: ${text}`).toEqual({ [id]: kind === "pick_several" ? [value] : value });
        }
      }
    }
  });

  test("reads several picks as a list or as joined texts, commas inside a detail and typed text included", () => {
    const [a, b, , , , f] = layout().questions[3]!.options;
    expect(read({ several: [a, "Label b", "f"] })).toEqual({ several: ["a", "b", "f"] });
    expect(read({ several: `${a}, ${b}, ${f}` })).toEqual({ several: ["a", "b", "f"] });
    expect(read({ several: "Label a,Label c" })).toEqual({ several: ["a", "c"] });
    expect(read({ several: [a, "make lint"], typed: "something" })).toEqual({ several: ["a", "make lint"], typed: "something" });
  });

  test("reads picks joined with a typed text apart, the typed text whole, and refuses what cannot be told apart", () => {
    const checks = only({ kind: "pick_several", options: [option("npm run lint", { label: "npm run lint", recommended: true }), option("npm test", { label: "npm test" })], other: "another command" });
    const [lint, plain] = layout(checks).questions[0]!.options;
    expect(read({ model: `${lint}, make verify` }, checks)).toEqual({ model: ["npm run lint", "make verify"] });
    expect(read({ model: `make verify, ${plain}` }, checks)).toEqual({ model: ["make verify", "npm test"] });
    expect(read({ model: "npm run lint, eslint a,b, npm test" }, checks)).toEqual({ model: ["npm run lint", "eslint a,b", "npm test"] });
    for (const given of [`eslint a, ${plain}, b`, `(stored now) old: Runs today, make verify`, ["(stored now) old: Runs today, make verify"]]) expect(() => read({ model: given }, checks), String(given)).toThrow("cannot be told apart");
  });

  test("a question left out, given as an empty list or answered with None of these has no answer", () => {
    expect(read({})).toEqual({});
    expect(read({ several: [], lone: "None of these", [layout().questions[4]!.question]: "None of these: Leave this as it is." })).toEqual({});
    expect(() => read({ lone: ["Label a", "None of these"] })).toThrow("picked alone");
  });

  test("takes an answer under the text a question had before what tmb found changed", () => {
    expect(read({ "What tmb does. tmb found: the branch dev. Which one?": "Label b" })).toEqual({ one: "b" });
  });

  test("a marked option that is no longer offered answers with its label, and is refused with a detail tmb no longer knows", () => {
    const model = "m:8b at http://127.0.0.1:11434";
    const [shown] = layout(only({ options: [option(model, { label: model, whole: true, stored: true }), option("b")] })).questions[0]!.options;
    const later = only({ options: [option("b"), option("c")], other: "a model" });
    expect(read({ model: `(stored now) ${model}` }, later)).toEqual({ model });
    expect(() => read({ model: shown }, later)).toThrow("not an answer");
  });

  test("labels that differ only in case each answer as picked", () => {
    const asked = only({ options: ["Qwen3", "qwen3"].map((value) => option(value, { label: value, whole: true })) });
    for (const value of ["Qwen3", "qwen3"]) for (const text of [value, `${value}: What ${value} gives, and costs`]) expect(read({ model: text }, asked)).toEqual({ model: value });
  });

  test("refuses an answer it cannot place, naming the ids and repeating nothing given", () => {
    const key = "sk-made-up-0000";
    const message = (given: Record<string, unknown>): string => {
      try {
        read(given);
      } catch (error) {
        expect(error).toMatchObject({ name: "AnswerError" });
        return (error as Error).message;
      }
      throw new Error("the answer was not refused");
    };
    expect(message({ [key]: "Label a" })).toContain("under its id: one, again, kept, several, lone, typed");
    expect(message({ one: ["Label a", "Label b"] })).toContain("takes one answer");
    expect(message({ one: "Label a", [layout().questions[0]!.question]: "Label b" })).toContain("takes one answer");
    for (const given of [{ [key]: "Label a" }, { one: { key } }, { one: [[key]] }, { one: null }, { one: ["Label a", key] }]) expect(message(given)).not.toContain(key);
  });
});

test("the adapter asks this way, and never takes a command for one an agy session runs", () => {
  expect(adapter.askHuman.layOut(ALL)).toEqual(layout());
  expect(adapter.askHuman.inSession({ CLAUDECODE: "1" })).toBe(false);
  expect(inSession({})).toBe(false);
});

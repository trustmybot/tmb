// The numbered text a questionnaire is shown as where no question UI can be used, and the numbers read
// back, by settings_questions and settings_answer (trustmybot/tmb#594).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { numbersAsValues, type Question, questionnaireText, type QuestionOption, readSettings, registerHostModels, type TextLayout } from "../../../../src/engine/index.ts";
import { onboardAnswer, onboardQuestions } from "../../../../src/engine/tools/handlers/index.ts";
import { context, PLANNER, refusal, setUpEachTest, store } from "./onboard-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const option = (value: string, more: Partial<QuestionOption> = {}): QuestionOption => ({ value, label: `Label ${value}`, detail: "", ...more });
const question = (options: QuestionOption[], more: Partial<Question> = {}): Question => ({ id: "q", topic: "Topic", leadIn: "Why it matters.", question: "Which?", kind: "pick_one", options, found: [], other: null, humanOnly: false, asked: "everywhere", ...more });

describe("a questionnaire as text", () => {
  test("gives each question its lead-in, what was found, numbered options with marks and detail, and how to answer", () => {
    const several = question([option("a", { detail: "Runs a.", recommended: true, stored: true }), option("b"), option("none", { clears: true })], { kind: "pick_several", found: ["one thing"], other: "a command" });
    const text = questionnaireText({ name: "test", questions: [question([option("x", { recommended: true })]), several, question([], { other: "a name" })] });
    expect(text.split("\n\n")).toHaveLength(3);
    const [first, second, third] = text.split("\n\n");
    expect(first).toBe("Topic\nWhy it matters.\nWhich?\n  1. Label x (recommended)\nAnswer with one number.");
    expect(second).toContain("one thing");
    expect(second).toContain("  1. Label a (stored now, recommended): Runs a.\n  2. Label b\n  3. Label none\n");
    expect(second).toEndWith("Answer with one or more numbers, separated by commas. Pick 3 alone. Or type a command.");
    expect(third).toEndWith("Type a name.");
  });

  test("reads a number as its option, alone or in a list, unless an option's value or label is that text", () => {
    const one = question([option("x"), option("y")]);
    expect([numbersAsValues(one, "2"), numbersAsValues(one, 1), numbersAsValues(one, "x"), numbersAsValues(one, "3")]).toEqual(["y", "x", "x", "3"]);
    const several = question([option("x"), option("y"), option("z")], { kind: "pick_several" });
    expect(numbersAsValues(several, "1, 3")).toEqual(["x", "z"]);
    expect(numbersAsValues(several, ["2", "z"])).toEqual(["y", "z"]);
    const numeric = question([option("2"), option("b", { label: "1" })]);
    expect([numbersAsValues(numeric, "2"), numbersAsValues(numeric, "1")]).toEqual(["2", "1"]);
  });
});

describe("the settings questions as text", () => {
  test("come with as_text on a host with a question UI, and as cards without it", async () => {
    const plain = (await onboardQuestions(store, PLANNER, {}, context({ ui: false }))).ask as TextLayout;
    expect((await onboardQuestions(store, PLANNER, { as_text: true }, context())).ask).toEqual(plain);
    const cards = await onboardQuestions(store, PLANNER, {}, context());
    expect(await onboardQuestions(store, PLANNER, { as_text: false }, context())).toEqual(cards);
    expect(cards.ask).not.toEqual(plain);
  });

  test("an answer by number, value or label is stored the same, on a host with a question UI and without", async () => {
    for (const ui of [true, false]) {
      const shownOptions = new Map<string, readonly string[]>();
      const on = { ...context({ ui }), shownOptions };
      const { text } = (await onboardQuestions(store, PLANNER, { as_text: true }, on)).ask as TextLayout;
      expect(text).toContain("  1. All activity");
      const values = shownOptions.get("issue_sync")!;
      for (const given of ["1", 1, values[0]!, "All activity"]) {
        onboardAnswer(store, PLANNER, { answers: { issue_sync: "ignore" } }, on);
        onboardAnswer(store, PLANNER, { answers: { issue_sync: given } }, on);
        expect(readSettings(store).sync?.preset, String(given)).toBe("all-activity");
      }
    }
  });

  test("a number for a model stands for the option the session showed, and is refused where none was shown", async () => {
    registerHostModels("host-a", { takesServer: true });
    try {
      const url = "http://127.0.0.1:11434";
      const on = { ...context({ ui: false }), shownOptions: new Map(), localModels: async () => [{ name: "Ollama", url, models: [{ model: "qwen3:8b", toolsKnown: true }], excluded: [] }] };
      await onboardQuestions(store, PLANNER, {}, on);
      onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "2" } }, on);
      expect(readSettings(store).role_models?.["host-a"]?.worker).toEqual({ model: "qwen3:8b", server: url });
      expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "role_model:reviewer": "9" } }, context({ ui: false }))).message).toContain("model");
      expect(readSettings(store).role_models?.["host-a"]?.reviewer).toBeUndefined();
    } finally {
      registerHostModels("host-a", {});
    }
  });
});

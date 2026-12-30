// The numbered text a questionnaire is shown as where no question UI can be used, and the numbers read
// back, by settings_questions and settings_answer (trustmybot/tmb#594).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { givenTexts, joinedLabels, MAX_COMMAS, numbersAsValues, type Question, questionnaireText, type QuestionOption, readSettings, registerHostModels, type TextLayout, unsetSetting, withoutNumbers } from "../../../../src/engine/index.ts";
import { onboardAnswer, onboardQuestions } from "../../../../src/engine/tools/handlers/index.ts";
import { LOGINS, olderSessionQuestions, severalLogins, type Shown } from "../../../lib/setup-questions.ts";
import { context, PLANNER, project, refusal, setUpEachTest, store, HUMAN } from "../../../lib/onboard-fixtures.ts";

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

  test("reads each part of a text that mixes numbers with labels, a label's own commas included", () => {
    const several = question([option("x"), option("y", { label: "One, 2" }), option("z")], { kind: "pick_several" });
    expect(numbersAsValues(several, "3, One, 2")).toEqual(["z", "One, 2"]);
    expect(numbersAsValues(several, "One, 2,1")).toEqual(["One, 2", "x"]);
    expect(numbersAsValues(several, "One, 2")).toBe("One, 2");
    expect(numbersAsValues(several, "1, quokka")).toBe("1, quokka");
  });

  test("never takes a number of the text for typed text", () => {
    const typed = question([option("x"), option("y")], { other: "another name" });
    expect(numbersAsValues(typed, "1, 2")).toEqual(["x", "y"]);
    expect(() => numbersAsValues(typed, "1, quokka")).toThrow("not an answer");
    expect(["3", "mia, 77", "Label x, Label y"].map((text) => numbersAsValues(typed, text))).toEqual(["3", "mia, 77", "Label x, Label y"]);
  });

  test("has no numbers to read where it was not shown: one that could be a pick is refused, and an option of that text and typed text are kept", () => {
    const one = question([option("x"), option("y")]);
    for (const given of ["1", " 2 ", 1, "9", "0", ["1"], "1, Label x", ["Label x", "2"]]) expect(() => withoutNumbers(one, given), String(given)).toThrow("as_text");
    for (const given of ["x", "Label y", ["x", "y"], null, {}]) expect(withoutNumbers(one, given)).toEqual(given);
    const numeric = question([option("2"), option("b", { label: "1" })]);
    expect([withoutNumbers(numeric, "2"), withoutNumbers(numeric, "1")]).toEqual(["2", "1"]);
    const typed = question([option("x"), option("y")], { other: "another name" });
    for (const given of ["1", "2", "2, mia"]) expect(() => withoutNumbers(typed, given), given).toThrow("as_text");
    for (const given of ["3", "mia, 77"]) expect(withoutNumbers(typed, given)).toBe(given);
    expect(withoutNumbers(question([], { other: "a name" }), "1")).toBe("1");
  });
});

describe("an answer with many commas", () => {
  const several = (other: string | null) => question([option("a", { label: "a" }), option("b", { label: "a,a" })], { kind: "pick_several", other });
  const commas = (count: number, end = "a") => `${"a,".repeat(count)}${end}`;
  /** How many texts were looked up as a label while `read` ran. */
  const lookups = (read: (named: (text: string) => unknown) => unknown): number => {
    let count = 0;
    const named = (text: string) => {
      count++;
      return ["a", "a,a"].includes(text.trim()) ? text.trim() : undefined;
    };
    try {
      read(named);
    } catch (error) {
      expect((error as Error).name).toBe("AnswerError");
    }
    return count;
  };

  test("is read up to the bound, and refused by name past it, in one text, a list or with a number", () => {
    const typed = (count: number) => `make ${",x".repeat(count)}`;
    expect(givenTexts(several("a command"), typed(MAX_COMMAS))).toEqual([typed(MAX_COMMAS)]);
    for (const given of [typed(1000), [typed(1000)], commas(1000)]) for (const other of ["a command", null]) expect(() => givenTexts(several(other), given)).toThrow(/^Topic: .*commas/);
    expect(() => numbersAsValues(question([option("x")]), `1${",z".repeat(1000)}`)).toThrow(/^Topic: .*commas/);
  });

  test("takes a number of lookups that the bound limits, whatever the labels", () => {
    const runs = ((MAX_COMMAS + 1) * (MAX_COMMAS + 2)) / 2;
    for (const other of ["a command", null]) {
      for (const end of ["a", "x"]) {
        for (const shape of [(text: string) => text, (text: string) => [text]]) {
          expect(lookups((named) => givenTexts(several(other), shape(commas(1000, end)), named))).toBeLessThanOrEqual(1);
          expect(lookups((named) => givenTexts(several(other), shape(commas(MAX_COMMAS, end)), named))).toBeLessThanOrEqual(2 * runs + 1);
        }
      }
    }
    expect(lookups((named) => joinedLabels(commas(MAX_COMMAS, "x"), (text) => named(text) !== undefined))).toBeLessThanOrEqual(runs + 1);
  });
});

describe("the settings questions as text", () => {
  const ASK = { ask: ["account"] };

  test("come with as_text on a host with a question UI, and as cards without it", async () => {
    severalLogins(store, project);
    const plain = (await onboardQuestions(store, PLANNER, ASK, context({ ui: false }))).ask;
    expect((await onboardQuestions(store, PLANNER, { ...ASK, as_text: true }, context())).ask).toEqual(plain);
    const cards = await onboardQuestions(store, PLANNER, ASK, context());
    expect(await onboardQuestions(store, PLANNER, { ...ASK, as_text: false }, context())).toEqual(cards);
    expect(cards.ask).not.toEqual(plain);
  });

  test("an answer by number, value or label is stored the same, on a host with a question UI and without", async () => {
    severalLogins(store, project);
    for (const ui of [true, false]) {
      const on = { ...context({ ui }), shownQuestions: new Map() };
      for (const given of ["2", 2, LOGINS[1], LOGINS[1].toUpperCase()]) {
        unsetSetting(store, HUMAN, "account");
        const { text } = ((await onboardQuestions(store, PLANNER, { ...ASK, as_text: true }, on)).ask as Shown<TextLayout>)[0]!.show;
        expect(text).toContain(`  2. ${LOGINS[1]}`);
        onboardAnswer(store, PLANNER, { answers: { account: given } }, on);
        expect(readSettings(store).account, String(given)).toEqual([LOGINS[1]]);
      }
    }
  });

  test("a number is refused and stores nothing where cards were shown last or nothing is known to be, and a label is stored", async () => {
    severalLogins(store, project);
    for (const ui of [true, false]) {
      unsetSetting(store, HUMAN, "account");
      const on = { ...context({ ui }), shownQuestions: new Map() };
      if (ui) {
        await onboardQuestions(store, PLANNER, { ...ASK, as_text: true }, on);
        await onboardQuestions(store, PLANNER, ASK, on);
      }
      for (const given of ["1", 1, ["1"]]) {
        expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { account: given } }, on)).message, String(given)).toMatch(/option's label.*as_text.*Nothing was stored/);
        expect(readSettings(store).account).toBeNull();
      }
      onboardAnswer(store, PLANNER, { answers: { account: LOGINS[0] } }, on);
      expect(readSettings(store).account).toEqual([LOGINS[0]]);
    }
  });

  test("a number for a model stands for the option an older session's text showed, and is refused where none was shown", () => {
    registerHostModels("host-a", { takesServer: true });
    try {
      const url = "http://127.0.0.1:11434";
      const localModels = [{ name: "Ollama", url, models: [{ model: "qwen3:8b", toolsKnown: true }], excluded: [] }];
      const { name, questions } = olderSessionQuestions(store, project, { host: "host-a", localModels });
      const shown = new Map(questions.map((question) => [question.id, { question, asText: true }]));
      const on = { ...context({ ui: false }), shownQuestions: new Map([[name, { asText: true, questions: shown }]]) };
      onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "2" } }, on);
      expect(readSettings(store).role_models?.["host-a"]?.worker).toEqual({ model: "qwen3:8b", server: url });
      expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "role_model:reviewer": "9" } }, context({ ui: false }))).message).toContain("model");
      expect(readSettings(store).role_models?.["host-a"]?.reviewer).toBeUndefined();
    } finally {
      registerHostModels("host-a", {});
    }
  });
});

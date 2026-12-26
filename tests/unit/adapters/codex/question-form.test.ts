// "Ask the Human" on Codex: a questionnaire as MCP elicitation forms, and the forms' answers read back
// by question (trustmybot/tmb#1134). What Codex shows of a form was measured on codex-cli 0.179.0.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { adapter } from "../../../../src/adapters/codex/index.ts";
import { questionForms } from "../../../../src/adapters/codex/question-form.ts";
import type { FormValues, Question, QuestionForm, QuestionOption } from "../../../../src/engine/index.ts";

setDefaultTimeout(30_000);

const option = (value: string, more: Partial<QuestionOption> = {}): QuestionOption => ({ value, label: `Label ${value}`, detail: `What ${value} gives`, ...more });
const PLAIN = { leadIn: "", kind: "pick_one", found: [], other: null, humanOnly: false, asked: "everywhere" } satisfies Partial<Question>;
const question = (id: string, more: Partial<Question> = {}): Question => ({ ...PLAIN, id, topic: `Topic ${id}`, question: `Which ${id}?`, options: [option("a"), option("b")], ...more });
const options = (count: number) => Array.from({ length: count }, (_, at) => option(`o${at + 1}`));
const none = option("none", { clears: true });

const step = (questions: Question[], given: FormValues[] = [], before = "") => questionForms.next({ name: "test", questions }, given, before);
function form(questions: Question[], given: FormValues[] = [], before = ""): QuestionForm {
  const next = step(questions, given, before);
  if (!("form" in next)) throw new Error("no form is left");
  return next.form;
}

describe("the first form", () => {
  test("holds each question in tmb's order, with its topic, what tmb found, and each option's mark and detail", () => {
    const asked = [
      question("zeta", { leadIn: "What tmb does.", found: ["the branch main"], options: [option("a", { recommended: true }), option("b", { detail: "" })], other: "a name" }),
      question("alpha", { options: [option("b", { stored: true }), option("a", { stored: true, recommended: true })] }),
      question("typed", { options: [], other: "a name" }),
    ];
    expect(form(asked, [], "Read this.")).toEqual({
      message: "Read this.\n\ntmb has 3 questions for you.",
      requestedSchema: {
        type: "object",
        properties: {
          q01: {
            type: "string",
            title: "Topic zeta",
            description: "What tmb does. tmb found: the branch main. Which zeta?",
            oneOf: [
              { const: "a", title: "Label a (Recommended): What a gives" },
              { const: "b", title: "Label b" },
              { const: "tmb:typed", title: "Something else: type a name" },
            ],
          },
          q02: { type: "string", title: "Topic alpha", description: "Which alpha?", oneOf: [{ const: "b", title: "Label b (stored now): What b gives" }, { const: "a", title: "Label a (stored now, recommended): What a gives" }] },
          q03: { type: "string", title: "Topic typed", description: "Which typed? Type a name." },
        },
        required: ["q01", "q03"],
      },
    });
  });

  test("names its fields so that they sort in tmb's order, however many there are", () => {
    const names = Object.keys(form(Array.from({ length: 120 }, (_, at) => question(`${at}`))).requestedSchema.properties);
    expect(names).toHaveLength(120);
    expect(names.toSorted()).toEqual(names);
  });

  test("asks a question that takes several answers as one yes or no each, up to four, and leaves a longer one out", () => {
    const { properties, required } = form([question("four", { kind: "pick_several", options: [...options(4), none] }), question("five", { kind: "pick_several", options: [...options(5), none] })]).requestedSchema;
    expect(Object.values(properties).map(({ title }) => title)).toEqual(["Topic four 1/4", "Topic four 2/4", "Topic four 3/4", "Topic four 4/4"]);
    expect(properties.q02).toMatchObject({ description: "Which four? Label o2: What o2 gives", oneOf: [{ const: "yes", title: "Yes" }, { const: "no", title: "No" }] });
    expect(required).toEqual(["q01", "q02", "q03", "q04"]);
  });

  test("is not shown when no question fits one", () => {
    const five = question("five", { kind: "pick_several", options: options(5) });
    expect(step([five])).toEqual({ answers: {}, notAsked: [five] });
    expect(step([])).toEqual({ answers: {}, notAsked: [] });
  });
});

describe("a text to read before the questions", () => {
  const asked = [question("one"), question("two", { kind: "pick_several", options: options(2) })];
  const lines = (count: number) => Array.from({ length: count }, (_, at) => `Line ${at + 1}`).join("\n");
  const NO_FORM = { answers: {}, notAsked: asked };

  test("is shown while the whole message is at most six lines, and else every question is left for the text", () => {
    expect(form(asked, [], lines(4)).message).toBe(`${lines(4)}\n\ntmb has 2 questions for you.`);
    expect(step(asked, [], lines(5))).toEqual(NO_FORM);
  });

  test("is measured as wrapped at 80 columns, a wide character as two", () => {
    for (const [character, columns] of [["x", 80], ["\u65e5", 40]] as const) {
      const line = character.repeat(columns);
      expect(form(asked, [], `${line}\n${lines(3)}`).message, character).toContain(line);
      expect(step(asked, [], `${line}${character}\n${lines(3)}`), character).toEqual(NO_FORM);
    }
    expect(form(asked, [], "word ".repeat(64).trim()).message).toContain("word");
    expect(step(asked, [], "word ".repeat(65).trim())).toEqual(NO_FORM);
  });

  test("is not measured again for the second form, which does not hold it", () => {
    const own = [question("own", { other: "a name" })];
    expect(form(own, [{ q01: "tmb:typed" }], lines(4)).message).not.toContain("Line");
  });
});

describe("the answers", () => {
  const several = question("several", { kind: "pick_several", options: [...options(2), none], other: "a folder" });

  test("are the values the storing tool takes, and a text that names an option is that option", () => {
    const asked = [question("one"), question("own", { other: "a name" }), question("typed", { options: [], other: "a name" }), several];
    const first = { q01: "b", q02: "tmb:typed", q03: " mia ", q04: "yes", q05: "no", q06: "yes" };
    const second = form(asked, [first]);
    expect(second.requestedSchema).toEqual({
      type: "object",
      properties: { q02: { type: "string", title: "Topic own", description: "Which own? Type a name." }, q06: { type: "string", title: "Topic several", description: "Which several? Type a folder." } },
      required: ["q02", "q06"],
    });
    expect(step(asked, [first, { q02: "label A", q06: "dist" }])).toEqual({ answers: { one: "b", own: "a", typed: "mia", several: ["o1", "dist"] }, notAsked: [] });
  });

  test("hold the question's own none when every one is no, and nothing for a question left as it is", () => {
    const kept = question("kept", { options: [option("a", { stored: true }), option("b")] });
    const lone = question("lone", { options: [option("a")] });
    const next = step([several, kept, lone], [{ q01: "no", q02: "no", q03: "no", q05: "" }]);
    expect(next).toEqual({ answers: { several: ["none"] }, notAsked: [] });
  });

  test("are refused when a needed one is missing, blank or no option", () => {
    const asked = [question("one"), question("typed", { options: [], other: "a name" })];
    for (const given of [{}, { q01: "a" }, { q01: "a", q02: "  " }, { q01: "quokka", q02: "mia" }, { q01: 1, q02: "mia" }]) expect(() => step(asked, [given]), JSON.stringify(given)).toThrow("is not an answer to");
    expect(() => step([question("own", { other: "a name" })], [{ q01: "tmb:typed" }, {}])).toThrow("is not an answer to");
  });
});

test("Codex has these forms and no question tool of its own", () => {
  expect(adapter.askInForms).toBe(questionForms);
  expect("askHuman" in adapter).toBe(false);
});

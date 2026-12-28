// "Ask the Human" on Claude Code: a questionnaire laid out as AskUserQuestion cards, within the
// tool's limits, and the tool's answers read back by question (trustmybot/tmb#535).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { askUserQuestion, type AskUserQuestionLayout, inSession } from "../../../../src/adapters/claude-code/ask-user-question.ts";
import { ClaudeCodeAdapter } from "../../../../src/adapters/claude-code/index.ts";
import type { Question, Questionnaire, QuestionOption } from "../../../../src/engine/index.ts";
import { claudeCodeModels } from "../../../../src/adapters/claude-code/models.ts";

setDefaultTimeout(30_000);

const option = (value: string, more: Partial<QuestionOption> = {}): QuestionOption => ({ value, label: `Label ${value}`, detail: `What ${value} gives and costs.`, ...more });

function question(id: string, more: Partial<Question> = {}): Question {
  return {
    id,
    topic: `Topic ${id}`,
    leadIn: `What tmb does about ${id}.`,
    question: `Which ${id}?`,
    kind: "pick_one",
    options: [option("a", { recommended: true, reason: "it is the usual one" }), option("b")],
    found: [],
    other: null,
    humanOnly: false,
    asked: "everywhere",
    ...more,
  };
}

/** Six questions: more than one card holds, with one of six options to pick several of and one of five to pick one of. */
const LONG: Questionnaire = {
  name: "test",
  questions: [
    question("one", { found: ["the branch main", "the branch dev"] }),
    question("two", { topic: "A topic far longer than twelve characters" }),
    question("several", { kind: "pick_several", topic: "Checks", options: ["a", "b", "c", "d", "e", "f"].map((value) => option(value)), other: "another command" }),
    question("five", { topic: "Branch", options: ["a", "b", "c", "d", "e"].map((value) => option(value)) }),
    question("stored", { options: [option("b", { stored: true }), option("a", { recommended: true, reason: "it is the usual one" })] }),
    question("lone", { options: [option("a")] }),
    question("typed", { options: [], other: "a name" }),
  ],
};

const layout = () => askUserQuestion.layOut(LONG) as AskUserQuestionLayout;
const cardQuestions = () => layout().cards.flatMap((card) => card.questions);
const textOf = (header: string) => cardQuestions().find((card) => card.header === header)!.question;

describe("laying a questionnaire out for AskUserQuestion", () => {
  test("splits it into cards of at most four questions, each with two to four options and a header of at most twelve characters", () => {
    const { tool, cards } = layout();
    expect(tool).toBe("AskUserQuestion");
    expect(cards.length).toBeGreaterThan(1);
    for (const card of cards) {
      expect(card.questions.length).toBeGreaterThanOrEqual(1);
      expect(card.questions.length).toBeLessThanOrEqual(4);
      for (const asked of card.questions) {
        expect(asked.header.length).toBeLessThanOrEqual(12);
        expect(asked.options.length).toBeGreaterThanOrEqual(2);
        expect(asked.options.length).toBeLessThanOrEqual(4);
      }
    }
    // Eight card questions: the six-option one is two, the five-option one is two, and the one with no option has no card.
    expect(cards.map((card) => card.questions.length)).toEqual([4, 4]);
    const texts = cardQuestions().map((asked) => asked.question);
    expect(new Set(texts).size).toBe(texts.length);
  });

  test("a question's text is the lead-in, what tmb found, then the question; the recommended option is marked, its description the detail alone", () => {
    const first = cardQuestions()[0]!;
    expect(first.question).toBe("What tmb does about one. tmb found: the branch main; the branch dev. Which one?");
    expect(first.header).toBe("Topic one");
    expect(first.multiSelect).toBe(false);
    expect(first.options).toEqual([
      { label: "Label a (Recommended)", description: "What a gives and costs." },
      { label: "Label b", description: "What b gives and costs." },
    ]);
    expect(cardQuestions()[1]!.header).toBe("A topic far…");
    expect(textOf("Topic stored")).toContain("Which stored?");
    expect(cardQuestions().find((asked) => asked.header === "Topic stored")!.options.map((asked) => asked.label)).toEqual(["Label b (stored now)", "Label a (Recommended)"]);
  });

  test("a question with more options than a card question holds becomes numbered parts", () => {
    const several = cardQuestions().filter((asked) => asked.header.startsWith("Checks"));
    expect(several.map((asked) => asked.header)).toEqual(["Checks 1/2", "Checks 2/2"]);
    expect(several.map((asked) => asked.options.map((each) => each.label))).toEqual([["Label a", "Label b", "Label c", "Label d"], ["Label e", "Label f"]]);
    expect(several.every((asked) => asked.multiSelect)).toBe(true);
    expect(several[0]!.question).toContain("Pick Other to type another command.");
    expect(several[0]!.question).toEndWith("(Part 1 of 2: the options do not fit one card.)");
    // A pick-one question's parts each offer "None of these", as its answer is in one part only.
    const five = cardQuestions().filter((asked) => asked.header.startsWith("Branch"));
    expect(five.map((asked) => asked.options.map((each) => each.label))).toEqual([["Label a", "Label b", "Label c", "None of these"], ["Label d", "Label e", "None of these"]]);
    // One option alone gets "None of these" beside it; no option at all is asked in a message.
    expect(cardQuestions().find((asked) => asked.header === "Topic lone")!.options.map((each) => each.label)).toEqual(["Label a", "None of these"]);
    expect(layout().in_a_message).toEqual([{ question: "What tmb does about typed. Which typed? Pick Other to type a name." }]);
  });
});

test("a split question says what tmb found in its first part alone", () => {
  const split: Questionnaire = { name: "test", questions: [question("five", { found: ["the branch main"], options: ["a", "b", "c", "d", "e"].map((value) => option(value)) })] };
  const [first, second] = (askUserQuestion.layOut(split) as AskUserQuestionLayout).cards[0]!.questions;
  expect(first!.question).toContain("tmb found: the branch main.");
  expect(second!.question).toContain("Which five?");
  expect(second!.question).not.toContain("the branch main");
});

describe("a label that is read back as its answer", () => {
  const LOCAL = "hf.co/an-owner/a-model-with-a-long-name-GGUF:Q4_K_M at http://127.0.0.1:11434";
  const asked = (more: Partial<Question>): Questionnaire => ({ name: "test", questions: [question("model", { other: "a model", ...more }), question("other")] });
  const offered = asked({ found: ["a model tmb leaves out"], options: [option(LOCAL, { label: LOCAL, whole: true, stored: true }), ...["a", "b", "c", "d"].map((value) => option(value))] });
  const later = asked({});

  test("is shown whole, where another is cut", () => {
    const labels = (one: Questionnaire) => (askUserQuestion.layOut(one) as AskUserQuestionLayout).cards[0]!.questions[0]!.options.map((each) => each.label);
    expect(labels(offered)[0]).toBe(`${LOCAL} (stored now)`);
    expect(labels(asked({ options: [option("long", { label: LOCAL }), option("b")] }))[0]).toHaveLength(60);
  });

  test("answers without its mark once the options and the card's text have changed, whatever part it was on", () => {
    const [first, second] = (askUserQuestion.layOut(offered) as AskUserQuestionLayout).cards[0]!.questions;
    expect(askUserQuestion.readAnswers(later, { [first!.question]: `${LOCAL} (stored now)`, [second!.question]: "None of these" })).toEqual({ model: LOCAL });
  });

  test("a text that holds two questions' sentences is under neither", () => {
    expect(() => askUserQuestion.readAnswers(later, { "Which model? Which other?": "a" })).toThrow(/under neither the text nor the id/);
  });
});

describe("labels that differ only in case", () => {
  const read = (options: QuestionOption[], given: string) => askUserQuestion.readAnswers({ name: "test", questions: [question("model", { other: "a model", options })] }, { model: given }).model;

  test("each answer as picked, on one card and across a split question's parts, and in a third case is refused", () => {
    const named = (value: string) => option(value, { label: value });
    for (const options of [[named("Qwen3"), named("qwen3")], ["Qwen3", "b", "c", "d", "qwen3"].map(named)]) {
      expect(read(options, "Qwen3")).toBe("Qwen3");
      expect(read(options, "qwen3")).toBe("qwen3");
      expect(() => read(options, "QWEN3")).toThrow("names more than one option");
    }
  });

  test("a value or an unmarked label that matches exactly wins over a label in another case", () => {
    const options = [option("claude-opus", { label: "Opus" }), option("opus", { label: "opus", stored: true })];
    expect(read(options, "opus")).toBe("opus");
    expect(() => read(options, "OPUS")).toThrow("names more than one option");
  });

  test("a label read back without its option is never taken for one in another case", () => {
    const stored = option("Qwen3 at s", { label: "Qwen3 at s", whole: true, stored: true });
    expect(read([stored, option("b")], "qwen3 at s (stored now)")).toBe("qwen3 at s");
  });
});

describe("reading AskUserQuestion's answers", () => {
  test("gives each answer by question id, a label as its option's value", () => {
    const answers = askUserQuestion.readAnswers(LONG, {
      [textOf("Topic one")]: "Label a (Recommended)",
      [textOf("Topic stored")]: "label b (stored now)",
      [layout().in_a_message[0]!.question]: "something typed",
    });
    expect(answers).toEqual({ one: "a", stored: "b", typed: "something typed" });
  });

  test("joins the parts of a split question, and takes the tool's comma list and typed text", () => {
    const answers = askUserQuestion.readAnswers(LONG, {
      [textOf("Checks 1/2")]: "Label a, Label c",
      [textOf("Checks 2/2")]: ["Label f", "make lint"],
      [textOf("Branch 1/2")]: "None of these",
      [textOf("Branch 2/2")]: "Label e",
    });
    expect(answers).toEqual({ several: ["a", "c", "f", "make lint"], five: "e" });
    // "None of these" in every part is no answer: what is stored stays.
    expect(askUserQuestion.readAnswers(LONG, { [textOf("Branch 1/2")]: "None of these", [textOf("Topic lone")]: "None of these" })).toEqual({});
  });

  test("takes an answer under its question's stable id, a label as its option's value, across every part of a split question", () => {
    const answers = askUserQuestion.readAnswers(LONG, {
      one: "Label a (Recommended)",
      several: ["Label a", "Label f", "make lint"],
      five: "Label e",
      typed: "something typed",
    });
    expect(answers).toEqual({ one: "a", several: ["a", "f", "make lint"], five: "e", typed: "something typed" });
    // A key is the text or the id: both for one question still take one answer.
    expect(() => askUserQuestion.readAnswers(LONG, { one: "Label a", [textOf("Topic one")]: "Label b" })).toThrow("the question takes one answer");
  });

  test("refuses None of these beside another answer on one card, under its text or its id", () => {
    for (const key of ["lone", textOf("Topic lone"), textOf("Branch 2/2")]) expect(() => askUserQuestion.readAnswers(LONG, { [key]: ["None of these", "Label e"] })).toThrow("picked alone");
  });

  test("names each question's stable id beside its text on the cards and in the message", () => {
    const { ids, in_a_message } = layout();
    expect(ids[textOf("Topic one")]).toBe("one");
    expect(ids[textOf("Checks 1/2")]).toBe("several");
    expect(ids[textOf("Checks 2/2")]).toBe("several");
    expect(ids[in_a_message[0]!.question]).toBe("typed");
    expect(Object.keys(ids)).toHaveLength(9);
  });

  test("refuses a question that is not on the cards, and two answers to a pick-one question", () => {
    expect(() => askUserQuestion.readAnswers(LONG, { "Which colour?": "blue" })).toThrow(expect.objectContaining({ name: "AnswerError" }));
    expect(() => askUserQuestion.readAnswers(LONG, { [textOf("Branch 1/2")]: "Label a", [textOf("Branch 2/2")]: "Label e" })).toThrow("the question takes one answer");
    expect(() => askUserQuestion.readAnswers(LONG, { [textOf("Topic one")]: 3 })).toThrow(expect.objectContaining({ name: "AnswerError" }));
  });

  test("a refusal repeats neither an answer nor what it was under, and names the question or the ids", () => {
    const message = (given: Record<string, unknown>): string => {
      try {
        askUserQuestion.readAnswers(LONG, given);
      } catch (error) {
        return (error as Error).message;
      }
      throw new Error("the answer was not refused");
    };
    const key = "sk-made-up-0000";
    const one = LONG.questions.find((question) => question.id === "one")!;
    for (const given of [["Label a", key], { key }, [{ key }], [[key]]]) {
      expect(message({ one: given })).not.toContain(key);
      expect(message({ one: given })).toContain(`"${one.question}" Its answers are: Label a`);
    }
    expect(message({ one: ["Label a", key] })).toContain("takes one answer, and several were given");
    expect(message({ [key]: "Label a" })).not.toContain(key);
    expect(message({ [key]: "Label a" })).toContain("under its id: one, ");
  });
});

describe("a pick-several answer given as one text", () => {
  const checks = (...values: string[]): Questionnaire => ({
    name: "test",
    questions: [question("checks", { kind: "pick_several", options: [...values.map((value, at) => option(value, { label: value, ...(at === 0 ? { recommended: true as const } : {}) })), option("none", { label: "No checks", clears: true })], other: "another command" })],
  });
  const read = (given: unknown, asked = checks("npm run lint", "npm test")) => askUserQuestion.readAnswers(asked, { checks: given }).checks;

  test("gives the picks and the typed text apart, with or without the mark, in any order, the typed text's own commas kept", () => {
    expect(read("npm run lint (Recommended), make verify")).toEqual(["npm run lint", "make verify"]);
    expect(read("npm run lint, make verify")).toEqual(["npm run lint", "make verify"]);
    expect(read("make verify, npm test, npm run lint (Recommended)")).toEqual(["make verify", "npm test", "npm run lint"]);
    expect(read("npm test, eslint a,b, npm run lint")).toEqual(["npm test", "eslint a,b", "npm run lint"]);
    expect(read("eslint a,b")).toEqual(["eslint a,b"]);
  });

  test("is refused, repeating nothing given, where picks and typed text cannot be told apart", () => {
    const refused = [
      "eslint a, npm test, b",
      "npm test, npm test, make verify",
      "eslint a,npm test",
      "npm test, ",
      "old check (Recommended), make verify",
    ];
    for (const given of refused) expect(() => read(given), given).toThrow(expect.objectContaining({ name: "AnswerError", message: expect.stringContaining("cannot be told apart") }));
    expect(() => read("eslint a, eslint a, b, c", checks("eslint a", "eslint a, b"))).toThrow("cannot be told apart");
    expect(() => read("eslint quokka, npm test, b")).toThrow(expect.objectContaining({ message: expect.not.stringContaining("quokka") }));
  });

  test("reads a list as it is given, typed commas included", () => {
    expect(read(["npm run lint (Recommended)", "eslint a, npm test, b"])).toEqual(["npm run lint", "eslint a, npm test, b"]);
  });

  test("on one part of a split question is read against the whole question's labels", () => {
    const asked = checks("a", "b", "c", "d", "e");
    const [first] = (askUserQuestion.layOut(asked) as AskUserQuestionLayout).cards[0]!.questions;
    expect(askUserQuestion.readAnswers(asked, { [first!.question]: "a (Recommended), make verify" })).toEqual({ checks: ["a", "make verify"] });
    expect(() => askUserQuestion.readAnswers(asked, { [first!.question]: "make x, e, y" })).toThrow("cannot be told apart");
  });
});

describe("the adapter's ask-the-Human part", () => {
  test("is the adapter's own, and tells a Claude Code session by the variable it sets", () => {
    const adapter = new ClaudeCodeAdapter();
    expect((adapter.askHuman.layOut(LONG) as AskUserQuestionLayout).cards).toEqual(layout().cards);
    expect(adapter.askHuman.inSession({ CLAUDECODE: "1" })).toBe(true);
    expect(inSession({})).toBe(false);
  });
});

// trustmybot/tmb#441: the engine's card rules, over the words this adapter offers for each role's model.
describe("Claude Code's model offers", () => {
  test("each is one short clause in plain words, for the worker and the reviewer", () => {
    for (const role of ["worker", "reviewer"]) {
      const offers = claudeCodeModels.choices(role);
      expect(offers.length).toBeGreaterThan(0);
      for (const offer of offers) {
        expect(offer.detail.length).toBeLessThanOrEqual(50);
        expect(offer.detail).not.toMatch(/[.;:]/);
        expect(offer.detail).not.toContain("Recommended because");
        const text = [offer.label, offer.detail, offer.reason ?? ""].join("\n");
        expect(text).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
        expect(text).not.toMatch(/\b(toml|json|yaml|config)\b|\.tmb\b/i);
      }
    }
  });
});

describe("a question to pick several of with a none of its own", () => {
  const fixes = (...values: string[]): Questionnaire => ({
    name: "test",
    questions: [question("fixes", { kind: "pick_several", options: [...values.map((value) => option(value, { whole: true })), option("none", { label: "None of them", clears: true })] })],
  });
  const answer = (asked: Questionnaire, picks: string[]) => askUserQuestion.readAnswers(asked, Object.fromEntries((askUserQuestion.layOut(asked) as AskUserQuestionLayout).cards.flatMap((card) => card.questions).map((card, at) => [card.question, picks[at]!])));

  test("keeps it as an option on one card question, and puts None of these on each part of more", () => {
    const labels = (asked: Questionnaire) => (askUserQuestion.layOut(asked) as AskUserQuestionLayout).cards.flatMap((card) => card.questions).map((card) => card.options.map((each) => each.label));
    expect(labels(fixes("a", "b", "c"))).toEqual([["Label a", "Label b", "Label c", "None of them"]]);
    expect(labels(fixes("a", "b", "c", "d"))).toEqual([["Label a", "Label b", "Label c", "None of these"], ["Label d", "None of these"]]);
  });

  test("joins the parts' picks, takes none on every part as its none, and refuses None of these with a pick", () => {
    const five = fixes("a", "b", "c", "d", "e");
    expect(answer(five, ["Label a,Label c", "Label e"])).toEqual({ fixes: ["a", "c", "e"] });
    expect(answer(five, ["None of these", "Label d"])).toEqual({ fixes: ["d"] });
    expect(answer(five, ["None of these", "None of these"])).toEqual({ fixes: ["none"] });
    expect(() => answer(five, ["Label a,None of these", "Label e"])).toThrow("picked alone");
  });

  test("reads joined labels that hold commas themselves", () => {
    const asked = fixes("a", "b");
    asked.questions[0]!.options[0]!.label = "One, two";
    asked.questions[0]!.options[1]!.label = "One, two,three";
    expect(answer(asked, ["One, two,One, two,three"])).toEqual({ fixes: ["a", "b"] });
  });
});

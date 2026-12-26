// How an answer is matched to its question's options.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkAnswer, type Question, type QuestionOption } from "../../../../src/engine/index.ts";

setDefaultTimeout(30_000);

const option = (value: string, more: Partial<QuestionOption> = {}): QuestionOption => ({ value, label: `Label ${value}`, detail: "", ...more });
const question = (options: QuestionOption[]): Question => ({ id: "q", topic: "Topic", leadIn: "", question: "Which?", kind: "pick_one", options, found: [], other: "a name", humanOnly: false, asked: "everywhere" });

describe("an answer's option", () => {
  test("is the one whose value or label it matches exactly, of two that differ only in case", () => {
    const both = question([option("Qwen3"), option("qwen3")]);
    for (const value of ["Qwen3", "qwen3"]) {
      expect(checkAnswer(both, value)).toBe(value);
      expect(checkAnswer(both, ` Label ${value} `)).toBe(value);
    }
  });

  test("is the exact label before a value in another case", () => {
    expect(checkAnswer(question([option("opus", { label: "First" }), option("second", { label: "Opus" })]), "Opus")).toBe("second");
  });

  test("is one it matches in another case when none matches exactly", () => {
    const one = question([option("main"), option("dev")]);
    expect(checkAnswer(one, "DEV")).toBe("dev");
    expect(checkAnswer(one, "LABEL dev")).toBe("dev");
    expect(checkAnswer(one, "other")).toBe("other");
  });

  test("is never, in another case, one whose label is read back without it", () => {
    const stored = question([option("Qwen3 at s", { label: "Qwen3 at s", whole: true })]);
    expect(checkAnswer(stored, "Qwen3 at s")).toBe("Qwen3 at s");
    expect(checkAnswer(stored, "qwen3 at s")).toBe("qwen3 at s");
  });
});

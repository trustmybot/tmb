import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { fitted } from "../../../../src/engine/session/fit.ts";

setDefaultTimeout(30_000);

const long = "x".repeat(500);
const cutNote = (budget: number): string =>
  `\n\n…cut to fit tmb's budget of ${budget} characters for this text; issue_list, task_list, settings_get and code_graph_map show the rest.\n`;

describe("fitted", () => {
  test("gives the first text that fits, longest first", () => {
    expect(fitted(["aaaa", "bb"], 4)).toBe("aaaa");
    expect(fitted(["aaaa", "bb"], 3)).toBe("bb");
  });

  test("gives the first text when there is no budget", () => {
    expect(fitted(["aaaa", "bb"], undefined)).toBe("aaaa");
  });

  test("cuts the shortest text and appends the note when none fits", () => {
    const budget = 300;
    const answer = fitted([long, long], budget);
    expect(answer.endsWith(cutNote(budget))).toBe(true);
    expect(answer.length).toBeLessThanOrEqual(budget);
    expect(answer.startsWith("xxx")).toBe(true);
  });

  test("a budget of exactly the note's length gives the note", () => {
    const budget = 130;
    expect(cutNote(budget).length).toBe(budget);
    expect(fitted([long], budget)).toBe(cutNote(budget));
  });

  test("a budget shorter than the note gives the empty string", () => {
    const budget = 129;
    expect(cutNote(budget).length).toBeGreaterThan(budget);
    expect(fitted([long], budget)).toBe("");
    expect(fitted([long], 95)).toBe("");
    expect(fitted([long], 0)).toBe("");
  });
});

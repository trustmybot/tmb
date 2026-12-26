// The rules of a review's checklist that need no branch: how a brief's list is cut into answers, and what a verdict's marks
// must say of a finding a panel reported. The way through the tools is in panel-review.test.ts.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { TOOL_ANSWER_CAP } from "../../../../../src/engine/tools/answer-cap.ts";
import { briefListOf, checklistFindings, type ReviewItem } from "../../../../../src/engine/tools/handlers/review-checklist.ts";
import type { FeatureBrief, Verdict } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { refusal } from "../../../../lib/refusal.ts";

setDefaultTimeout(30_000);

describe("a brief's list read from an entry on", () => {
  /** Of a brief, briefListOf reads these fields alone. */
  const listFrom = (checklist: string[], from: number) => briefListOf({ name: "feat/goal", tip: "the tip", checklist } as Partial<FeatureBrief> as FeatureBrief, from);

  test("says of an entry too long for an answer of its own how much is cut, and goes on to the next", () => {
    const entry = `2. ${"\"x\" ".repeat(9_000)}`;
    const pages = [1, 2, 3].map((from) => listFrom(["1. one", entry, "3. three"], from));
    expect(pages.map(({ next }) => next)).toEqual([2, 3, undefined]);
    for (const page of pages) expect(JSON.stringify(page).length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    expect(pages.map(({ list }) => list.length)).toEqual([1, 1, 1]);
    const [, kept, whole] = pages[1]!.list[0]!.match(/ \[entry 2 is too long for one answer: cut after (\d+) of its (\d+) characters\]$/u)!;
    expect(Number(whole)).toBe(entry.length);
    expect(Number(kept)).toBeGreaterThan(0);
    expect(pages[1]!.list[0]).toStartWith(`${entry.slice(0, Number(kept))} [entry 2 `);
    expect(pages[2]!.list).toEqual(["3. three"]);
  });
});

describe("the mark of a panel's finding", () => {
  const items: ReviewItem[] = [{ text: "Every file read" }, { text: "Shown to hold or not: one", reported: { by: "host-a, a model", text: "one" } }];
  const refused = (verdict: Verdict, mark: { done: boolean; note?: string }) =>
    refusal(() => checklistFindings("feat/goal", verdict, items, [{ item: 1, done: true }, { item: 2, ...mark }], "from..to")).message;

  test("needs a note when done, in a pass and a fail, and refuses a pass when it was shown neither way", () => {
    for (const verdict of ["pass", "fail"] as const) {
      expect(refused(verdict, { done: true })).toContain("done, with no note saying what you ran to show that the finding holds or does not:\n  2. Shown to hold or not: one");
    }
    expect(refused("pass", { done: false, note: "needs a network" })).toContain("not done: needs a network");
  });

  test("needs a note that opens with whether it holds, in a pass and a fail", () => {
    for (const note of ["not shown: needs a network", "I ran it: holds", "it does not hold", "holdsworth"]) {
      for (const verdict of ["pass", "fail"] as const) {
        expect(refused(verdict, { done: true, note })).toContain('done, with a note that does not open with "holds" or "does not hold":\n  2. Shown to hold or not: one');
      }
    }
  });
});

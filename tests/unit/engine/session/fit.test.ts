import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { cutNote as engineCutNote, fitted, sliceToSize, textSize } from "../../../../src/engine/session/fit.ts";

setDefaultTimeout(30_000);

const long = "x".repeat(500);
const cutNote = (budget: number, unit: "characters" | "bytes" = "characters"): string => engineCutNote(budget, unit);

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
    const shortest = "y".repeat(400);
    const answer = fitted([long, shortest], budget);
    expect(answer.endsWith(cutNote(budget))).toBe(true);
    expect(answer.length).toBeLessThanOrEqual(budget);
    expect(answer.startsWith("yyy")).toBe(true);
    expect(answer).toContain("feature_list");
  });

  test("a budget of exactly the note's length gives the note", () => {
    const budget = 144;
    expect(cutNote(budget).length).toBe(budget);
    expect(fitted([long], budget)).toBe(cutNote(budget));
  });

  test("a budget shorter than the note gives the empty string", () => {
    const budget = 143;
    expect(cutNote(budget).length).toBeGreaterThan(budget);
    expect(fitted([long], budget)).toBe("");
    expect(fitted([long], 95)).toBe("");
    expect(fitted([long], 0)).toBe("");
  });

  test("measures and cuts in UTF-8 bytes when unit is bytes, without splitting a character", () => {
    // 10 Chinese characters = 10 UTF-16 code units, 30 UTF-8 bytes.
    const chinese = "中".repeat(10);
    expect(textSize(chinese, "characters")).toBe(10);
    expect(textSize(chinese, "bytes")).toBe(30);
    expect(fitted([chinese, "ok"], 20, "bytes")).toBe("ok");
    expect(fitted([chinese, "ok"], 30, "bytes")).toBe(chinese);

    // Cut right inside a 3-byte Chinese character and a 4-byte emoji.
    expect(sliceToSize("a中b", 2, "bytes")).toBe("a");
    expect(sliceToSize("a中b", 3, "bytes")).toBe("a");
    expect(sliceToSize("a中b", 4, "bytes")).toBe("a中");
    expect(sliceToSize("a🚀b", 4, "bytes")).toBe("a");
    expect(sliceToSize("a🚀b", 5, "bytes")).toBe("a🚀");
    // Surrogate pair in characters mode is never split either.
    expect(sliceToSize("a🚀b", 2, "characters")).toBe("a");
    expect(sliceToSize("a🚀b", 3, "characters")).toBe("a🚀");

    const multiByte = "中文🚀".repeat(40);
    const budget = 200;
    const answer = fitted([multiByte], budget, "bytes");
    expect(answer.endsWith(cutNote(budget, "bytes"))).toBe(true);
    expect(Buffer.byteLength(answer, "utf8")).toBeLessThanOrEqual(budget);
    expect(answer).not.toContain("\uFFFD");
    expect(answer.isWellFormed()).toBe(true);
  });
});

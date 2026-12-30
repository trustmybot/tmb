import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { cutNote, fitted, joined, sliceToSize, textSize } from "../../../../src/engine/session/fit.ts";

setDefaultTimeout(30_000);

const long = "x".repeat(500);

describe("fitted", () => {
  test("gives the first text that fits, longest first", () => {
    expect(fitted(["aaaa", "bb"], 4)).toBe("aaaa");
    expect(fitted(["aaaa", "bb"], 3)).toBe("bb");
  });

  test("gives the first text when there is no budget", () => {
    expect(fitted(["aaaa", "bb"], undefined)).toBe("aaaa");
  });

  test("keeps headings whole and uses a smaller omission notice when needed", () => {
    const section = joined(["## Reviewer 📋", long]);
    const note = joined([cutNote()]);
    for (const unit of ["characters", "bytes"] as const) {
      expect(fitted([section], textSize(section, unit) - 1, unit)).toBe(note);
      expect(fitted([section], textSize(section, unit), unit)).toBe(section);
      expect(fitted([section], textSize(note, unit), unit)).toBe(note);
      expect(fitted([section], textSize(note, unit) - 1, unit)).toBe("State omitted.\n");
      expect(fitted([section], "State omitted.\n".length - 1, unit)).toBe("");
      expect(fitted([section], 0, unit)).toBe("");
    }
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

  });
});

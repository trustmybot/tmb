// The two value helpers every component shares: what counts as a plain object, and a thrown value as text.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { isObject, messageOf } from "../../../../src/engine/index.ts";

setDefaultTimeout(30_000);

describe("isObject", () => {
  test("holds for a plain object, and for neither null, an array nor a primitive", () => {
    expect(isObject({})).toBe(true);
    expect(isObject({ a: 1 })).toBe(true);
    expect(isObject(Object.create(null))).toBe(true);
    for (const value of [null, undefined, [], [{}], "text", 0, true, () => {}]) expect(isObject(value)).toBe(false);
  });
});

describe("messageOf", () => {
  test("is an Error's message, and any other thrown value as text", () => {
    expect(messageOf(new Error("the file is gone"))).toBe("the file is gone");
    expect(messageOf(new TypeError(""))).toBe("");
    expect(messageOf("plain text")).toBe("plain text");
    expect(messageOf(404)).toBe("404");
    expect(messageOf(null)).toBe("null");
    expect(messageOf(undefined)).toBe("undefined");
    expect(messageOf({ message: "not an Error" })).toBe("[object Object]");
  });
});

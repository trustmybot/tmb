import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { similarNames, typingDistance } from "../../../../src/engine/platform/similar-names.ts";

setDefaultTimeout(30_000);

describe("typingDistance", () => {
  test("counts an added, dropped or changed letter as one", () => {
    expect(typingDistance("init", "init")).toBe(0);
    expect(typingDistance("int", "init")).toBe(1);
    expect(typingDistance("initt", "init")).toBe(1);
    expect(typingDistance("inot", "init")).toBe(1);
  });

  test("counts a swap of two neighbouring letters as one", () => {
    expect(typingDistance("inti", "init")).toBe(1);
    expect(typingDistance("clsoe", "close")).toBe(1);
    expect(typingDistance("isuse", "issue")).toBe(1);
  });

  test("adds up several mistakes", () => {
    expect(typingDistance("upgrade", "update")).toBe(3);
    expect(typingDistance("", "init")).toBe(4);
  });
});

describe("similarNames", () => {
  const AREAS = ["pricing", "orders", "orders-web"];

  test("gives the names two typing mistakes away or fewer, and those that start with what was typed", () => {
    expect(similarNames("pricnig", AREAS)).toEqual(["pricing"]);
    expect(similarNames("ord", AREAS)).toEqual(["orders", "orders-web"]);
  });

  test("gives none for a far name, an empty one or the name itself", () => {
    for (const typed of ["billing-and-tax", "", "pricing"]) expect(similarNames(typed, AREAS)).toEqual([]);
  });
});

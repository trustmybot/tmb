// The three-way merge of a list and of a body, with no record and no GitHub (docs/architecture/TRAJECTORY.md, "Both sides' changes are merged").
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mergeValue, putOn, showsChange } from "../../../../../src/engine/tools/handlers/value-merge.ts";

setDefaultTimeout(30_000);

const lines = (...all: string[]): string => all.join("\n");
const body = (base: string, mine: string, theirs: string) => mergeValue("body", base, mine, theirs);

describe.each(["labels", "assignees"])("the %s", (field) => {
  test.each<[string, string[], string[], string[], string[]]>([
    ["each side's addition", ["a"], ["a", "b"], ["a", "x"], ["a", "x", "b"]],
    ["one side's addition and the other's removal", ["a", "b"], ["a", "b", "c"], ["b"], ["b", "c"]],
    ["both sides' removals", ["a", "b", "c"], ["b", "c"], ["a", "b"], ["b"]],
    ["the same change on both sides, once", ["a", "b"], ["a", "c"], ["a", "C"], ["a", "c"]],
    ["a name in another letter case, as the same one", ["Bug", "ui"], ["bug"], ["BUG", "UI", "x"], ["BUG", "x"]],
    ["an empty list on one side", ["a"], [], ["a", "x"], ["x"]],
    ["an empty base", [], ["b"], ["x"], ["x", "b"]],
  ])("hold %s, and are never in conflict", (_what, base, mine, theirs, value) => {
    expect(mergeValue(field, base, mine, theirs)).toEqual({ value, isConflict: false });
  });
});

describe("a body", () => {
  const LIST = lines("Intro", "", "- [ ] one", "- [ ] two", "- [ ] three", "", "End");

  test("edited on lines apart holds both edits", () => {
    expect(body(LIST, LIST.replace("Intro", "My intro"), LIST.replace("End", "Their end"))).toEqual({ value: LIST.replace("Intro", "My intro").replace("End", "Their end"), isConflict: false });
  });

  test("with neighbouring items ticked, one on each side, holds both ticks", () => {
    expect(body(LIST, LIST.replace("[ ] one", "[x] one"), LIST.replace("[ ] two", "[x] two"))).toEqual({ value: LIST.replace("[ ] one", "[x] one").replace("[ ] two", "[x] two"), isConflict: false });
  });

  test.each([
    ["any list marker and indent, an X as an x", lines("* [ ] a", "  1. [X] b", "+ [ ] c"), lines("* [x] a", "  1. [x] b", "+ [ ] c"), lines("* [ ] a", "  1. [ ] b", "+ [x] c"), lines("* [x] a", "  1. [ ] b", "+ [x] c")],
    ["the same tick on both sides", lines("- [ ] a", "- [ ] b"), lines("- [x] a", "- [ ] b"), lines("- [X] a", "- [x] b"), lines("- [x] a", "- [x] b")],
  ])("whose touching edits are ticks alone holds them all: %s", (_what, base, mine, theirs, value) => {
    expect(body(base, mine, theirs)).toEqual({ value, isConflict: false });
  });

  test("with one line changed differently is in conflict in that block, a neighbour's tick included, and nowhere else", () => {
    const theirs = LIST.replace("one", "one of theirs").replace("[ ] two", "[x] two").replace("End", "Their end");
    const mine = LIST.replace("one", "one of mine");
    expect(body(LIST, mine, theirs)).toEqual({ value: mine.replace("End", "Their end"), isConflict: true });
  });

  test("with neighbouring lines reworded, one on each side, is in conflict", () => {
    const [mine, theirs] = [LIST.replace("one", "one of mine"), LIST.replace("two", "two of theirs")];
    expect(body(LIST, mine, theirs)).toEqual({ value: mine, isConflict: true });
  });

  test("with a line inserted and another deleted in one block is in conflict, and no line is paired with another by its place", () => {
    const [base, mine, theirs] = [lines("a", "b", "MINE", "d"), lines("a", "MINE", "theirs", "d"), lines("a", "b", "c", "d")];
    expect(body(base, mine, theirs)).toEqual({ value: mine, isConflict: true });
  });

  test("with another number of lines in the block both changed is in conflict there alone", () => {
    const theirs = LIST.replace("Intro", "Their intro").replace("- [ ] three", "- [ ] three, theirs");
    expect(body(LIST, LIST.replace("- [ ] three", "- [ ] three\n- [ ] four"), theirs)).toEqual({ value: LIST.replace("Intro", "Their intro").replace("- [ ] three", "- [ ] three\n- [ ] four"), isConflict: true });
  });

  test.each([
    ["only by the user", LIST, `${LIST}\nMore`, LIST, `${LIST}\nMore`],
    ["only on GitHub", LIST, LIST, `${LIST}\nMore`, `${LIST}\nMore`],
    ["in the same way on both sides", LIST, `${LIST}\nMore`, `${LIST}\r\nMore\r\n`, `${LIST}\nMore`],
  ])("changed %s has nothing to ask", (_how, base, mine, theirs, value) => {
    expect(body(base, mine, theirs)).toEqual({ value, isConflict: false });
  });

  test("written with other line endings and trailing white space on GitHub merges as the same text", () => {
    const theirs = `${LIST.replace("End", "Their end")}\n\n`.replaceAll("\n", "\r\n");
    expect(body(LIST, LIST.replace("Intro", "My intro"), theirs)).toEqual({ value: LIST.replace("Intro", "My intro").replace("End", "Their end"), isConflict: false });
  });

  test("from none, written on both sides, is in conflict with the user's text kept", () => {
    expect(body("", "Mine", "Theirs")).toEqual({ value: "Mine", isConflict: true });
  });

  test("keeps the white space its first line begins with", () => {
    expect(body(lines("    code", "a", "b", "c"), lines("    code", "a", "b", "mine"), lines("    code of theirs", "a", "b", "c"))?.value).toBe(lines("    code of theirs", "a", "b", "mine"));
  });

  test("that holds conflict markers of its own is not misread", () => {
    const marked = lines("Start", "<<<<<<< mine", "one", "||||||| base", "=======", "two", ">>>>>>> theirs", "==========", "a", "b", "End");
    expect(body(marked, marked.replace("Start", "My start"), marked.replace("End", "Their end"))).toEqual({ value: marked.replace("Start", "My start").replace("End", "Their end"), isConflict: false });
    expect(body(marked, marked.replace("one", "mine"), marked.replace("one", "theirs").replace("End", "Their end"))).toEqual({ value: marked.replace("one", "mine").replace("End", "Their end"), isConflict: true });
  });

  test("keeps the attribution line the user typed, which is no part of what is merged", () => {
    const line = "\n\nPowered by [Trust My Bot](https://trustmy.bot)";
    expect(body(LIST, LIST.replace("Intro", "My intro") + line, LIST.replace("End", "Their end"))).toEqual({ value: LIST.replace("Intro", "My intro").replace("End", "Their end") + line, isConflict: false });
  });

  test.each([
    ["git did not run or failed", null],
    ["a program that is not git said it found a conflict and named none", { text: "", isClean: false }],
    ["git's answer was cut short", { text: "<<<<<<< mine\nMine\n", isClean: false }],
  ])("cannot be merged where %s", (_why, answer) => {
    expect(mergeValue("body", LIST, `Mine\n${LIST}`, `${LIST}\nTheirs`, () => answer)).toBeNull();
  });
});

test.each<[string, string, unknown, unknown, unknown]>([
  ["a base that was never read", "labels", undefined, ["a"], ["b"]],
  ["a body never read", "body", undefined, "a", "b"],
  ["a title, which is one value", "title", "Old", "Mine", "Theirs"],
])("%s is not merged", (_what, field, base, mine, theirs) => {
  expect(mergeValue(field, base as string, mine as string, theirs as string)).toBeNull();
});

describe("the user's own change put on a value that may show it already", () => {
  const lines = (...all: string[]) => all.join("\n");
  const BASE = lines("One", "same", "", "same", "End", "same", "", "same");
  const MINE = lines("One", "same", "", "same", "End", "same", "", "Mine", "same", "", "same");

  test.each([
    ["a line it added, beside one of somebody else's", lines("a", "z"), lines("a", "mine", "z"), lines("a", "mine", "theirs", "z")],
    ["a line it took off, where somebody else added one", lines("a", "b", "z"), lines("a", "z"), lines("a", "theirs", "z")],
    ["a line it added among repeated ones, once somebody reworded the one before", BASE, MINE, MINE.replace("End", "Their end")],
  ])("shows %s", (_what, base, mine, held) => {
    expect(showsChange("body", base, mine, held)).toBeTrue();
  });

  test.each([
    ["nothing of it", lines("a", "z"), lines("a", "mine", "z"), lines("a", "z")],
    ["another line in its place", lines("a", "z"), lines("a", "mine", "z"), lines("a", "theirs", "z")],
    ["the line it took off, beside one of somebody else's", lines("a", "b", "z"), lines("a", "z"), lines("a", "b", "theirs", "z")],
    ["the line it took off, among repeated ones", MINE, BASE, MINE.replace("End", "Their end")],
  ])("does not show it where it holds %s", (_what, base, mine, held) => {
    expect(showsChange("body", base, mine, held)).toBeFalse();
  });

  test("leaves the value as it is where it shows the change, and is in conflict where it does not", () => {
    const [base, mine, held] = [lines("a", "z"), lines("a", "mine", "z"), lines("a", "mine", "theirs", "z")];
    expect(putOn("body", base, mine, held)).toEqual({ value: held, isConflict: false });
    expect(putOn("body", base, mine, lines("a", "theirs", "z"))?.isConflict).toBeTrue();
  });

  test("shows a name added or taken off, whatever the letter case", () => {
    expect(showsChange("labels", ["a"], ["a", "b"], ["x"])).toBeFalse();
    expect(showsChange("labels", ["a"], ["a", "b"], ["A", "B", "x"])).toBeTrue();
    expect(showsChange("labels", ["a", "b"], ["a"], ["a", "x"])).toBeTrue();
    expect(showsChange("labels", ["a", "b"], ["a"], ["a", "b"])).toBeFalse();
  });
});

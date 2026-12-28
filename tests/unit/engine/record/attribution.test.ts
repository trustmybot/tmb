// The attribution line: reading it from a post's text and writing it back.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { attributionLines, localAgentFamilyOf, readAttribution, writeAttribution } from "../../../../src/engine/record/index.ts";

setDefaultTimeout(30_000);

const HUMAN = "Powered by [Trust My Bot](https://trustmy.bot)";
const PLANNER = "Posted by Claude via [Trust My Bot](https://trustmy.bot)";
const HOST = "🤖 Generated with [Claude Code](https://claude.com/claude-code)";

describe("reading a post's attribution line", () => {
  test("either line, as the last line, gives the text without it, whose decision and the family", () => {
    expect(readAttribution(`Ship it.\n\n${HUMAN}`)).toEqual({ text: "Ship it.", decidedBy: "human", family: null });
    expect(readAttribution(`Ship it.\r\n\r\n${PLANNER}\r\n`)).toEqual({ text: "Ship it.", decidedBy: "planner", family: "Claude" });
    expect(readAttribution(HUMAN)).toEqual({ text: "", decidedBy: "human", family: null });
  });

  test("blank lines and a host's own attribution may follow it, and stay in the text", () => {
    expect(readAttribution(`Body\n\n${PLANNER}\n\n${HOST}\n\n`)?.text).toBe(`Body\n\n${HOST}`);
    expect(readAttribution(`Body\n${HUMAN}\nCo-Authored-By: Claude <noreply@anthropic.com>`)?.decidedBy).toBe("human");
  });

  test("stacked lines are all taken, the last one deciding", () => {
    expect(readAttribution(`Body\n\n${PLANNER}\n\n${HUMAN}`)).toEqual({ text: "Body", decidedBy: "human", family: null });
  });

  test("a line in the middle, in a code fence, in a quote, indented or reworded is text", () => {
    for (const text of [
      `${HUMAN}\n\nmore words`,
      `\`\`\`\n${HUMAN}`,
      `~~~\n${HUMAN}\n~~~`,
      `> ${HUMAN}`,
      `> quoted\n${HUMAN}`,
      `    ${HUMAN}`,
      `Body ${HUMAN}`,
      "Posted by Some Long Name via [Trust My Bot](https://trustmy.bot)",
      `Posted by ${"a".repeat(25)} via [Trust My Bot](https://trustmy.bot)`,
      "Powered by [Trust My Bot](https://trustmy.bot.example)",
      "",
    ]) {
      expect(readAttribution(text)).toBeNull();
    }
  });

  test("a fence closed before the line does not hide it", () => {
    expect(readAttribution(`\`\`\`\ncode\n\`\`\`\n\n${HUMAN}`)?.decidedBy).toBe("human");
  });
});

describe("writing a post's attribution line", () => {
  test("the text ends with one line, never two, and reads back as it was", () => {
    const written = writeAttribution("Body", { decidedBy: "planner", family: "Codex" });
    expect(written).toBe("Body\n\nPosted by Codex via [Trust My Bot](https://trustmy.bot)");
    expect(writeAttribution(written, { decidedBy: "human", family: null })).toBe(`Body\n\n${HUMAN}`);
    expect(writeAttribution("", { decidedBy: "human", family: null })).toBe(HUMAN);
    expect(readAttribution(written)?.text).toBe("Body");
  });

  test("a planner with no one-word family is refused", () => {
    expect(() => writeAttribution("Body", { decidedBy: "planner", family: null })).toThrow("one short word");
    expect(() => writeAttribution("Body", { decidedBy: "planner", family: "two words" })).toThrow("one short word");
  });
});

describe("local model family names", () => {
  test.each([
    ["gpt-oss:20b", "gpt-oss"],
    ["qwen3.8:27b", "qwen3-8"],
    ["hf.co/x/Llama-3:Q4", "Llama-3"],
    ["7b", "Local"],
    ["claude-opus-4-6", "claude-opus-4-6"],
    ["gpt-6", "gpt-6"],
    ["gemini-3", "gemini-3"],
    ["registry:5000/org/qwen3.8:27b", "qwen3-8"],
    ["a".repeat(30), "a".repeat(24)],
    [`${"a".repeat(23)}.b`, "a".repeat(23)],
    ["model-name-", "model-name"],
    ["a b:latest", "a-b"],
    ["", "Local"],
    ["   ", "Local"],
    [":20b", "Local"],
    ["_foo", "Local"],
    [null, "Local"],
    [undefined, "Local"],
  ])("localAgentFamilyOf(%p) is %s", (model, expected) => {
    expect(localAgentFamilyOf(model)).toBe(expected);
    expect(readAttribution(attributionLines(model ?? undefined, "Claude", true).planner)?.family).toBe(expected);
  });
});

describe("hosted model family names", () => {
  test.each([
    ["gemma-3-27b-it", "Claude"],
    ["google/gemma3:27b", "Claude"],
    ["gemini-3-pro", "Gemini"],
    ["google/gemini-3-flash", "Gemini"],
    ["claude-opus-5-6", "Claude"],
    ["gpt-oss-120b", "Codex"],
    ["gpt-6", "Codex"],
    ["qwen3-coder", "Claude"],
    [undefined, "Claude"],
  ])("a planner on hosted %p signs as %s in Claude Code", (model, expected) => {
    expect(readAttribution(attributionLines(model, "Claude").planner)?.family).toBe(expected);
  });
});

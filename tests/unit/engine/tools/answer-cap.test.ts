// The cap on each tool's answer (trustmybot/tmb#420): over the cap, an answer is cut at an item or
// line boundary with a note; at or under it, and on every error, it is unchanged.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANSWER_CUT_FIELD, capAnswer, TOOL_ANSWER_CAP } from "../../../../src/engine/tools/answer-cap.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { openProjectStore } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const item = (index: number) => ({ id: `item-${index}`, title: `Item number ${index} with some words in it` });

describe("capAnswer", () => {
  test("the cap is 20,000 characters", () => {
    expect(TOOL_ANSWER_CAP).toBe(20_000);
  });

  test("a long top-level array field is cut at an item boundary with its count noted", () => {
    const items = Array.from({ length: 1_000 }, (_, index) => item(index));
    const text = JSON.stringify({ total: 1_000, issues: items });
    const capped = capAnswer(text, ["status", "limit", "offset"]);
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { total: number; issues: unknown[]; [ANSWER_CUT_FIELD]: string };
    expect(answer.total).toBe(1_000);
    expect(answer.issues).toEqual(items.slice(0, answer.issues.length));
    expect(answer.issues.length).toBeGreaterThan(0);
    const left = 1_000 - answer.issues.length;
    expect(answer[ANSWER_CUT_FIELD]).toContain(`left out the last ${left} of 1000 items of "issues"`);
    expect(answer[ANSWER_CUT_FIELD]).toContain("offset");
    // As many items as fit are kept: one more would pass the cap.
    const oneMore = JSON.stringify({ ...answer, issues: items.slice(0, answer.issues.length + 1) });
    expect(oneMore.length).toBeGreaterThan(TOOL_ANSWER_CAP);
  });

  test("a nested array, the largest in the answer, is the one cut", () => {
    const small = [1, 2, 3];
    const nodes = Array.from({ length: 800 }, (_, index) => item(index));
    const text = JSON.stringify({ small, graph: { name: "map", nodes } });
    const capped = capAnswer(text, ["query", "k"]);
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { small: number[]; graph: { name: string; nodes: unknown[] }; [ANSWER_CUT_FIELD]: string };
    expect(answer.small).toEqual(small);
    expect(answer.graph.name).toBe("map");
    expect(answer.graph.nodes).toEqual(nodes.slice(0, answer.graph.nodes.length));
    expect(answer[ANSWER_CUT_FIELD]).toContain(`left out the last ${800 - answer.graph.nodes.length} of 800 items of "graph.nodes"`);
    expect(answer[ANSWER_CUT_FIELD]).toContain("lower k");
  });

  test("a top-level array answer gets its note as a trailing line", () => {
    const items = Array.from({ length: 1_000 }, (_, index) => item(index));
    const capped = capAnswer(JSON.stringify(items));
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const [json, note] = capped.split("\n");
    const kept = JSON.parse(json as string) as unknown[];
    expect(kept).toEqual(items.slice(0, kept.length));
    expect(note).toContain(`of 1000 items of the answer`);
    expect(note).toContain("Narrow the query");
  });

  test("a single huge string is cut at a line boundary and noted", () => {
    const lines = Array.from({ length: 2_000 }, (_, index) => `line ${index} of the diff`);
    const body = `${lines.join("\n")}\n`;
    const capped = capAnswer(JSON.stringify({ id: "x", body }));
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { id: string; body: string; [ANSWER_CUT_FIELD]: string };
    expect(answer.id).toBe("x");
    expect(answer.body.endsWith("\n")).toBe(true);
    expect(body.startsWith(answer.body)).toBe(true);
    const keptLines = answer.body.split("\n").length - 1;
    expect(answer[ANSWER_CUT_FIELD]).toContain(`cut "body"`);
    expect(answer[ANSWER_CUT_FIELD]).toContain(`leaving out ${2_000 - keptLines} of 2000 lines`);
  });

  test("a string with no line break is cut at a character", () => {
    const capped = capAnswer(JSON.stringify({ blob: "a".repeat(50_000) }));
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { blob: string; [ANSWER_CUT_FIELD]: string };
    expect(answer.blob.length).toBeGreaterThan(19_000);
    expect(answer[ANSWER_CUT_FIELD]).toContain(`cut "blob"`);
  });

  test("plain text is cut at a line boundary with the note as its last line", () => {
    const lines = Array.from({ length: 3_000 }, (_, index) => `plain line ${index}`);
    const text = lines.join("\n");
    const capped = capAnswer(text);
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const out = capped.split("\n");
    const note = out.pop() as string;
    expect(out).toEqual(lines.slice(0, out.length));
    expect(note).toContain(`left out the last ${3_000 - out.length} of 3000 lines`);
  });

  test("an answer at or under the cap is unchanged", () => {
    const small = JSON.stringify({ issues: [item(1)] });
    expect(capAnswer(small)).toBe(small);
    const exact = "x".repeat(TOOL_ANSWER_CAP);
    expect(capAnswer(exact)).toBe(exact);
  });
});

describe("the tool server's answers", () => {
  test("an answer over the cap reaches the agent cut, with its note; a small one is unchanged", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmb-answer-cap-"));
    const opened = openProjectStore(dir, { create: true });
    if (!opened.ok) throw new Error(opened.error.message);
    opened.store.close();
    const session = new ToolSession(dir, "test-host");
    try {
      const body = Array.from({ length: 3_000 }, (_, index) => `body line ${index}`).join("\n");
      const created = await session.call("issue_create", { title: "long", body });
      expect(created.isError).toBeFalsy();
      const createdText = (created.content[0] as { text: string }).text;
      expect(createdText.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
      const answer = JSON.parse(createdText) as { title: string; body: string; [ANSWER_CUT_FIELD]: string };
      expect(answer.title).toBe("long");
      expect(body.startsWith(answer.body)).toBe(true);
      expect(answer[ANSWER_CUT_FIELD]).toContain(`cut "body"`);

      const small = await session.call("issue_create", { title: "short", body: "one line" });
      const smallText = (small.content[0] as { text: string }).text;
      expect(smallText).not.toContain(ANSWER_CUT_FIELD);
      expect(JSON.parse(smallText)).toMatchObject({ title: "short", body: "one line" });
    } finally {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an error answer over the cap is never cut", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmb-answer-cap-"));
    const session = new ToolSession(dir, "test-host");
    try {
      const name = "n".repeat(30_000);
      const unknown = await session.call(name, {});
      expect(unknown.isError).toBe(true);
      const unknownText = (unknown.content[0] as { text: string }).text;
      expect(unknownText.startsWith(`unknown tool ${name}; the tools are `)).toBe(true);
      expect(unknownText).not.toContain(ANSWER_CUT_FIELD);

      const role = "not a role ".repeat(3_000);
      const badRole = await session.call("issue_list", { role });
      expect(badRole.isError).toBe(true);
      const badRoleText = (badRole.content[0] as { text: string }).text;
      expect(badRoleText.endsWith(`got ${JSON.stringify(role)}`)).toBe(true);
      expect(badRoleText.length).toBeGreaterThan(TOOL_ANSWER_CAP);
    } finally {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

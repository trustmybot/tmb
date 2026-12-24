// The text on how two builds' tools differ (src/cli/updates/tool-changes.ts), from their `tools/list` answers alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { describeToolChanges, MAX_TOOL_CHANGES_LENGTH } from "../../../../src/cli/updates/tool-changes.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const RELOAD = "`/reload`, or a subagent started now,";
const CLOSING = "The host may still show the old definition of a tool this conversation already loaded; a call may use the inputs named here all the same. `/reload`, or a subagent started now, loads the full new definitions.";
const UNKNOWN =
  "The tool definitions may have changed: the tools before and after the move could not be compared. The host may still show the old definition of a tool this conversation already loaded. `/reload`, or a subagent started now, loads the full new definitions.";

const tool = (name: string, properties: Record<string, unknown> = {}, required: string[] = [], description = "Does it.", rules: Record<string, unknown> = {}) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, ...rules },
});
const changes = (before: unknown[] | null, after: unknown[] | null) => describeToolChanges(before, after, RELOAD);
/** The lines between the first and the closing one. */
const lines = (before: unknown[], after: unknown[]) => {
  const all = changes(before, after).split("\n");
  expect(all[0]).toBe("The tool definitions changed:");
  expect(all.at(-1)).toBe(CLOSING);
  return all.slice(1, -1);
};

describe("tools that did not change", () => {
  test("give no text, whatever their order, their keys' order or what no call sees", () => {
    const a = { ...tool("a", { x: { type: "string", description: "X." }, y: {} }, ["x", "y"]), title: "A" };
    const again = { ...tool("a", { y: {}, x: { description: "X.", type: "string" } }, ["y", "x"]), title: "Another" };
    expect(changes([a, tool("b")], [tool("b"), again])).toBe("");
    expect(changes([], [])).toBe("");
  });
});

describe("a tool whose input schema changed", () => {
  test("is named with each input added, with its type, required state and description", () => {
    const after = tool("a", { x: { type: "string" }, how: { type: "integer", description: "How\n  many." }, all: { type: "boolean" } }, ["how"]);
    expect(lines([tool("a", { x: { type: "string" } })], [after])).toEqual(["- a:", "  - new input how (integer, required): How many.", "  - new input all (boolean, optional)"]);
  });

  test("is named with each input removed, and each whose type or required state changed", () => {
    const before = tool("a", { gone: {}, x: { type: "string" }, y: { type: "string" } }, ["y"]);
    expect(lines([before], [tool("a", { x: { type: "number" }, y: { type: "string" } })])).toEqual([
      "- a:",
      "  - input x is now (number, optional), was (string, optional)",
      "  - input y is now (string, optional), was (string, required)",
      "  - removed input gone",
    ]);
  });

  test("is named also when only a limit, a rule for its inputs together or, besides, its description changed", () => {
    const before = [tool("a", { x: { type: "string", maxLength: 5 } }), tool("b")];
    const after = [tool("a", { x: { type: "string", maxLength: 9 } }, [], "Does more."), tool("b", {}, [], "Does it.", { additionalProperties: false })];
    expect(lines(before, after)).toEqual(["- a:", "  - changed description or limits of input x", "  - changed tool description", "- b:", "  - changed rules for its inputs together"]);
  });

  test("shows an input's type down to its choices, items and fields", () => {
    const types: [string, unknown, string][] = [
      ["choice", { type: "string", enum: ["low", "high"] }, '"low" | "high"'],
      ["fixed", { const: 1 }, "1"],
      ["either", { anyOf: [{ type: "string" }, { type: "null" }] }, "string | null"],
      ["several", { type: ["string", "number"] }, "string | number"],
      ["list", { type: "array", items: { type: "string" } }, "array of string"],
      ["choices", { type: "array", items: { enum: ["a", "b"] } }, 'array of ("a" | "b")'],
      ["fields", { type: "object", properties: { path: { type: "string" }, line: { type: "integer" } }, required: ["path"] }, "{ path: string, line?: integer }"],
      ["open", { type: "object" }, "object"],
      ["shared", { $ref: "#/$defs/Spec" }, "Spec"],
      ["any", true, "any"],
      // A name every object has is an input like any other.
      ["constructor", {}, "any"],
    ];
    const after = tool("a", Object.fromEntries(types.map(([name, schema]) => [name, schema])));
    expect(lines([tool("a")], [after]).slice(1)).toEqual(types.map(([name, , type]) => `  - new input ${name} (${type}, optional)`));
  });
});

test("a tool whose description alone changed is named, and so are the tools only one build has", () => {
  const before = [tool("a"), tool("old"), tool("same")];
  const after = [tool("a", {}, [], "Does more."), tool("same"), tool("new"), tool("newer")];
  expect(lines(before, after)).toEqual(["- Changed description: a", "- New tools: new, newer", "- Tools that are gone: old"]);
});

describe("lists that cannot be compared", () => {
  test("give a text that says the definitions may have changed", () => {
    for (const unread of [null, ["a"], [{ name: "a" }], [{ name: 1, inputSchema: {} }], [{ name: "a", inputSchema: { properties: [] } }], [{ name: "a", inputSchema: { required: "x" } }]]) {
      expect(changes(unread, [])).toBe(UNKNOWN);
      expect(changes([], unread)).toBe(UNKNOWN);
    }
  });
});

describe("a text past the limit", () => {
  const tools = (count: number, properties: Record<string, unknown> = {}) => Array.from({ length: count }, (_, i) => tool(`tool_${i}`, properties));

  test("is whole up to the limit, and first loses the new inputs' descriptions", () => {
    const withInput = (length: number) => [tool("a", { x: { type: "string", description: "d".repeat(length) } })];
    const room = MAX_TOOL_CHANGES_LENGTH - changes([tool("a")], withInput(1)).length + 1;
    expect(changes([tool("a")], withInput(room))).toHaveLength(MAX_TOOL_CHANGES_LENGTH);
    expect(lines([tool("a")], withInput(room + 1))).toEqual(["- a:", "  - new input x (string, optional)"]);
  });

  test("then names the tools only", () => {
    const names = tools(100).map(({ name }) => name);
    expect(lines([...tools(100), tool("old")], tools(100, { x: { type: "string" } }))).toEqual([`- Changed inputs: ${names.join(", ")}`, "- Tools that are gone: old"]);
  });

  test("then ends with how many more changed", () => {
    const text = changes([...tools(1_000), tool("old")], tools(1_000, { x: { type: "string" } }));
    expect(text.length).toBeLessThanOrEqual(MAX_TOOL_CHANGES_LENGTH);
    // The next name would not have fit.
    expect(text.length).toBeGreaterThan(MAX_TOOL_CHANGES_LENGTH - 20);
    const [names, more] = text.split("\n").slice(1, -1);
    const shown = names!.split(", ").length;
    expect(more).toBe(`- ${1_001 - shown} more changed`);
    expect(text.endsWith(CLOSING)).toBe(true);
  });
});

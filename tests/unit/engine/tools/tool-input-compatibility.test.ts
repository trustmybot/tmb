// A build takes every call the release before it took: after a hot update an open Claude Code session
// keeps the input schemas it loaded (anthropics/claude-code#97369), so its model goes on calling the
// tools in the old form. tool-inputs.json holds the last release's schemas.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { currentToolInputs, type JsonSchema, TOOL_INPUTS_COMMAND, TOOL_INPUTS_FILE, withoutProse } from "../../../../scripts/tool-inputs.ts";
import { listTools } from "../../../../src/engine/tools/server.ts";
import { BREAKS_ONLY_VARIABLE, compareToolInputs, isBreaksOnly, type MeantBreak, problemsOf } from "./tool-input-compatibility.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/**
 * The breaks that are meant. Leave tool-inputs.json as it is for the break itself. Once a release holds the
 * break, rewrite the file and remove the entry.
 */
const MEANT_BREAKS: readonly MeantBreak[] = [];

const text = { type: "string" };
const input = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
/** The changes from one schema of the input `x` to another, as [input, what, breaks]. */
const changesOf = (before: JsonSchema, after: JsonSchema) =>
  compareToolInputs({ t: input({ x: before }) }, { t: input({ x: after }) }).map((change) => [change.input, change.what, change.breaks]);

describe("the tools of this build", () => {
  test("take every call the last release took, and tool-inputs.json holds their schemas", () => {
    expect(problemsOf(JSON.parse(readFileSync(TOOL_INPUTS_FILE, "utf8")), currentToolInputs(), MEANT_BREAKS, isBreaksOnly(process.env))).toEqual([]);
  });

  test("are all in the schemas compared, without their prose", () => {
    const current = currentToolInputs();
    expect(Object.keys(current)).toEqual(listTools().map((tool) => tool.name));
    expect(current.issue_create).toHaveProperty("properties.title.type", "string");
    expect(current.issue_create).not.toHaveProperty("properties.title.description");
  });
});

describe("withoutProse", () => {
  test("drops descriptions and titles at every depth, and keeps inputs of those names", () => {
    const prose = { ...text, description: "d", title: "t" };
    const schema = { ...prose, properties: { title: prose, description: prose }, items: prose, additionalProperties: { anyOf: [prose] } };
    expect(withoutProse(schema)).toEqual({ ...text, properties: { title: text, description: text }, items: text, additionalProperties: { anyOf: [text] } });
  });
});

describe("a break names the tool, the input and what broke", () => {
  const before = { t: input({ id: text, note: text }, ["id"]) };
  const cases: [string, Record<string, JsonSchema>, string | null, string][] = [
    ["a removed tool", {}, null, "the tool is gone"],
    ["a removed input", { t: input({ id: text }, ["id"]) }, "note", "the input is gone"],
    ["an optional input made required", { t: input({ id: text, note: text }, ["id", "note"]) }, "note", "it was optional and is required now"],
    ["a new required input", { t: input({ id: text, note: text, why: text }, ["id", "why"]) }, "why", "a new required input"],
  ];
  for (const [name, after, where, what] of cases) {
    test(name, () => {
      expect(compareToolInputs(before, after)).toEqual([{ tool: "t", input: where, what, breaks: true }]);
      for (const breaksOnly of [false, true]) expect(problemsOf(before, after, [], breaksOnly)).toEqual([expect.stringContaining(`t${where === null ? "" : `, ${where}`}: ${what}`)]);
    });
  }

  test("a renamed input is one gone and one new", () => {
    expect(compareToolInputs(before, { t: input({ id: text, remark: text }, ["id"]) }).map((change) => [change.input, change.breaks])).toEqual([["note", true], ["remark", false]]);
  });
});

describe("a narrowed value is a break", () => {
  const cases: [string, JsonSchema, JsonSchema, string, string][] = [
    ["another type", text, { type: "integer" }, "x", 'its type went from "string" to "integer"'],
    ["one type fewer", { type: ["string", "array"] }, text, "x", 'its type went from ["string","array"] to "string"'],
    ["a number made an integer", { type: "number" }, { type: "integer" }, "x", 'its type went from "number" to "integer"'],
    ["a type where there was none", {}, text, "x", 'its type went from nothing to "string"'],
    ["one allowed value fewer", { ...text, enum: ["a", "b"] }, { ...text, enum: ["a", "c"] }, "x", 'it no longer takes "b"'],
    ["a list of allowed values where there was none", text, { ...text, enum: ["a"] }, "x", 'it takes only ["a"] now'],
    ["a list's items narrowed", { type: "array", items: text }, { type: "array", items: { type: "integer" } }, "x[]", 'its type went from "string" to "integer"'],
    ["items described where they were not", { type: "array" }, { type: "array", items: text }, "x[]", 'its type went from nothing to "string"'],
    ["a nested input gone", { type: "array", items: input({ kind: text }) }, { type: "array", items: input({}) }, "x[].kind", "the input is gone"],
    ["a nested input required", input({ kind: text }), input({ kind: text }, ["kind"]), "x.kind", "it was optional and is required now"],
    ["a keyword the comparison does not know, added", text, { ...text, pattern: "a" }, "x", 'its pattern went from nothing to "a"'],
    ["a keyword the comparison does not know, dropped", { ...text, pattern: "a" }, text, "x", 'its pattern went from "a" to nothing'],
    ["a schema that takes nothing", text, false, "x", 'its schema went from {"type":"string"} to false'],
  ];
  for (const [name, before, after, where, what] of cases) {
    test(name, () => {
      expect(changesOf(before, after)).toEqual([[where, what, true]]);
      expect(problemsOf({ t: input({ x: before }) }, { t: input({ x: after }) }, [], true)).toEqual([expect.stringContaining(`t, ${where}: ${what}`)]);
    });
  }

  test("a named input that a map took with any value before", () => {
    const map = { type: "object", additionalProperties: true };
    expect(changesOf(map, { ...map, properties: { k: text } })).toContainEqual(["x.k", 'its type went from nothing to "string"', true]);
  });
});

describe("a compatible change is no break, and asks for the file to be rewritten", () => {
  const same = input({ x: text }, ["x"]);
  const cases: [string, Record<string, JsonSchema>, Record<string, JsonSchema>][] = [
    ["a new tool", { t: same }, { t: same, u: same }],
    ["a new optional input", { t: same }, { t: input({ x: text, y: text }, ["x"]) }],
    ["a required input made optional", { t: same }, { t: input({ x: text }) }],
    ["one type more", { t: same }, { t: input({ x: { type: ["string", "array"], items: text } }, ["x"]) }],
    ["an integer made a number", { t: input({ x: { type: "integer" } }) }, { t: input({ x: { type: "number" } }) }],
    ["no type any more", { t: same }, { t: input({ x: {} }, ["x"]) }],
    ["one allowed value more", { t: input({ x: { enum: ["a"] } }) }, { t: input({ x: { enum: ["a", "b"] } }) }],
    ["any value allowed", { t: input({ x: { enum: ["a"] } }) }, { t: input({ x: {} }) }],
    ["a list's items widened", { t: input({ x: { type: "array", items: text } }) }, { t: input({ x: { type: "array" } }) }],
    ["the types in another order", { t: input({ x: { type: ["string", "array"] } }) }, { t: input({ x: { type: ["array", "string"] } }) }],
  ];
  for (const [name, before, after] of cases) {
    test(name, () => {
      expect(compareToolInputs(before, after).filter((change) => change.breaks)).toEqual([]);
      expect(problemsOf(before, after, [])).toEqual([expect.stringContaining(TOOL_INPUTS_COMMAND)]);
      expect(problemsOf(before, after, [], true)).toEqual([]);
    });
  }

  test("the same schemas ask for nothing", () => {
    expect(problemsOf({ t: same }, { t: same }, [])).toEqual([]);
  });
});

describe("a listed break", () => {
  const before = { t: input({ x: text, y: { enum: ["a", "b"] } }) };
  const after = { t: input({ y: { enum: ["a", "b"] } }) };
  const gone: MeantBreak = { tool: "t", input: "x", what: "the input is gone", reason: "nothing read it", date: "2026-12-23" };

  test("passes", () => {
    expect(problemsOf(before, after, [gone])).toEqual([]);
  });

  test("does not cover another break", () => {
    expect(problemsOf(before, { t: input({ y: { enum: ["a"] } }) }, [gone])).toEqual([expect.stringContaining('t, y: it no longer takes "b"')]);
  });

  test("fails when it matches no break", () => {
    expect(problemsOf(before, before, [gone])).toEqual([expect.stringContaining("matches no break, so remove it from MEANT_BREAKS: t, x: the input is gone")]);
    expect(problemsOf(before, after, [gone, { ...gone, what: "it was optional and is required now" }])).toHaveLength(1);
  });

  test("leaves a compatible change beside it to report", () => {
    expect(problemsOf(before, { ...after, u: input({}) }, [gone])).toEqual([expect.stringMatching(/out of date: u: a new tool\..*by hand/)]);
  });
});

describe("the switch for a job on another code-graph", () => {
  test("is on only when its variable is 1", () => {
    expect(isBreaksOnly({ [BREAKS_ONLY_VARIABLE]: "1" })).toBe(true);
    for (const env of [{}, { [BREAKS_ONLY_VARIABLE]: "" }, { [BREAKS_ONLY_VARIABLE]: "0" }]) expect(isBreaksOnly(env)).toBe(false);
  });

  test("reports a break beside a compatible change, and that break alone", () => {
    expect(problemsOf({ t: input({ x: text }) }, { t: input({ y: text }), u: input({}) }, [], true)).toEqual([expect.stringContaining("breaks open sessions: t, x: the input is gone")]);
  });

  test("passes a listed break, also one the other code-graph does not have", () => {
    const gone: MeantBreak = { tool: "t", input: "x", what: "the input is gone", reason: "nothing read it", date: "2026-12-23" };
    expect(problemsOf({ t: input({ x: text }) }, { t: input({}) }, [gone], true)).toEqual([]);
    expect(problemsOf({ t: input({ x: text }) }, { t: input({ x: text }) }, [gone], true)).toEqual([]);
  });

  test("is set by the workflow that tests the newest code-graph", () => {
    const workflow = readFileSync(path.join(import.meta.dir, "../../../../.github/workflows/newest-code-graph.yml"), "utf8");
    expect(workflow).toContain(`${BREAKS_ONLY_VARIABLE}: "1"`);
  });
});

// The fields tmb reads of code-graph's answers: the code-graph package.json names gives them all, and one
// whose answer lacks any of them is refused with the function and the field named.
import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as cg from "@trustmybot/code-graph";
import * as mcp from "@trustmybot/code-graph/mcp";
import { checkAnswers, fieldsLacking, QUESTIONS, type Sample } from "../../../../src/engine/graph/answers.ts";
import { makeCodeGraphSample } from "../../../../src/engine/graph/check-copy.ts";

setDefaultTimeout(30_000);

let root: string;
let db: Database;
let sample: Sample;
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), "tmb-answers-"));
  const repoDir = path.join(root, "sample");
  makeCodeGraphSample(repoDir);
  db = cg.openGraphDb(repoDir, null, { program: "tmb" });
  sample = { cg, mcp, db, repoDir, stateDir: path.join(root, "state") };
});
afterAll(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

/** `value` with no field `name` at any depth. */
function without(value: unknown, name: string): unknown {
  if (Array.isArray(value)) return value.map((item) => without(item, name));
  if (value instanceof Map) return new Map([...value].map(([key, item]) => [key, without(item, name)]));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => (key === name ? [] : [[key, without(item, name)]])));
}

/** The sample's code-graph, but what `name` answers goes through `change`. */
function answering(name: string, change: (answer: unknown) => unknown): Sample {
  const changed = (answer: unknown) => (answer instanceof Promise ? answer.then(change) : change(answer));
  if (name in cg) {
    const real: unknown = cg[name as keyof typeof cg];
    return { ...sample, cg: { ...cg, [name]: typeof real === "function" ? (...given: unknown[]) => changed(real(...given)) : change(real) } };
  }
  class GraphSession extends mcp.GraphSession {
    override listTools() {
      const tools = super.listTools();
      return name === "listTools" ? (change(tools) as typeof tools) : tools;
    }
    override async call(...given: Parameters<mcp.GraphSession["call"]>) {
      const result = await super.call(...given);
      const [first] = result.content;
      if (given[0] !== name || first?.type !== "text") return result;
      return { ...result, content: [{ ...first, text: JSON.stringify(change(JSON.parse(first.text))) }] };
    }
  }
  return { ...sample, mcp: { ...mcp, GraphSession } };
}

const refusal = (of: Sample): Promise<string> => checkAnswers(of).then(() => "passed", (error: Error) => error.message);

const shown = (field: string): string => field.replaceAll("[]", "").replace(/^\./, "").replace("?", "");

test("the code-graph package.json names answers with every field tmb reads", async () => {
  expect(await refusal(sample)).toBe("passed");
});

test("a code-graph that answers the former field names passes, since tmb reads those too", async () => {
  const FORMER: Readonly<Record<string, string>> = { codeType: "lane", symbols: "placements", possibleCallers: "mayCallers", possibleCallees: "mayCallees" };
  const inFormerNames = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(inFormerNames);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [FORMER[key] ?? key, inFormerNames(item)]));
  };
  const asked = ["find", "listAreas", "lookupSymbol", "symbolCard", "upsertArea"] as const;
  const older = { ...sample, cg: { ...cg, ...Object.fromEntries(asked.map((name) => [name, answering(name, inFormerNames).cg[name]])) } };
  expect(older.cg.listAreas(db)[0]).not.toHaveProperty("symbols");
  expect(await refusal(older)).toBe("passed");
});

describe("an answer that lacks a field is refused, with the function and the field named", () => {
  test.each(QUESTIONS.flatMap(({ name, fields }) => fields.map((field) => [name, shown(field)] as const)))("%s, %s", async (name, field) => {
    const said = await refusal(answering(name, (answer) => without(answer, field.split(".").at(-1)!)));
    const [, lacking] = new RegExp(`^its ${name} answers lack (.+), which tmb reads$`).exec(said) ?? [];
    expect(lacking?.split(", "), said).toContain(field);
  });
});

test("an area that does not keep the symbols it is given is refused", async () => {
  const dropping = answering("upsertArea", (answer) => ("area" in (answer as object) ? { area: { ...(answer as { area: object }).area, symbols: [] } } : answer));
  expect(await refusal(dropping)).toBe("its upsertArea answers lack area.symbols.path, area.symbols.qualifiedName, area.symbols.present, which tmb reads");
});

test("a function that fails is named, and the error keeps its code", async () => {
  const failing = answering("listAreas", () => {
    throw Object.assign(new Error("disk I/O error"), { code: "SQLITE_IOERR_READ" });
  });
  const error = await checkAnswers(failing).catch((thrown: unknown) => thrown);
  expect(error).toMatchObject({ message: "its listAreas fails: disk I/O error", code: "SQLITE_IOERR_READ" });
});

describe("the fields an answer lacks", () => {
  test.each<[string, unknown, string[], string[]]>([
    ["none, when a field is null", { a: null }, ["a"], []],
    ["a missing parent once, not each field below it", {}, ["a.b", "a.c"], ["a"]],
    ["one that only some items have", [{ a: 1 }, {}], ["[].a"], ["a"]],
    ["none, when only some items need it", [{ a: 1 }, {}], ["[].a?"], []],
    ["one no item has", [{}, {}], ["[].a?"], ["a"]],
    ["none, when an item with no value has no fields", [{ a: { b: 1 } }, { a: null }], ["[].a.b"], []],
    ["those of an empty list", { a: [] }, ["a[].b"], ["a.b"]],
    ["a list that is none", { a: {} }, ["a[].b"], ["a"]],
    ["an answer that is no list", {}, ["[].a"], ["a list"]],
    ["all of an answer that is null", null, ["a", "b"], ["a", "b"]],
  ])("%s", (_, answer, fields, expected) => {
    expect(fieldsLacking(answer, fields)).toEqual(expected);
  });
});

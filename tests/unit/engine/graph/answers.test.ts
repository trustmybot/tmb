// The fields tmb reads of code-graph's answers: the code-graph package.json names gives them all, and one
// whose answer lacks any of them is refused with the function and the field named.
import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as cg from "@trustmybot/code-graph";
import * as mcp from "@trustmybot/code-graph/mcp";
import { checkAnswers, fieldsLacking, type MayBeEmpty, QUESTIONS, type Sample } from "../../../../src/engine/graph/answers.ts";
import { makeCodeGraphSample } from "../../../../src/engine/graph/check-copy.ts";
import { FORMER_FIELD_NAMES } from "../../../lib/former-field-names.ts";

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

/** `value` with no field `name` at any depth, nor the same field under its former name. */
function without(value: unknown, name: string): unknown {
  if (Array.isArray(value)) return value.map((item) => without(item, name));
  if (value instanceof Map) return new Map([...value].map(([key, item]) => [key, without(item, name)]));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => (key === name || key === FORMER_FIELD_NAMES[name] ? [] : [[key, without(item, name)]])));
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

const shown = (field: string): string => field.replaceAll("[]", "").replace(/^\./, "").replace(/[?!]+$/, "");

test("the code-graph package.json names answers with every field tmb reads", async () => {
  expect(await refusal(sample)).toBe("passed");
});

test("the code-graph package.json names has an answer to every question, those that may be empty included", async () => {
  for (const { name, ask, fields } of QUESTIONS) expect([name, fieldsLacking(await ask(sample), fields)]).toEqual([name, []]);
});

describe("a code-graph that supports more", () => {
  type Named = ReturnType<typeof cg.languageNamed>;
  const withTool = (change: (tool: object) => object | undefined) => (answer: unknown) => ({ ...(answer as Named), tool: change((answer as Named)!.tool!) });

  const answeringGo = (change: (answer: unknown) => unknown): Sample => ({
    ...sample,
    cg: { ...cg, languageNamed: (name: string) => (name === "go" ? change(cg.languageNamed(name)) as Named : cg.languageNamed(name)) },
  });

  test.each<[string, string, (answer: unknown) => unknown]>([
    ["reads the file", "notReadNote", () => ({})],
    ["names no such language", "languageNamed", () => null],
    ["needs no tool for a language", "languageNamed", (answer) => without(answer, "tool")],
    ["takes a program where it took a library, and the reverse", "languageNamed", withTool((tool) => {
      const { copy } = tool as { copy: { what: string } };
      return { ...tool, copy: "library" in copy ? { what: copy.what, program: "tsc", programInstalls: true } : { what: copy.what, library: "go-types" } };
    })],
    ["lists no tool", "toolRows", () => []],
    ["has a language with no tool", "toolRows", () => [{ language: "markdown", tool: null, whose: null, version: null, path: null }]],
    ["offers no tool", "missingTools", () => ({ offers: [], notes: [] })],
  ])("passes when it %s: %s", async (_, name, change) => {
    expect(await refusal(answering(name, change))).toBe("passed");
  });

  test.each<[string, (answer: unknown) => unknown]>([
    ["names no go language", () => null],
    ["leaves out go's tool", (answer) => without(answer, "tool")],
  ])("passes when languageNamed for go %s", async (_, change) => {
    expect(await refusal(answeringGo(change))).toBe("passed");
  });

  test.each<[string, (answer: unknown) => unknown]>([
    ["answers null for go's tool", withTool(() => null as unknown as undefined)],
    ["leaves out go's tool.copy", withTool((tool) => without(tool, "copy") as object)],
    ["answers null for go's tool.copy", withTool((tool) => ({ ...tool, copy: null }))],
  ])("is refused when languageNamed for go %s", async (_, change) => {
    expect(await refusal(answeringGo(change))).toMatch(/^its languageNamed answers lack .+, which tmb reads$/);
  });

  test.each<[string, string, (answer: unknown) => unknown, string]>([
    ["leaves out a list tmb walks", "missingTools", () => ({ notes: [] }), "offers"],
    ["answers null for toolRows", "toolRows", () => null, "a list"],
    ["puts null in toolRows", "toolRows", () => [null], "language"],
    ["answers null for toolRows.language", "toolRows", () => [{ language: null, tool: null, whose: null, version: null, path: null }], "language"],
    ["answers null for missingTools", "missingTools", () => null, "notes"],
    ["answers null for missingTools.offers", "missingTools", () => ({ offers: null, notes: [] }), "offers"],
    ["answers null for missingTools.notes", "missingTools", () => ({ offers: [], notes: null }), "notes"],
    ["puts null in missingTools.notes", "missingTools", () => ({ offers: [], notes: [null] }), "notes"],
    ["puts null in missingTools.offers", "missingTools", () => ({ offers: [null], notes: [] }), "offers.tool"],
    ["answers null for missingTools.offers.tool", "missingTools", (answer) => ({ ...(answer as { offers: object[]; notes: string[] }), offers: (answer as { offers: object[] }).offers.map((offer) => ({ ...offer, tool: null })) }), "offers.tool"],
    ["answers null for missingTools.offers.languages", "missingTools", (answer) => ({ ...(answer as { offers: object[]; notes: string[] }), offers: (answer as { offers: object[] }).offers.map((offer) => ({ ...offer, languages: null })) }), "offers.languages"],
    ["answers null for missingTools.offers.copy", "missingTools", (answer) => ({ ...(answer as { offers: object[]; notes: string[] }), offers: (answer as { offers: object[] }).offers.map((offer) => ({ ...offer, copy: null })) }), "offers.copy"],
    ["answers null for missingTools.offers.why", "missingTools", (answer) => ({ ...(answer as { offers: object[]; notes: string[] }), offers: (answer as { offers: object[] }).offers.map((offer) => ({ ...offer, why: null })) }), "offers.why"],
    ["answers null for notReadNote", "notReadNote", () => null, "unreadFile"],
    ["answers null for notReadNote.unreadFile", "notReadNote", () => ({ unreadFile: null }), "unreadFile.language"],
    ["answers null for languageNamed.tool", "languageNamed", withTool(() => null as unknown as undefined), "tool.name"],
    ["leaves out languageNamed.tool.copy", "languageNamed", withTool((tool) => without(tool, "copy") as object), "tool.copy"],
    ["answers null for languageNamed.tool.copy", "languageNamed", withTool((tool) => ({ ...tool, copy: null })), "tool.copy.what"],
  ])("is refused when it %s: %s", async (_, name, change, field) => {
    const said = await refusal(answering(name, change));
    const [, lacking] = new RegExp(`^its ${name} answers lack (.+), which tmb reads$`).exec(said) ?? [];
    expect(lacking?.split(", "), said).toContain(field);
  });
});

describe("an empty answer to a question that must have one is refused", () => {
  test.each<[string, (answer: unknown) => unknown, string]>([
    ["listAreas", () => [], "id"],
    ["listConcepts", () => [], "id"],
    ["listDatabases", () => [], "name"],
    ["languageCounts", () => [], "language"],
    ["find", () => [], "kind"],
    ["lookupSymbol", () => ({ cards: [] }), "cards.symbol"],
    ["symbolsInFile", (answer) => ((answer as unknown[]).length > 0 ? [] : answer), "id"],
    ["databaseDiagram", () => ({ tables: [], links: [] }), "tables.name"],
    ["layerRow", () => null, "commit_sha"],
    ["layerNoteParts", () => null, "a list"],
    ["mainAreasOfPaths", () => [], "area"],
    ["getDatabase", () => null, "database"],
  ])("%s", async (name, change, field) => {
    const said = await refusal(answering(name, change));
    expect(said).toMatch(new RegExp(`^its ${name} (answers lack ${field.replace(".", "\\.")}\\b|fails: )`));
  });

  test("parseAnchor, whose answer the concept needs", async () => {
    expect(await refusal(answering("parseAnchor", () => ({})))).toMatch(/^its upsertConcept /);
  });
});

test("a code-graph that answers null for machinePlaces.stateDir passes, since tmb puts its own there", async () => {
  expect(await refusal(answering("machinePlaces", (answer) => ({ ...(answer as object), stateDir: null })))).toBe("passed");
});

describe("a code-graph the concept tools would break on is refused", () => {
  const withoutId = (answer: unknown) => without(answer, "id");
  test.each(["upsertConcept", "getConcept"])("%s without a concept's id", async (name) => {
    expect(await refusal(answering(name, withoutId))).toMatch(new RegExp(`^its ${name} answers lack (concept\\.)?id, which tmb reads$`));
  });

  const onGapsPage = (change: (page: object) => object) => answering("conceptPage", (page) => ("files" in (page as object) ? change(page as object) : page));
  test.each<[string, (page: object) => object, string]>([
    ["no files", (page) => without(page, "files") as object, "files"],
    ["null for files", (page) => ({ ...page, files: null }), "files"],
    ["a null file", (page) => ({ ...page, files: [null] }), "files"],
    ["no limit", (page) => without(page, "limit") as object, "limit"],
    ["null for limit", (page) => ({ ...page, limit: null }), "limit"],
    ["none of the sample's files", (page) => ({ ...without(page, "nextOffset") as object, files: [] }), "nextOffset"],
    ["no nextOffset", (page) => without(page, "nextOffset") as object, "nextOffset"],
  ])("a page of the files no concept anchors with %s", async (_, change, field) => {
    expect(await refusal(onGapsPage(change))).toBe(`its conceptPage answers lack ${field}, which tmb reads`);
  });

  test("the sample has files no concept anchors, so the question has something to answer", () => {
    const { ask } = QUESTIONS.find(({ fields }) => fields.includes("files[]!"))!;
    expect((ask(sample) as { files: string[] }).files).toContain("src/said.ts");
  });
});

test("a code-graph that answers the former field names passes, since tmb reads those too", async () => {
  const inFormerNames = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(inFormerNames);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [FORMER_FIELD_NAMES[key] ?? key, inFormerNames(item)]));
  };
  const asked = ["find", "listAreas", "lookupSymbol", "symbolCard", "upsertArea"] as const;
  const older = { ...sample, cg: { ...cg, ...Object.fromEntries(asked.map((name) => [name, answering(name, inFormerNames).cg[name]])) } };
  expect(older.cg.listAreas(db)[0]).not.toHaveProperty("symbols");
  expect(await refusal(older)).toBe("passed");
});

describe("an answer that lacks a field is refused, with the function and the field named", () => {
  // Their answers hold no named field; an empty one is refused above.
  const PLAIN = new Set(["getDatabase", "layerNoteParts", "mainAreasOfPaths"]);
  test.each(QUESTIONS.filter(({ name }) => !PLAIN.has(name)).flatMap(({ name, fields }) => fields.map((field) => [name, shown(field)] as const)))("%s, %s", async (name, field) => {
    const said = await refusal(answering(name, (answer) => without(answer, field.split(".").at(-1)!)));
    const [, lacking] = new RegExp(`^its ${name} answers lack (.+), which tmb reads$`).exec(said) ?? [];
    expect(lacking?.split(", "), said).toContain(field);
  });
});

test("an area that does not keep the symbols it is given is refused", async () => {
  const dropping = answering("upsertArea", (answer) => ("area" in (answer as object) ? { area: { ...(answer as { area: object }).area, symbols: [], [FORMER_FIELD_NAMES.symbols!]: [] } } : answer));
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
    ["a marked field that is null", { a: null }, ["a!"], ["a"]],
    ["a marked list that holds null", { a: [null] }, ["a[]!"], ["a"]],
    ["a marked list that holds null beside a real item", { a: ["x", null] }, ["a[]!"], ["a"]],
    ["none, when a marked list is empty", { a: [] }, ["a[]!"], []],
    ["a marked optional field that is null", [{ a: null }, {}], ["[].a?!"], ["a"]],
    ["none, when a marked optional field is present on some items", [{ a: "x" }, {}], ["[].a?!"], []],
    ["a missing parent once, not each field below it", {}, ["a.b", "a.c"], ["a"]],
    ["one that only some items have", [{ a: 1 }, {}], ["[].a"], ["a"]],
    ["none, when only some items need it", [{ a: 1 }, {}], ["[].a?"], []],
    ["one no item has", [{}, {}], ["[].a?"], ["a"]],
    ["none, when an item with no value has no fields", [{ a: { b: 1 } }, { a: null }], ["[].a.b"], []],
    ["a field below an object that is null on one item", { a: null }, ["a.b"], ["a.b"]],
    ["a field below an object that is null on every item", [{ a: null }, { a: null }], ["[].a.b"], ["a.b"]],
    ["those of an empty list", { a: [] }, ["a[].b"], ["a.b"]],
    ["a list that is none", { a: {} }, ["a[].b"], ["a"]],
    ["an answer that is no list", {}, ["[].a"], ["a list"]],
    ["all of an answer that is null", null, ["a", "b"], ["a", "b"]],
  ])("%s", (_, answer, fields, expected) => {
    expect(fieldsLacking(answer, fields)).toEqual(expected);
  });

  test.each<[string, unknown, string[], MayBeEmpty, string[]]>([
    ["none of an answer that is null, when answer may be empty", null, ["a", "b.c"], { answer: true }, []],
    ["all of an answer that is null, when only a part may be empty", null, ["a.b"], { omitted: ["a"] }, ["a"]],
    ["none of an empty list that is marked", { a: [] }, ["a[].c"], { lists: ["a[]"] }, []],
    ["a marked list that is null", { a: null }, ["a[].c"], { lists: ["a[]"] }, ["a"]],
    ["a marked list that holds null", { a: [null] }, ["a[].c"], { lists: ["a[]"] }, ["a.c"]],
    ["a marked list that holds null beside a real item", { a: [{ c: 1 }, null] }, ["a[].c"], { lists: ["a[]"] }, ["a.c"]],
    ["none below a marked part left out", {}, ["a.b"], { omitted: ["a"] }, []],
    ["a marked part that is null", { a: null }, ["a.b"], { omitted: ["a"] }, ["a.b"]],
    ["none, when a marked part is null on some items only", [{ a: { b: 1 } }, { a: null }], ["[].a.b"], { omitted: ["a"] }, []],
    ["a marked part that is null on every item", [{ a: null }, { a: null }], ["[].a.b"], { omitted: ["a"] }, ["a.b"]],
    ["a marked part that is null on every item that has it", [{ a: null }, {}], ["[].a.b"], { omitted: ["a"] }, ["a.b"]],
    ["an unmarked part left out below a marked one", { a: {} }, ["a.b.c"], { omitted: ["a"] }, ["a.b"]],
    ["a list left out", {}, ["a[].b"], { lists: ["a[]"] }, ["a"]],
    ["one of its own, left out", {}, ["a"], { omitted: ["a"] }, ["a"]],
    ["one that an item there lacks", { a: [{ b: 1 }, {}] }, ["a[].b"], { lists: ["a[]"] }, ["a.b"]],
    ["those of an answer that is no object", "text", ["a.b"], { omitted: ["a"] }, ["a"]],
  ])("where it may be empty: %s", (_, answer, fields, mayBeEmpty, expected) => {
    expect(fieldsLacking(answer, fields, mayBeEmpty)).toEqual(expected);
  });
});

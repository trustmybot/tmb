// The concept tools read no field of code-graph's answers that the check of a new code-graph does not ask for
// (src/engine/graph/answers.ts): each tool runs on answers that record the fields read of them. A field read
// only of a copy (`{ ...concept }.kind`) is not seen, nor is one on a path no call below takes.
import { afterAll, beforeAll, describe, expect, mock, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Question, QUESTIONS, type Sample } from "../../../../../src/engine/graph/answers.ts";
import * as graph from "../../../../../src/engine/graph/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import type { Store } from "../../../../../src/engine/record/index.ts";
import { runTool } from "../../../../../src/engine/tools/handlers/index.ts";
import { buildFirstGraph } from "../../../../lib/first-graph.ts";
import { git } from "../../../../lib/git.ts";
import { gitRepo, OWN_IDENTITY } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const GRAPH_FILE = Bun.resolveSync("../../../../../src/engine/graph/index.ts", import.meta.dir);
const real = { ...graph };

/** Which answer a call gives: conceptPage's page of files, of names and of concepts hold different fields. */
function answerOf(name: string, given: readonly unknown[]): string {
  if (name !== "conceptPage") return name;
  const { gaps, namesOnly } = (given[2] ?? {}) as { gaps?: string; namesOnly?: boolean };
  return `${name} of ${gaps ?? (namesOnly === true ? "names" : "concepts")}`;
}

/** `value`, each field read of it at any depth given to `read` by its path. A copy of the whole object is no read of its fields. */
function recorded(value: unknown, at: string, read: (field: string) => void): unknown {
  if (Array.isArray(value)) return value.map((item) => recorded(item, at, read));
  if (typeof value !== "object" || value === null) return value;
  const copied = new Set<string | symbol>();
  const noted = (key: string | symbol) => {
    // An await asks every object for `then`.
    if (typeof key === "string" && key !== "then") read(`${at}.${key}`);
  };
  return new Proxy(value, {
    // A spread asks for each field's descriptor just before its value.
    getOwnPropertyDescriptor: (target, key) => {
      copied.add(key);
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
    has: (target, key) => {
      noted(key);
      return Reflect.has(target, key);
    },
    get: (target, key) => {
      if (!copied.delete(key)) noted(key);
      return recorded(Reflect.get(target, key), `${at}.${String(key)}`, read);
    },
  });
}

/** The fields `questions` ask for, each after the answer it is of. */
function asked(questions: readonly Question[]): string[] {
  return questions.flatMap(({ name, ask, fields }) => {
    let answer = name;
    const conceptPage = (...given: unknown[]) => {
      answer = answerOf(name, given);
      return {};
    };
    if (name === "conceptPage") ask({ cg: { ...real, conceptPage } } as unknown as Sample);
    return fields.map((field) => `${answer}.${field.replaceAll("[]", "").replace(/[?!]+$/, "")}`);
  });
}

const notAsked = (reads: Iterable<string>, questions: readonly Question[]): string[] => {
  const fields = asked(questions);
  return [...reads].filter((read) => !fields.some((field) => field === read || field.startsWith(`${read}.`))).sort();
};

const reads = new Set<string>();
let project: string;
let store: Store;

beforeAll(async () => {
  const recording = Object.entries(real).flatMap(([name, value]) => {
    if (!/concept/i.test(name) || typeof value !== "function") return [];
    const run = value as (...given: unknown[]) => unknown;
    return [[name, (...given: unknown[]) => recorded(run(...given), answerOf(name, given), (field) => reads.add(field))]];
  });
  mock.module(GRAPH_FILE, () => ({ ...real, ...Object.fromEntries(recording) }));

  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-concept-fields-")));
  const files = { ".gitignore": ".tmb/\n.code-graph/\n", "src/retry.ts": "export function nextTry() { return 1; }\n", "src/pay.ts": "export function pay() { return 1; }\n", "lib/card.ts": "export function card() { return 1; }\n", "docs/retry.md": "# Retry\n" };
  gitRepo(project, files, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, { kind: "human" }, "base_branch", "main");
  await buildFirstGraph(project, store);

  const call = (tool: string, input: Record<string, unknown>) => runTool(tool, store, { kind: "agent", role: "planner", host: "host-a" }, input, { projectDir: project });
  const list = (input: Record<string, unknown>) => call("code_graph_concept_list", input);
  const retry = { name: "Card retry", kind: "rule", body: "A declined card is tried again.", anchors: ["src/retry.ts#nextTry"] };
  await call("code_graph_area_set", { name: "lib", purpose: "The cards.", include: ["lib"] });
  await call("code_graph_concept_set", { ...retry, design_page: "docs/retry.md" });
  await call("code_graph_concept_set", retry);
  for (const input of [{}, { name: retry.name }, { names_only: true }, { gaps: "files" }]) await list(input);
  expect(await list({ gaps: "files", skip_areas: ["lib"] })).toMatchObject({ files: expect.arrayContaining(["src/pay.ts"]) });
  git(project, "rm", "-q", "docs/retry.md");
  git(project, "commit", "-q", "-m", "drop the page");
  await expect(call("code_graph_concept_set", { ...retry, anchors: ["src/ghost.ts"], design_page: "docs/retry.md" })).rejects.toThrow("src/ghost.ts");
  expect(await call("code_graph_concept_set", retry)).toHaveProperty("designPageDropped");
  await call("code_graph_concept_remove", { name: retry.name });
  await expect(call("code_graph_concept_remove", { name: retry.name })).rejects.toThrow("no concept");
});

afterAll(() => {
  mock.module(GRAPH_FILE, () => real);
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("the check asks for every field the concept tools read", () => {
  expect(notAsked(reads, QUESTIONS)).toEqual([]);
});

describe("a field the concept tools read is named when the check does not ask for it", () => {
  test.each<[string, string[]]>([
    ["id", ["getConcept.id", "upsertConcept.concept.id"]],
    ["files[]!", ["conceptPage of files.files"]],
    ["limit!", ["conceptPage of files.limit"]],
    ["nextOffset!", ["conceptPage of files.nextOffset"]],
    ["reason!", ["removeConcept.reason"]],
  ])("%s", (left, expected) => {
    const fewer = QUESTIONS.map((question) => ({ ...question, fields: question.fields.filter((field) => field !== left && !field.endsWith(`.${left}`)) }));
    expect(notAsked(reads, fewer)).toEqual(expected);
  });
});

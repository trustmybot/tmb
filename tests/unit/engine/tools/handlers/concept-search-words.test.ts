// A concept's search words and questions: code_graph_concept_set takes them as inputs of their own, a rewrite
// keeps them, and its body is answered without them; and code_graph_concept_remove.
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listConcepts, openGraphDb } from "../../../../../src/engine/graph/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { HandlerError } from "../../../../../src/engine/tools/errors.ts";
import { type ConceptAnswer, OPERATIONS, runTool } from "../../../../../src/engine/tools/handlers/index.ts";
import { gitRepo, OWN_IDENTITY } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const RETRY = { name: "Card retry", kind: "rule", body: "A declined card is tried again.", anchors: ["src/retry.ts#nextTry"] };
const WORDS = { asked_as: "payment failed, give up", questions: ["What happens when the bank says no?", "Why was my order cancelled?"] };
const KEPT = "payment failed, give up, What happens when the bank says no, Why was my order cancelled?";
const wordsOf = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(" ");

let project: string;
let store: Store;
const call = (tool: string, input: Record<string, unknown>, actor: Actor = PLANNER) => runTool(tool, store, actor, input, { projectDir: project });
const set = async (input: object) => ((await call("code_graph_concept_set", { ...input })) as { concept: ConceptAnswer }).concept;
const listed = async (input: Record<string, unknown> = {}) => ((await call("code_graph_concept_list", input)) as { concepts: ConceptAnswer[] }).concepts;

async function refusal(run: () => Promise<unknown>): Promise<HandlerError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

beforeAll(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-concept-words-")));
  gitRepo(project, { ".gitignore": ".tmb/\n.code-graph/\n", "src/retry.ts": "export function nextTry() { return 1; }\n" }, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
});

beforeEach(async () => {
  for (const { name } of await listed()) await call("code_graph_concept_remove", { name });
});

afterAll(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("code_graph_concept_set's asked_as and questions", () => {
  test("are answered and listed apart from the body, and stored as its last sentence", async () => {
    expect(await set({ ...RETRY, ...WORDS })).toMatchObject({ body: RETRY.body, askedAs: KEPT });
    for (const input of [{}, { name: RETRY.name }]) expect(await listed(input)).toMatchObject([{ body: RETRY.body, askedAs: KEPT }]);
    const db = openGraphDb(project);
    try {
      expect(listConcepts(db)[0]!.body).toBe(`${RETRY.body}\n\nAlso asked as: ${KEPT}`);
    } finally {
      db.close();
    }
  });

  test("are kept by a rewrite without them, by name or id, and replaced by one with them", async () => {
    expect(await set(RETRY)).toMatchObject({ body: RETRY.body, askedAs: "" });
    const { id } = await set({ ...RETRY, ...WORDS });
    expect(await set({ ...RETRY, body: "Tried twice." })).toMatchObject({ body: "Tried twice.", askedAs: KEPT });
    const again = await set({ ...RETRY, asked_as: "bounced", questions: ["Will you charge me again?"] });
    expect(again).toMatchObject({ id, askedAs: "bounced, Will you charge me again?" });
  });

  test("with sentence ends inside them are read back as one sentence", async () => {
    const { askedAs, body } = await set({ ...RETRY, asked_as: 'declined. "bounced!" money back,', questions: ["No money? What now?"] });
    expect({ askedAs, body }).toEqual({ askedAs: 'declined, "bounced", money back, No money, What now?', body: RETRY.body });
  });

  test("are refused one without the other, or over their limits with the count, and nothing is written", async () => {
    const message = async (input: object) => (await refusal(() => set({ ...RETRY, ...input }))).message;
    for (const input of [{ asked_as: WORDS.asked_as }, { questions: WORDS.questions }]) expect(await message(input)).toContain("asked_as and questions go together");
    expect(await message({ ...WORDS, asked_as: wordsOf(26) })).toContain("asked_as has 26 words, and at most 25 are taken");
    expect(await message({ ...WORDS, questions: ["Why?", wordsOf(16)] })).toContain("questions[1] has 16 words, and at most 15 are taken");
    expect(await message({ ...WORDS, questions: ["a?", "b?", "c?"] })).toContain("at most 2");
    expect(await listed()).toEqual([]);
    expect((await set({ ...RETRY, asked_as: wordsOf(25), questions: [wordsOf(15), wordsOf(15)] })).askedAs).not.toBe("");
  });

  test("are where a body with the mark in it is sent", async () => {
    expect((await refusal(() => set({ ...RETRY, body: "Tried again. Also asked as: bounced" }))).message).toContain("give those words in asked_as and questions");
    expect((await refusal(() => set({ ...RETRY, ...WORDS, asked_as: "Also asked as: bounced" }))).message).toContain('without "Also asked as:"');
  });
});

describe("code_graph_concept_remove", () => {
  test("removes a concept by name or id and answers its name", async () => {
    await set(RETRY);
    expect(await call("code_graph_concept_remove", { name: ` ${RETRY.name} ` })).toMatchObject({ removed: RETRY.name });
    const { id } = await set(RETRY);
    expect(await call("code_graph_concept_remove", { name: id })).toMatchObject({ removed: RETRY.name });
    expect(await listed()).toEqual([]);
  });

  test("a name no concept has is not found", async () => {
    expect((await refusal(() => call("code_graph_concept_remove", { name: "Ghost" }))).code).toBe("not_found");
  });

  test("takes the area tool's permission, which a worker lacks", async () => {
    expect(OPERATIONS.code_graph_concept_remove.permission).toBe(OPERATIONS.code_graph_area_remove.permission);
    await set(RETRY);
    expect((await refusal(() => call("code_graph_concept_remove", { name: RETRY.name }, WORKER))).message).toContain("code_graph.write");
    expect(await listed()).toHaveLength(1);
  });
});

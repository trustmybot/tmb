// A concept's search words and questions: code_graph_concept_set takes them as inputs of their own, a rewrite
// keeps them, and its body is answered without them; its design page and its name; and code_graph_concept_remove.
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listConcepts, openGraphDb } from "../../../../../src/engine/graph/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { HandlerError } from "../../../../../src/engine/tools/errors.ts";
import { type ConceptAnswer, OPERATIONS, runTool } from "../../../../../src/engine/tools/handlers/index.ts";
import { ToolSession } from "../../../../../src/engine/tools/server.ts";
import { buildFirstGraph } from "../../../../lib/first-graph.ts";
import { git } from "../../../../lib/git.ts";
import { gitRepo, OWN_IDENTITY } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const RETRY = { name: "Card retry", kind: "rule", body: "A declined card is tried again.", anchors: ["src/retry.ts#nextTry"] };
const WORDS = { search_terms: "payment failed, give up", questions: ["What happens when the bank says no?", "Why was my order cancelled?"] };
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

beforeAll(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-concept-words-")));
  gitRepo(project, { ".gitignore": ".tmb/\n.code-graph/\n", "src/retry.ts": "export function nextTry() { return 1; }\n", "docs/retry.md": "# Retry\n" }, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  await buildFirstGraph(project, store);
});

beforeEach(async () => {
  for (const { name } of await listed()) await call("code_graph_concept_remove", { name });
});

afterAll(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("code_graph_concept_set's search_terms and questions", () => {
  test("are answered and listed apart from the body, and stored as its last sentence", async () => {
    expect(await set({ ...RETRY, ...WORDS })).toMatchObject({ body: RETRY.body, searchTerms: KEPT });
    for (const input of [{}, { name: RETRY.name }]) expect(await listed(input)).toMatchObject([{ body: RETRY.body, searchTerms: KEPT }]);
    const db = openGraphDb(project);
    try {
      expect(listConcepts(db)[0]!.body).toBe(`${RETRY.body}\n\nAlso asked as: ${KEPT}`);
    } finally {
      db.close();
    }
  });

  test("are kept by a rewrite without them, by name or id, and replaced by one with them", async () => {
    expect(await set(RETRY)).toMatchObject({ body: RETRY.body, searchTerms: "" });
    const { id } = await set({ ...RETRY, ...WORDS });
    expect(await set({ ...RETRY, body: "Tried twice." })).toMatchObject({ body: "Tried twice.", searchTerms: KEPT });
    const again = await set({ ...RETRY, search_terms: "bounced", questions: ["Will you charge me again?"] });
    expect(again).toMatchObject({ id, searchTerms: "bounced, Will you charge me again?" });
  });

  test("with sentence ends inside them are read back as one sentence", async () => {
    const { searchTerms, body } = await set({ ...RETRY, search_terms: 'declined. "bounced!" money back,', questions: ["No money? What now?"] });
    expect({ searchTerms, body }).toEqual({ searchTerms: 'declined, "bounced", money back, No money, What now?', body: RETRY.body });
  });

  test("are refused one without the other, or over their limits with the count, and nothing is written", async () => {
    const message = async (input: object) => (await refusal(() => set({ ...RETRY, ...input }))).message;
    for (const input of [{ search_terms: WORDS.search_terms }, { questions: WORDS.questions }]) expect(await message(input)).toContain("search_terms and questions go together");
    expect(await message({ ...WORDS, search_terms: wordsOf(26) })).toContain("search_terms has 26 words, and at most 25 are taken");
    expect(await message({ ...WORDS, questions: ["Why?", wordsOf(16)] })).toContain("questions[1] has 16 words, and at most 15 are taken");
    expect(await message({ ...WORDS, questions: ["a?", "b?", "c?"] })).toContain("at most 2");
    expect(await listed()).toEqual([]);
    expect((await set({ ...RETRY, search_terms: wordsOf(25), questions: [wordsOf(15), wordsOf(15)] })).searchTerms).not.toBe("");
  });

  test("are taken from a call that still says asked_as, the words' former name", async () => {
    const session = new ToolSession(project, "host-a");
    try {
      const { search_terms: asked_as, questions } = WORDS;
      const answer = await session.call("code_graph_concept_set", { ...RETRY, asked_as, questions });
      expect(JSON.parse((answer.content[0] as { text: string }).text).concept).toMatchObject({ body: RETRY.body, searchTerms: KEPT });
    } finally {
      session.close();
    }
  });

  test("are where a body with the mark in it is sent", async () => {
    expect((await refusal(() => set({ ...RETRY, body: "Tried again. Also asked as: bounced" }))).message).toContain("give those words in search_terms and questions");
    expect((await refusal(() => set({ ...RETRY, ...WORDS, search_terms: "Also asked as: bounced" }))).message).toContain('without "Also asked as:"');
  });
});

describe("code_graph_concept_set under a name in use", () => {
  test("answers the concept it replaced as the tools answer one, and a first write has no such field", async () => {
    const page = "docs/retry.md";
    const first = await call("code_graph_concept_set", { ...RETRY, ...WORDS, design_page: page });
    expect(first).not.toHaveProperty("replaced");
    const [earlier] = await listed({ name: RETRY.name });
    const second = { ...RETRY, kind: "flow", body: "Tried twice.", anchors: ["src/retry.ts"], search_terms: "bounced", questions: ["Will you charge me again?"], design_page: "" };
    const answer = (await call("code_graph_concept_set", second)) as { concept: ConceptAnswer; replaced: ConceptAnswer };
    expect(answer.replaced).toEqual(earlier!);
    expect(answer.replaced).toMatchObject({ kind: "rule", body: RETRY.body, searchTerms: KEPT, designPage: page, anchors: [{ path: "src/retry.ts", qualifiedName: "nextTry" }] });
    expect(answer.concept).toMatchObject({ kind: "flow", body: "Tried twice.", searchTerms: "bounced, Will you charge me again?", designPage: null });
  });

  test("does not call a concept replaced that is only found by the id given as the name", async () => {
    const { id } = await set(RETRY);
    expect(await call("code_graph_concept_set", { ...RETRY, name: id })).not.toHaveProperty("replaced");
    expect(await listed()).toHaveLength(2);
    await call("code_graph_concept_remove", { name: RETRY.name });
  });
});

describe("code_graph_concept_set's design_page", () => {
  const PAGE = "docs/retry.md";

  test("is kept by a rewrite without it, and cleared by an empty one", async () => {
    await set({ ...RETRY, design_page: PAGE });
    expect(await set({ ...RETRY, body: "Tried twice." })).toMatchObject({ body: "Tried twice.", designPage: PAGE });
    expect(await set({ ...RETRY, design_page: "" })).toMatchObject({ designPage: null });
    expect(await set(RETRY)).toMatchObject({ designPage: null });
  });

  test("when kept and gone from the base branch is dropped, and the answer says so", async () => {
    await set({ ...RETRY, design_page: PAGE });
    git(project, "rm", "-q", PAGE);
    git(project, "commit", "-q", "-m", "drop the page");
    try {
      const badAnchor = await refusal(() => set({ ...RETRY, anchors: ["src/ghost.ts"] }));
      expect(badAnchor.message).toContain("src/ghost.ts");
      expect(badAnchor.message).not.toContain("design page");
      expect((await refusal(() => set({ ...RETRY, design_page: PAGE }))).message).toContain(`there is no file ${PAGE}`);
      expect(await call("code_graph_concept_set", { ...RETRY, body: "Tried twice." })).toMatchObject({
        concept: { body: "Tried twice.", designPage: null },
        designPageDropped: expect.stringContaining(`no file ${PAGE}`),
      });
      expect(await call("code_graph_concept_set", RETRY)).not.toHaveProperty("designPageDropped");
    } finally {
      git(project, "revert", "--no-edit", "HEAD");
    }
  });
});

describe("a concept's name", () => {
  test("is stored without the spaces around it, so a padded one updates, reads and removes the same concept", async () => {
    const padded = ` ${RETRY.name}  `;
    const { id } = await set({ ...RETRY, ...WORDS, name: padded });
    expect(await set({ ...RETRY, name: padded, body: "Tried twice." })).toMatchObject({ id, name: RETRY.name, searchTerms: KEPT });
    expect(await set(RETRY)).toMatchObject({ id });
    expect(await listed()).toHaveLength(1);
    expect(await listed({ name: padded })).toMatchObject([{ id }]);
    expect(await call("code_graph_concept_remove", { name: padded })).toMatchObject({ removed: RETRY.name });
    expect(await listed()).toEqual([]);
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

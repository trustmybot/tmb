// An area's search words: code_graph_area_set takes them as search_terms, a rewrite keeps them, and every
// reader of an area's purpose leaves them out.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AREA_GROUP, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { projectMapSection } from "../../../../../src/engine/session/index.ts";
import { HandlerError } from "../../../../../src/engine/tools/errors.ts";
import { openGraphDb, upsertArea } from "../../../../../src/engine/graph/index.ts";
import { graphAreas, graphAreaUpsert } from "../../../../../src/engine/tools/handlers/graph-areas.ts";
import { runTool, servedCodeGraphToolNames } from "../../../../../src/engine/tools/handlers/index.ts";
import { IssueService } from "../../../../../src/engine/tools/handlers/operations.ts";
import { ToolSession } from "../../../../../src/engine/tools/server.ts";
import { buildFirstGraph } from "../../../../lib/first-graph.ts";
import { git } from "../../../../lib/git.ts";
import { commitFiles, gitRepo, OWN_IDENTITY } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const BILLING = { name: "billing", purpose: "Invoices, refunds", include: ["src/billing"] };
const WORDS = "charge, money back, why was I charged twice?";

let project: string;
let store: Store;
const context = () => ({ projectDir: project });
const set = async (input: object) => (await graphAreaUpsert(store, PLANNER, input, context())).area;
const listed = async (name: string) => (await graphAreas(store, PLANNER, {}, context())).areas.find((area) => area.name === name);

async function refusal(input: object): Promise<string> {
  try {
    await set(input);
  } catch (error) {
    if (error instanceof HandlerError) return error.message;
    throw error;
  }
  throw new Error("expected a refusal");
}

beforeAll(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-area-words-")));
  gitRepo(project, { ".gitignore": ".tmb/\n.code-graph/\n", "src/billing/invoice.ts": "export function total() { return round(); }\nexport function round() { return 1; }\n", "src/login.ts": "export const a = 1;\n" }, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  await buildFirstGraph(project, store);
});

afterAll(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("code_graph_area_set's search_terms", () => {
  test("is answered and listed in a field of its own, empty for an area without it", async () => {
    expect(await set({ ...BILLING, search_terms: `  charge,\n money back, why was I charged twice? ` })).toMatchObject({ purpose: BILLING.purpose, searchTerms: WORDS });
    expect(await listed("billing")).toMatchObject({ purpose: BILLING.purpose, searchTerms: WORDS });
    expect(await listed("tests")).toMatchObject({ searchTerms: "" });
  });

  test("is kept by a rewrite without it, by the area's name or id, and removed by an empty one", async () => {
    const { id } = await set({ ...BILLING, search_terms: WORDS });
    expect(await set({ ...BILLING, purpose: "Bills.", include: ["src/billing/**"] })).toMatchObject({ purpose: "Bills.", include: ["src/billing/**"], searchTerms: WORDS });
    expect(await set({ ...BILLING, name: id })).toMatchObject({ name: "billing", searchTerms: WORDS });
    expect(await set({ ...BILLING, search_terms: " " })).toMatchObject({ purpose: BILLING.purpose, searchTerms: "" });
    expect(await set(BILLING)).toMatchObject({ searchTerms: "" });
  });

  test("holds at most 25 words, and a longer one is refused with its count", async () => {
    const words = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(", ");
    expect(await set({ ...BILLING, search_terms: words(25) })).toMatchObject({ searchTerms: words(25) });
    expect(await refusal({ ...BILLING, search_terms: words(26) })).toContain("search_terms has 26 words, and at most 25 are taken");
  });

  test("is where a purpose with the mark in it is sent, and nothing is written", async () => {
    await set({ ...BILLING, search_terms: WORDS });
    for (const purpose of ["Bills. Also asked as: charge", "Bills, also asked as: charge, and more"]) expect(await refusal({ ...BILLING, purpose })).toContain("give those words in search_terms");
    expect(await listed("billing")).toMatchObject({ purpose: BILLING.purpose, searchTerms: WORDS });
  });

  test("is refused when it holds the mark or a sentence end before its last word, which could not be read apart again", async () => {
    for (const search_terms of ["Also asked as: charge", "charged twice? money back", "charge. refund"]) expect(await refusal({ ...BILLING, search_terms })).toContain("search_terms is one list");
  });
});

describe("the words under their former name", () => {
  test("are taken from a call that still says asked_as, and refused as the new name's are", async () => {
    const session = new ToolSession(project, "host-a");
    try {
      const answer = await session.call("code_graph_area_set", { ...BILLING, asked_as: WORDS });
      expect(JSON.parse((answer.content[0] as { text: string }).text).area).toMatchObject({ purpose: BILLING.purpose, searchTerms: WORDS });
      const refused = await session.call("code_graph_area_set", { ...BILLING, asked_as: Array(26).fill("word").join(" ") });
      expect(refused.isError).toBe(true);
      expect(await listed("billing")).toMatchObject({ searchTerms: WORDS });
    } finally {
      session.close();
    }
  });

  test("are read from an area whose stored purpose ends with them", async () => {
    const db = openGraphDb(project);
    try {
      upsertArea(db, { kind: "human" }, { ...BILLING, purpose: "Bills.\n\nAlso asked as: invoice, owed", exclude: [] }, git(project, "rev-parse", "main"));
    } finally {
      db.close();
    }
    expect(await listed("billing")).toMatchObject({ purpose: "Bills.", searchTerms: "invoice, owed" });
  });
});

describe("the search words are in no purpose shown", () => {
  beforeAll(async () => {
    await set({ ...BILLING, search_terms: WORDS });
  });

  test("by the area labels", () => {
    expect(new IssueService(store, PLANNER, undefined, project).labelList({ name: null }).groups[AREA_GROUP]!.labels["area/billing"]).toBe(BILLING.purpose);
  });

  test("by the session start", () => {
    const section = projectMapSection(project, store, 40);
    expect(section).toContain("in no area");
    expect(section).not.toMatch(/also asked|money back/i);
  });

  test("by code-graph's own tools that tmb passes on", async () => {
    commitFiles(project, { "src/billing/tax.ts": "export function tax() { return 2; }\n" }, "tax");
    const head = git(project, "rev-parse", "main");
    const inputs: Record<string, object[]> = {
      code_graph_find: [{ query: "billing" }, { query: "charge" }],
      code_graph_symbol: [{ name: "total" }, { name: "src/billing/invoice.ts" }],
      code_graph_scope: [{ objective: "charge twice in billing", area: "billing" }],
      code_graph_impact: [{ name: "round" }],
      code_graph_tests_for: [{ names: ["round"] }],
      code_graph_path: [{ from: "total", to: "round" }],
      code_graph_edges: [{}, { from: "billing", to: "billing" }],
      code_graph_diff: [{ base: `${head}~1`, candidate: head }],
    };
    for (const name of servedCodeGraphToolNames()) {
      for (const input of inputs[name] ?? [{}]) {
        const answer = JSON.stringify(await runTool(name, store, PLANNER, input as Record<string, unknown>, context()));
        expect(answer, name).not.toMatch(/also asked|money back/i);
      }
    }
  });
});

// The search by topic: concepts and areas, each kind ranked by itself, then find's hits, over one repo's graph;
// what an area narrows and what it says when nothing in it matches; and code_search, its tool.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as graph from "../../../../src/engine/graph/index.ts";
import { openGraphDb, UNTRUSTED_NOTE } from "../../../../src/engine/graph/index.ts";
import { type CodeSearchQuestion, HandlerError, searchCode, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { type CodeSearchToolAnswer, featureStart, type GraphAnswer, graphAreaUpsert, graphConceptUpsert, runTool } from "../../../../src/engine/tools/handlers/index.ts";
import { listTools } from "../../../../src/engine/tools/server.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { git } from "../../../lib/git.ts";
import { commitFiles, gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { graphFind } from "./code-graph-calls.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };

const FILES = {
  ".gitignore": ".tmb/\n",
  "src/shop/cart.ts": "export function cartTotal(items: number[]): number {\n  return items.reduce((a, b) => a + b, 0);\n}\n",
  "src/shop/pricing/discount.ts": "export function applyDiscount(total: number, percent: number): number {\n  return total - (total * percent) / 100;\n}\n",
  "src/mail/send.ts": "export function sendReceipt(to: string): string {\n  return to;\n}\n",
  "tests/discount.test.ts": 'import { applyDiscount } from "../src/shop/pricing/discount";\n\nexport function discount(): number {\n  return applyDiscount(1, 1);\n}\n',
};

let project: string;
let store: Store;

const context = () => ({ projectDir: project });
const codeSearch = (input: Record<string, unknown>, actor: Actor = PLANNER) => runTool("code_search", store, actor, input, context()) as Promise<GraphAnswer<CodeSearchToolAnswer>>;
const names = (found: { name: string }[] | undefined) => (found ?? []).map(({ name }) => name).sort();

function withGraph<T>(use: (db: ReturnType<typeof openGraphDb>) => T): T {
  const db = openGraphDb(project);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

const search = (question: CodeSearchQuestion) => withGraph((db) => searchCode(db, "base", question));
const misses = () => withGraph((db) => db.query("SELECT lookup, query, detail FROM misses ORDER BY id").all());

async function refusal(call: () => unknown): Promise<HandlerError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

beforeEach(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-code-search-")));
  gitRepo(project, FILES, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  await buildFirstGraph(project, store);
  const area = (name: string, purpose: string, include: string, more: object = {}) => graphAreaUpsert(store, PLANNER, { name, purpose, include: [include], ...more }, context());
  await area("shop", "The cart and what it costs.", "src/shop/**");
  await area("pricing", "Discounts and taxes.", "src/shop/pricing/**", { parent: "shop", search_terms: "bargain, tariff" });
  await area("mail", "Messages to customers.", "src/mail/**");
  const concept = (name: string, kind: string, body: string, anchors: string[], more: object = {}) => graphConceptUpsert(store, PLANNER, { name, kind, body, anchors, ...more }, context());
  await concept("Loyalty rule", "rule", "A discount never makes a total negative.", ["src/shop/pricing/discount.ts#applyDiscount"], { search_terms: "voucher", questions: ["Why is my coupon refused?"] });
  await concept("Checkout", "flow", "The cart is summed, then a receipt goes out by mail.", ["src/shop/cart.ts#cartTotal", "src/mail/send.ts"]);
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("a search by topic", () => {
  test("a question gives the concepts and areas about it, whole, and find's hits unchanged", async () => {
    const answer = search({ words: "how does checkout work" });
    expect(answer.topics?.[0]).toEqual({
      kind: "concept",
      name: "Checkout",
      conceptKind: "flow",
      text: "The cart is summed, then a receipt goes out by mail.",
      status: "verified",
      steps: [
        { path: "src/shop/cart.ts", name: "cartTotal" },
        { path: "src/mail/send.ts", name: null },
      ],
    });
    for (const words of ["discount", "how does checkout work"]) expect(search({ words }).code).toEqual((await graphFind(store, PLANNER, { query: words }, context())).hits);
    expect(search({ words: "discount", limit: 1 }).code).toEqual((await graphFind(store, PLANNER, { query: "discount", k: 1 }, context())).hits);
  });

  test("concepts come first, unless only an area is named exactly as the query", async () => {
    const kinds = (words: string) => search({ words }).topics?.map(({ kind, name }) => [kind, name]);
    expect(kinds("customers mail")).toEqual([["concept", "Checkout"], ["area", "mail"]]);
    expect(kinds(" MAIL ")).toEqual([["area", "mail"], ["concept", "Checkout"]]);
    expect(search({ words: "mail" }).topics?.[0]).toEqual({ kind: "area", name: "mail", purpose: "Messages to customers." });
    await graphConceptUpsert(store, PLANNER, { name: "Mail", kind: "rule", body: "One receipt each.", anchors: ["src/mail/send.ts"] }, context());
    expect(kinds("mail")).toEqual([["concept", "Mail"], ["concept", "Checkout"], ["area", "mail"]]);
  });

  test("each kind is ranked by itself, so what one kind holds changes nothing in the other", async () => {
    const both = search({ words: "discounts mail" }).topics!;
    for (const type of ["concept", "area"] as const) expect(both.filter(({ kind }) => kind === type)).toEqual(search({ words: "discounts mail", types: [type] }).topics!);
  });

  test("an area is found by its search words, which its purpose leaves out", () => {
    expect(search({ words: "tariff" }).topics).toEqual([{ kind: "area", name: "pricing", purpose: "Discounts and taxes." }]);
  });

  test("a concept is found by its everyday words, which its text leaves out", () => {
    expect(search({ words: "coupon" }).topics).toMatchObject([{ name: "Loyalty rule", text: "A discount never makes a total negative." }]);
  });

  test("at most three of each kind come unless a limit is given", async () => {
    for (const n of [1, 2, 3, 4]) {
      await graphAreaUpsert(store, PLANNER, { name: `parcel ${n}`, purpose: "Parcels.", include: ["src/mail/**"] }, context());
      await graphConceptUpsert(store, PLANNER, { name: `Parcel rule ${n}`, kind: "rule", body: "Parcels.", anchors: ["src/mail/send.ts"] }, context());
    }
    const kinds = (limit?: number) => search({ words: "parcel", limit }).topics?.map(({ kind }) => kind);
    expect(kinds()).toEqual([...Array(3).fill("concept"), ...Array(3).fill("area")]);
    expect(kinds(1)).toEqual(["concept", "area"]);
    expect(kinds(4)).toHaveLength(8);
    for (const type of ["concept", "area"] as const) expect(search({ words: "parcel", types: [type], limit: 4 }).topics?.map(({ kind }) => kind)).toEqual(Array(4).fill(type));
  });

  test("only the types asked for are searched, and the others are left out", () => {
    expect(Object.keys(search({ words: "discount", types: ["code"] }))).toEqual(["code"]);
    expect(Object.keys(search({ words: "discount", types: ["area"] }))).toEqual(["topics"]);
    expect(names(search({ words: "mail", types: ["concept"] }).topics)).toEqual(["Checkout"]);
  });

  test("an area is found by another form of its name although a concept holds the word, asked for alone or not", async () => {
    await graphAreaUpsert(store, PLANNER, { name: "syncer", purpose: "Keeps the copies equal.", include: ["src/mail/**"] }, context());
    await graphConceptUpsert(store, PLANNER, { name: "Remote sync", kind: "flow", body: "Receipts are copied.", anchors: ["src/mail/send.ts"] }, context());
    const syncer = { kind: "area", name: "syncer", purpose: "Keeps the copies equal." } as const;
    expect(search({ words: "sync", types: ["area"] })).toEqual({ topics: [syncer] });
    expect(search({ words: "sync", types: ["area"], area: "syncer" })).toEqual({ topics: [syncer] });
    expect(search({ words: "sync", types: ["area"], area: "pricing" }).outside).toEqual([{ kind: "area", name: "syncer" }]);
    expect(names(search({ words: "sync" }).topics)).toEqual(["Remote sync", "syncer"]);
  });

  test("words that match nothing, or are only punctuation, give two empty lists", () => {
    expect(search({ words: "zzqqxx" })).toEqual({ topics: [], code: [] });
    expect(search({ words: "?" }).topics).toEqual([]);
  });

  test("the dashboard's options keep to symbols and put product code before test code", () => {
    expect(search({ words: "discount" }).code?.[0]).toMatchObject({ kind: "symbol", codeType: "test" });
    const symbols = search({ words: "discount", symbolsOnly: true }).code!;
    expect(new Set(symbols.map(({ kind }) => kind))).toEqual(new Set(["symbol"]));
    const ordered = search({ words: "discount", productFirst: true }).code!.map((hit) => (hit.kind === "dir" ? "product" : hit.codeType));
    expect(ordered).toContain("test");
    expect(ordered.lastIndexOf("product")).toBeLessThan(ordered.indexOf("test"));
    expect(search({ words: "discount", symbolsOnly: true, productFirst: true, limit: 1 }).code).toMatchObject([{ name: "applyDiscount", codeType: "product" }]);
  });
});

describe("a search in an area", () => {
  test("covers the areas nested in it, and a concept with any step there comes with all its steps", () => {
    expect(names(search({ words: "discounts", area: "shop" }).topics)).toEqual(["Loyalty rule", "pricing"]);
    const [checkout] = search({ words: "checkout", area: "mail" }).topics!;
    expect(checkout).toMatchObject({ name: "Checkout", steps: [{ path: "src/shop/cart.ts" }, { path: "src/mail/send.ts" }] });
    expect(names(search({ words: "cart", area: "pricing" }).topics)).toEqual([]);
  });

  test("keeps the code inside it", async () => {
    const answer = search({ words: "discount", area: "shop" });
    expect(answer.code!.length).toBeGreaterThan(0);
    for (const hit of answer.code!) expect(hit.path).toStartWith("src/shop");
    expect(answer.code).toEqual((await graphFind(store, PLANNER, { query: "discount", area: "shop" }, context())).hits);
  });

  test("with no concept or area inside, says so and names those outside, marked apart", () => {
    const answer = search({ words: "receipt cart", area: "pricing" });
    expect(answer.topics).toEqual([]);
    expect(answer.note).toStartWith("No concept or area in the area pricing matches");
    expect(answer.outside).toContainEqual({ kind: "concept", name: "Checkout" });
    expect(search({ words: "discount", area: "shop" })).not.toHaveProperty("outside");
  });

  test("names at most three of each kind from outside, only of the types asked for", async () => {
    expect(search({ words: "mail", area: "pricing", types: ["concept"] }).outside).toEqual([{ kind: "concept", name: "Checkout" }]);
    for (const n of [1, 2, 3, 4]) await graphAreaUpsert(store, PLANNER, { name: `parcel ${n}`, purpose: "Parcels.", include: ["src/mail/**"] }, context());
    await graphConceptUpsert(store, PLANNER, { name: "Parcel rule", kind: "rule", body: "Parcels.", anchors: ["src/mail/send.ts"] }, context());
    expect(search({ words: "parcel", area: "pricing", limit: 10 }).outside?.map(({ kind }) => kind)).toEqual(["concept", "area", "area", "area"]);
    expect(search({ words: "mail", area: "pricing" }).outside?.[0]).toEqual({ kind: "area", name: "mail" });
  });

  test("with no code inside either, says to search again without the area", () => {
    expect(search({ words: "sendReceipt", area: "pricing" })).toMatchObject({ code: [], note: "No concept or area in the area pricing matches, and no code in it does; search again without the area." });
    expect(search({ words: "sendReceipt", area: "pricing", types: ["code"] })).toEqual({ code: [], note: "No code in the area pricing matches; search again without the area." });
  });

  test("an unknown area is refused with the closest names, or with all of them when none is close", async () => {
    const close = await refusal(() => search({ words: "discount", area: "pricnig" }));
    expect(close).toMatchObject({ code: "not_found", message: 'no area "pricnig" in the code graph; the closest is pricing' });
    expect((await refusal(() => search({ words: "discount", area: "warehouse" }))).message).toBe('no area "warehouse" in the code graph; the areas are tests, mail, pricing, shop');
  });

  test("an area with no words is refused and points to its concept list", async () => {
    for (const call of [() => codeSearch({ area: "pricing" }), () => codeSearch({ area: "pricing", query: " " }), () => search({ words: "", area: "pricing" })]) {
      expect(await refusal(call)).toMatchObject({ code: "invalid_input", message: 'a search in an area needs words; to list the concepts of pricing, call code_graph_concept_list with area "pricing"' });
    }
    expect((await refusal(() => codeSearch({}))).message).toContain("query");
  });
});

describe("a search in several wordings", () => {
  const concept = (name: string, body: string) => graphConceptUpsert(store, PLANNER, { name, kind: "rule", body, anchors: ["src/mail/send.ts"] }, context());
  const conceptNames = (words: string | string[], more: object = {}) => search({ words, types: ["concept"], limit: 10, ...more }).topics!.map(({ name }) => name);

  test("puts a concept both wordings find ahead of those only one finds higher, before the limit is cut", async () => {
    await concept("Parcel", "Parcel parcel.");
    await concept("Courier", "Courier courier.");
    await concept("Handover at the door", "A parcel leaves with the courier once somebody has signed for it.");
    expect(conceptNames("the parcel").indexOf("Handover at the door")).toBe(1);
    expect(conceptNames("the courier").indexOf("Handover at the door")).toBe(1);
    expect(conceptNames(["the parcel", "the courier"])).toEqual(["Handover at the door", "Parcel", "Courier"]);
    expect(conceptNames(["the parcel", "the courier"], { limit: 1 })).toEqual(["Handover at the door"]);
  });

  test("merges areas too, and a code hit both wordings find is one hit", () => {
    expect(search({ words: ["bargain", "receipts for customers"], types: ["area"] }).topics!.map(({ name }) => name)).toEqual(["pricing", "mail"]);
    const code = search({ words: ["applyDiscount", "discount"], types: ["code"], limit: 50 }).code!;
    expect(code.filter((hit) => hit.kind === "symbol" && hit.name === "applyDiscount")).toHaveLength(1);
    expect(code.some((hit) => hit.path === "tests/discount.test.ts")).toBe(true);
    expect(search({ words: ["applyDiscount", "discount"], types: ["code"], limit: 2 }).code).toEqual(code.slice(0, 2));
  });

  test("an entry named as any wording leads its kind, and an area so named leads the concepts", async () => {
    await concept("Parcel", "Boxes.");
    await concept("Handover", "A box and a crate leave together.");
    expect(conceptNames(["box and crate", "crate or box", "parcel"])[0]).toBe("Parcel");
    expect(search({ words: ["who writes to customers", "mail"] }).topics?.[0]).toMatchObject({ kind: "area", name: "mail" });
    expect(search({ words: ["discount total percent", "percent of a total", "sendReceipt"], types: ["code"] }).code?.[0]).toMatchObject({ name: "sendReceipt" });
  });

  test("the same wording again, in any case or spacing, changes nothing", () => {
    for (const words of ["discount", "how does checkout work", "mail"]) {
      expect(search({ words: [words] })).toEqual(search({ words }));
      expect(search({ words: [words, ` ${words.toUpperCase()} `, words] })).toEqual(search({ words }));
    }
    expect(search({ words: ["cart", "receipt", "receipt"] })).toEqual(search({ words: ["cart", "receipt"] }));
  });

  test("an area narrows the merged list, and outside names what the wordings find elsewhere", () => {
    const inside = search({ words: ["discount", "sendReceipt"], area: "pricing" });
    expect(names(inside.topics)).toEqual(["Loyalty rule", "pricing"]);
    expect(inside.code!.length).toBeGreaterThan(0);
    for (const hit of inside.code!) expect(hit.path).toStartWith("src/shop/pricing");
    const elsewhere = search({ words: ["receipt", "customers"], area: "pricing" });
    expect(elsewhere).toMatchObject({ topics: [], note: expect.stringContaining("No concept or area in the area pricing matches") });
    expect(elsewhere.outside).toEqual([{ kind: "concept", name: "Checkout" }, { kind: "area", name: "mail" }]);
  });

  test("only the types asked for are searched", () => {
    expect(Object.keys(search({ words: ["discount", "mail"], types: ["code"] }))).toEqual(["code"]);
    expect(search({ words: ["discount", "mail"], types: ["area"] }).topics!.every(({ kind }) => kind === "area")).toBe(true);
  });

  test("product code still comes before test code when asked", () => {
    const codeTypes = search({ words: ["discount", "applyDiscount"], symbolsOnly: true, productFirst: true }).code!.map((hit) => (hit.kind === "dir" ? "product" : hit.codeType));
    expect(codeTypes).toContain("test");
    expect(codeTypes.lastIndexOf("product")).toBeLessThan(codeTypes.indexOf("test"));
  });

  test("the graph's concepts and areas are read once", () => {
    const reads = [spyOn(graph, "listConcepts"), spyOn(graph, "listAreas"), spyOn(graph, "areasOf")];
    try {
      search({ words: ["discount", "coupon", "receipt"] });
      expect(reads.map((read) => read.mock.calls.length)).toEqual([1, 1, 1]);
    } finally {
      for (const read of reads) read.mockRestore();
    }
  });
});

describe("code_search", () => {
  test("queries and query are one set of wordings, query first, and one wording answers the same in either", async () => {
    expect(await codeSearch({ queries: ["discount"] })).toEqual(await codeSearch({ query: "discount" }));
    expect(await codeSearch({ query: "coupon", queries: ["receipt", "Coupon"] })).toEqual(await codeSearch({ queries: ["coupon", "receipt"] }));
  });

  test("neither query nor queries is refused, and in an area points to its concept list", async () => {
    expect(await refusal(() => codeSearch({}))).toMatchObject({ code: "invalid_input", message: "code_search needs query or queries" });
    for (const input of [{ queries: [] }, { queries: [" "] }, { query: "", queries: [" ", ""] }]) {
      expect((await refusal(() => codeSearch({ area: "pricing", ...input }))).message).toContain("code_graph_concept_list");
    }
    expect((await refusal(() => codeSearch({ queries: ["discount", " "] }))).code).toBe("invalid_input");
  });

  test("records one miss naming every wording, only when none finds anything", async () => {
    await codeSearch({ queries: ["zzqqxx", "discount"] });
    expect(misses()).toEqual([]);
    await codeSearch({ query: "zzqqxx", queries: ["qqzzyy", "ZZQQXX"] });
    expect(misses()).toEqual([{ lookup: "code_search", query: "zzqqxx; qqzzyy", detail: "" }]);
  });

  test("its description asks for two or three different wordings in queries", () => {
    expect(listTools().find(({ name }) => name === "code_search")!.description).toContain("in queries in two or three different wordings");
  });

  test("answers what the engine's function finds, with the graph's freshness and the untrusted note", async () => {
    const { freshness, untrusted, ...answer } = await codeSearch({ query: "discount", area: "shop", limit: 2 });
    expect(answer).toEqual(search({ words: "discount", area: "shop", limit: 2 }));
    expect(freshness).toMatchObject({ baseBranch: "main", commit: git(project, "rev-parse", "main") });
    expect(untrusted).toBe(UNTRUSTED_NOTE);
  });

  describe("with many concepts and areas about the topic", () => {
    beforeEach(async () => {
      for (let n = 1; n <= 11; n++) {
        await graphAreaUpsert(store, PLANNER, { name: `parcel ${n}`, purpose: "Parcels.", include: ["src/mail/**"] }, context());
        await graphConceptUpsert(store, PLANNER, { name: `Parcel rule ${n}`, kind: "rule", body: "Parcels.", anchors: ["src/mail/send.ts#sendReceipt", "src/shop/cart.ts"] }, context());
      }
    });

    test("answers ten of each, the first three whole and the others by name in also, in the order they rank", async () => {
      const { topics, also } = await codeSearch({ query: "parcel" });
      const ranked = search({ words: "parcel", limit: 10 }).topics!;
      const ofKind = (kind: string) => ranked.filter((topic) => topic.kind === kind);
      expect(topics).toEqual([...ofKind("concept").slice(0, 3), ...ofKind("area").slice(0, 3)]);
      expect(also).toEqual([
        ...ofKind("concept").slice(3).map(({ name }) => ({ kind: "concept" as const, name, path: "src/mail/send.ts" })),
        ...ofKind("area").slice(3).map(({ name }) => ({ kind: "area" as const, name })),
      ]);
      expect(also).toHaveLength(14);
      const merged = await codeSearch({ queries: ["parcel", "receipts and parcels"] });
      const both = search({ words: ["parcel", "receipts and parcels"], limit: 10 }).topics!;
      expect(both.length).toBeGreaterThan(14);
      expect([...merged.topics!, ...merged.also!].map(({ name }) => name).sort()).toEqual(both.map(({ name }) => name).sort());
      expect(merged.topics).toHaveLength(6);
    });

    test("a limit given is still the most of each kind", async () => {
      expect((await codeSearch({ query: "parcel", limit: 4 })).also).toHaveLength(2);
      const few = await codeSearch({ query: "parcel", limit: 2 });
      expect(few.topics).toHaveLength(4);
      expect(few).not.toHaveProperty("also");
      expect((await codeSearch({ query: "parcel", limit: 11, types: ["area"] })).also).toHaveLength(8);
    });
  });

  test("reads a feature branch's code when one is named", async () => {
    featureStart(store, HUMAN, { name: "feat/tax" }, context());
    git(project, "checkout", "-q", "feat/tax");
    commitFiles(project, { "src/shop/pricing/tax.ts": "export function addTax(total: number) { return total; }\n" }, "tax");
    git(project, "checkout", "-q", "main");
    const paths = async (input: object) => (await codeSearch({ query: "addTax", types: ["code"], ...input })).code!.map((hit) => hit.path);
    expect(await paths({})).not.toContain("src/shop/pricing/tax.ts");
    expect(await paths({ feature: "feat/tax" })).toContain("src/shop/pricing/tax.ts");
  });

  test("records a miss only when it finds nothing", async () => {
    await codeSearch({ query: "discount" });
    expect(misses()).toEqual([]);
    await codeSearch({ query: "zzqqxx" });
    await codeSearch({ query: "sendReceipt", area: "pricing" });
    expect(misses()).toEqual([
      { lookup: "code_search", query: "zzqqxx", detail: "" },
      { lookup: "code_search", query: "sendReceipt", detail: "in the area pricing" },
    ]);
  });

  test("a wrong answer of it can be reported with code_graph_feedback", async () => {
    await codeSearch({ query: "discount" });
    await runTool("code_graph_feedback", store, PLANNER, { lookup: "code_search", query: "tax", detail: "the pricing area holds it" }, context());
    expect(misses()).toEqual([{ lookup: "code_search", query: "tax", detail: "the pricing area holds it" }]);
  });

  test("a caller without code_graph.read is refused", async () => {
    expect((await refusal(() => codeSearch({ query: "discount" }, { kind: "tmb", source: "lifecycle" }))).message).toContain("code_graph.read");
  });

  test("its description says to use code_graph_find for a known name or path, and issue_search for issues", () => {
    const { description } = listTools().find(({ name }) => name === "code_search")!;
    expect(description).toContain("for a known symbol name or path use code_graph_find");
    expect(description).toContain("for issues and decisions issue_search");
  });
});

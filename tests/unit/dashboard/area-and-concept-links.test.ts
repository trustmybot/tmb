// The area map, one area and one concept as the Code Graph page draws them: which edges count between
// overlapping and nested areas, and which functions stand around a concept. Every count is worked out by hand.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { upsertArea, upsertConcept } from "@trustmybot/code-graph";
import { CodeGraphView } from "../../../src/dashboard/graph/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { type HandEdge, type HandFile, insertGraph, LAYER } from "./graph-rows.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "h" } as never;
const ts = (...names: string[]): HandFile => ({ lang: "typescript", symbols: names.map((name) => ({ name })) });

const FILES: Record<string, HandFile> = {
  "lib/money.ts": ts("money"),
  "src/api/routes.ts": ts("checkout", "health"),
  "src/shared/both.ts": ts("both"),
  "src/shop/cart.test.ts": { ...ts("checks"), lane: "test" },
  "src/shop/cart.ts": { lang: "typescript", symbols: [{ name: "Cart", kind: "type" }, { name: "Cart.total", kind: "method", parent: "Cart" }, { name: "callback1", parent: "Cart.total" }] },
  "src/shop/pay/card.ts": ts("charge"),
  "src/shop/pay/refund.ts": ts("refund"),
  "tools/seed.ts": ts("seed"),
};

const API_TO_SHOP: HandEdge[] = [
  { from: "src/api/routes.ts:checkout", to: "src/shop/cart.ts:Cart.total" },
  { from: "src/api/routes.ts:checkout", to: "src/shop/cart.ts:Cart.total" },
  { from: "src/api/routes.ts", to: "src/shop/cart.ts:Cart", kind: "imports" },
  { from: "src/api/routes.ts:health", to: "lib/money.ts:money", kind: "instantiates" },
];
const SHOP_TO_API: HandEdge[] = [{ from: "src/shop/pay/refund.ts:refund", to: "src/api/routes.ts:health", kind: "references" }];
const INSIDE_SHOP: HandEdge[] = [
  { from: "src/shop/cart.ts:Cart.total", to: "src/shop/pay/card.ts:charge" },
  { from: "src/shop/cart.ts:callback1", to: "src/shop/pay/card.ts:charge" },
  { from: "src/shop/pay/card.ts:charge", to: "lib/money.ts:money" },
];
/** `both.ts` is in api and in shop, so none of its edges to either joins the two. */
const OF_THE_SHARED_FILE: HandEdge[] = [
  { from: "src/shared/both.ts:both", to: "src/shop/cart.ts:Cart.total" },
  { from: "src/shared/both.ts:both", to: "src/shop/pay/card.ts:charge" },
  { from: "src/api/routes.ts:health", to: "src/shared/both.ts:both" },
];
const OF_NO_AREA: HandEdge[] = [
  { from: "tools/seed.ts:seed", to: "src/shop/pay/card.ts:charge" },
  { from: "tools/seed.ts", to: "src/api/routes.ts:checkout" },
];
const OF_TESTS: HandEdge[] = [
  { from: "src/shop/cart.test.ts:checks", to: "src/shop/cart.ts:Cart.total" },
  { from: "src/shop/cart.test.ts:checks", to: "src/api/routes.ts:health" },
  { from: "src/shop/cart.ts:Cart.total", to: "src/shop/cart.test.ts:checks" },
];
const EDGES = [...API_TO_SHOP, ...SHOP_TO_API, ...INSIDE_SHOP, ...OF_THE_SHARED_FILE, ...OF_NO_AREA, ...OF_TESTS];

let record: TestRecord;
let db: Database;
let commit: string;
let idAt: (at: string) => number;

beforeEach(() => {
  record = openRecord({ base_branch: "main" });
  commit = gitRepo(record.dir, Object.fromEntries(Object.keys(FILES).map((path) => [path, "x\n"])));
  record.builtAt(commit);
  db = record.openGraph();
  idAt = insertGraph(db, { files: FILES, edges: EDGES });
  area("shop", ["src/shop", "src/shared/both.ts"]);
  area("payments", ["src/shop/pay"], "shop");
  // Nested in shop, and outside every pattern of shop's own.
  area("money", ["lib"], "shop");
  area("api", ["src/api", "src/shared/both.ts"]);
});

afterEach(() => {
  db.close();
  record.close();
});

function area(name: string, include: string[], parent?: string): void {
  const result = upsertArea(db, PLANNER, { name, purpose: `What ${name} does.`, include, exclude: [], parent }, commit);
  if ("reason" in result) throw new Error(result.reason);
}

function concept(name: string, anchors: [path: string, qualifiedName: string][]): void {
  const result = upsertConcept(db, PLANNER, { name, kind: "flow", body: `How ${name} works.`, anchors: anchors.map(([path, qualifiedName]) => ({ path, qualifiedName })) }, { repoDir: record.dir, commit });
  if (result.concept === null) throw new Error(JSON.stringify(result));
}

const checkout = () => concept("Checkout", [["src/api/routes.ts", "checkout"], ["src/shop/cart.ts", "Cart.total"], ["src/shop/pay/card.ts", "charge"], ["src/shop/pay/refund.ts", ""], ["lib/money.ts", "money"]]);
const moneyIsGone = () => {
  db.run("UPDATE concept_anchors SET present = 0 WHERE qualified_name = 'money'");
  db.run("UPDATE concepts SET status = 'broken', status_reason = 'money is gone'");
};
const read = () => new CodeGraphView(db, LAYER);

describe("the area map", () => {
  test("links the top areas by the product edges whose ends they do not share, calls and imports apart", () => {
    const { links } = read().areaMap();
    expect(links).toHaveLength(2);
    expect(links).toEqual(expect.arrayContaining([{ from: "api", to: "shop", calls: 3, imports: 1 }, { from: "shop", to: "api", calls: 1, imports: 0 }]));
  });

  test("counts an area's nested files and concepts as its own, and leaves out the nested areas and the tests", () => {
    checkout();
    concept("Money only", [["lib/money.ts", "money"]]);
    const map = read().areaMap();
    expect(map.areas).toEqual([
      { name: "api", purpose: "What api does.", files: 2, status: "ok", concepts: 1 },
      { name: "shop", purpose: "What shop does.", files: 5, status: "ok", concepts: 2 },
    ]);
    expect(map).toMatchObject({ testFiles: 1, unplaced: 1, toUpdate: { areas: [], concepts: [] } });
  });

  test("names the areas and concepts that need an update, smaller areas too", () => {
    checkout();
    moneyIsGone();
    db.run("UPDATE areas SET status = 'review' WHERE name = 'payments'");
    db.run("UPDATE areas SET status = 'broken' WHERE name = 'api'");
    const { areas, concepts } = read().areaMap().toUpdate;
    expect([areas.toSorted(), concepts]).toEqual([["api", "payments"], ["Checkout"]]);
  });

  test("draws an area whose parent does not exist as a top area", () => {
    db.run("PRAGMA foreign_keys = OFF");
    db.run("UPDATE areas SET parent_id = 'gone' WHERE name = 'money'");
    const { areas, links } = read().areaMap();
    expect(areas.map(({ name, files }) => [name, files])).toEqual(expect.arrayContaining([["api", 2], ["money", 1], ["shop", 4]]));
    expect(links).toContainEqual({ from: "shop", to: "money", calls: 1, imports: 0 });
  });

  test("of a graph with no area of its own is empty, with every product file in none", () => {
    db.run("DELETE FROM areas WHERE builtin = 0");
    expect(read().areaMap()).toEqual({ areas: [], links: [], testFiles: 1, unplaced: 7, toUpdate: { areas: [], concepts: [] } });
  });
});

describe("the read of one area", () => {
  test("gives what a top area holds and what stands around it, an outside file in several areas under one", () => {
    checkout();
    const shop = read().area("shop");
    expect(shop).toMatchObject({ name: "shop", purpose: "What shop does.", parent: null, status: "ok", statusReason: null });
    expect(shop.concepts).toEqual([{ name: "Checkout", kind: "flow", body: "How Checkout works.", status: "verified", files: [0, 2, 3, 4] }]);
    expect(shop.areas).toEqual([{ name: "money", purpose: "What money does." }, { name: "payments", purpose: "What payments does." }]);
    expect(shop.files).toEqual([
      { path: "lib/money.ts", areas: ["money"] },
      { path: "src/shared/both.ts", areas: [] },
      { path: "src/shop/cart.ts", areas: [] },
      { path: "src/shop/pay/card.ts", areas: ["payments"] },
      { path: "src/shop/pay/refund.ts", areas: ["payments"] },
    ]);
    // The map's three calls, and routes.ts's call of both.ts, which shop holds too.
    expect(shop.usedBy).toEqual([{ area: "api", calls: 4, imports: 1, files: [0, 1, 2] }, { area: null, calls: 1, imports: 0, files: [3] }]);
    expect(shop.uses).toEqual([{ area: "api", calls: 1, imports: 0, files: [4] }]);
  });

  test("puts an outside file under the area beside a nested one, else its top area, else none", () => {
    const payments = read().area("payments");
    expect(payments.parent).toBe("shop");
    // both.ts is in api and shop, and api comes first; cart.ts is in the parent alone.
    expect(payments.usedBy).toEqual([{ area: "shop", calls: 2, imports: 0, files: [0] }, { area: null, calls: 1, imports: 0, files: [0] }, { area: "api", calls: 1, imports: 0, files: [0] }]);
    expect(payments.uses).toEqual([{ area: "api", calls: 1, imports: 0, files: [1] }, { area: "money", calls: 1, imports: 0, files: [0] }]);
  });

  test("counts a file two areas beside it hold under the first code-graph gives", () => {
    area("cards", ["src/shop/pay/card.ts"], "shop");
    expect(read().area("money").usedBy).toEqual([{ area: "api", calls: 1, imports: 0, files: [0] }, { area: "cards", calls: 1, imports: 0, files: [0] }]);
  });
});

describe("the read of one concept", () => {
  test("gives each step its symbol, and none to a whole file or to code that is gone", () => {
    checkout();
    moneyIsGone();
    const { steps, status, areas } = read().concept("Checkout");
    expect({ status, areas }).toEqual({ status: "broken", areas: ["api", "shop", "payments"] });
    expect(steps).toEqual([
      { path: "src/api/routes.ts", qualifiedName: "checkout", present: true, id: idAt("src/api/routes.ts:checkout"), kind: "function", word: "Function" },
      { path: "src/shop/cart.ts", qualifiedName: "Cart.total", present: true, id: idAt("src/shop/cart.ts:Cart.total"), kind: "method", word: "Method" },
      { path: "src/shop/pay/card.ts", qualifiedName: "charge", present: true, id: idAt("src/shop/pay/card.ts:charge"), kind: "function", word: "Function" },
      { path: "src/shop/pay/refund.ts", qualifiedName: "", present: true, id: null, kind: null, word: null },
      { path: "lib/money.ts", qualifiedName: "money", present: false, id: null, kind: null, word: null },
    ]);
  });

  test("joins its steps by their calls, and lists the product functions around it once with their lines", () => {
    checkout();
    moneyIsGone();
    db.query("UPDATE edges SET line = 7 WHERE src_id = ? AND dst_id = ?").run(idAt("src/shared/both.ts:both"), idAt("src/shop/pay/card.ts:charge"));
    const [first, total, charge] = ["src/api/routes.ts:checkout", "src/shop/cart.ts:Cart.total", "src/shop/pay/card.ts:charge"].map(idAt) as [number, number, number];
    const read1 = read().concept("Checkout");
    expect(read1.calls).toHaveLength(2);
    // An unnamed function's call is its named function's.
    expect(read1.calls).toEqual(expect.arrayContaining([{ from: first, to: total, count: 2 }, { from: total, to: charge, count: 2 }]));
    const [usedBy, uses] = [read1.usedBy, read1.uses].map((refs) => refs.toSorted((a, b) => a.qualifiedName.localeCompare(b.qualifiedName)));
    expect(usedBy).toEqual([
      { id: idAt("src/shared/both.ts:both"), qualifiedName: "both", kind: "function", word: "Function", path: "src/shared/both.ts", lines: [1, 7], moreLines: 0 },
      { id: idAt("tools/seed.ts:seed"), qualifiedName: "seed", kind: "function", word: "Function", path: "tools/seed.ts", lines: [1], moreLines: 0 },
    ]);
    expect(uses).toEqual([{ id: idAt("lib/money.ts:money"), qualifiedName: "money", kind: "function", word: "Function", path: "lib/money.ts", lines: [1], moreLines: 0 }]);
    // The top level of seed.ts, which is a file, is counted.
    expect(read1).toMatchObject({ more: { usedBy: 0, uses: 0 }, others: { usedBy: 1, uses: 0 }, testCallers: 1 });
  });

  test("of whole files alone has no links", () => {
    concept("Files", [["src/shop/cart.ts", ""]]);
    expect(read().concept("Files")).toMatchObject({ calls: [], usedBy: [], uses: [], more: { usedBy: 0, uses: 0 }, testCallers: 0 });
  });

  test("lists functions, methods and types, and counts the rest once each without using up the cap", () => {
    const selectors = Array.from({ length: 60 }, (_, i) => ({ name: `.s${i}`, kind: "selector" }));
    const files: Record<string, HandFile> = {
      "src/shop/pay/card.ts": ts("charge"),
      "src/a.css": { lang: "css", symbols: selectors },
      "src/z.ts": { lang: "typescript", symbols: [{ name: "Receipt", kind: "type" }, { name: "Receipt.print", kind: "method", parent: "Receipt" }, { name: "RATE", kind: "global_variable" }, { name: "round" }] },
    };
    const used = [...selectors.map(({ name }) => `src/a.css:${name}`), "src/a.css:.s0", ...["Receipt", "Receipt.print", "RATE", "round"].map((name) => `src/z.ts:${name}`)];
    insertGraph(db, { files, edges: used.map((to): HandEdge => ({ from: "src/shop/pay/card.ts:charge", to })) });
    concept("Charge", [["src/shop/pay/card.ts", "charge"]]);
    const { uses, more, others } = read().concept("Charge");
    expect(uses.map(({ qualifiedName, kind }) => [qualifiedName, kind])).toEqual([["Receipt", "type"], ["Receipt.print", "method"], ["round", "function"]]);
    expect({ more, others }).toEqual({ more: { usedBy: 0, uses: 0 }, others: { usedBy: 0, uses: 61 } });
  });

  test("caps the functions around it and their lines as one function's callers are", () => {
    const names = Array.from({ length: 60 }, (_, i) => `f${i}`);
    const edges = [...names, ...Array.from({ length: 14 }, () => "f0")].map((name): HandEdge => ({ from: `tools/seed.ts:${name}`, to: "src/shop/pay/card.ts:charge" }));
    insertGraph(db, { files: { ...FILES, "tools/seed.ts": ts(...names) }, edges });
    db.run("UPDATE edges SET line = rowid - (SELECT min(rowid) FROM edges) + 1");
    concept("Charge", [["src/shop/pay/card.ts", "charge"]]);
    const { usedBy, more } = read().concept("Charge");
    const { callers, more: past } = read().functionByName("src/shop/pay/card.ts", "charge")!;
    expect(usedBy).toHaveLength(50);
    expect(usedBy[0]).toMatchObject({ qualifiedName: "f0", moreLines: 5 });
    expect(usedBy).toEqual(callers);
    expect(more.usedBy).toBe(past.callers);
  });
});

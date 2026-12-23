// The dashboard's code graph page reads: walked from the top folder down, they reach every
// function the graph holds, each once; and no answer draws more than one level. The rows are
// made by hand; the walk over a graph built from code is in tests/integration/dashboard.
import { FUNCTION_KINDS } from "@trustmybot/code-graph";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { childOf, CodeGraphView } from "../../../src/dashboard/graph/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { type HandGraph, insertGraph, LAYER } from "./graph-rows.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ts = (symbols: { name: string; kind?: string; parent?: string }[]) => ({ lang: "typescript", language: "TypeScript", symbols });

const SHOP: HandGraph = {
  files: {
    "README.md": { language: "Markdown" },
    "src/huge.ts": { lang: "typescript", language: "TypeScript", parseError: "not parsed: the file is too large" },
    "src/main.ts": ts([{ name: "main" }]),
    "src/shop/cart.ts": ts([
      { name: "Cart", kind: "type" },
      { name: "Cart.total", kind: "method", parent: "Cart" },
      { name: "callback of `map`", parent: "Cart.total" },
      { name: "callback of `reduce`", parent: "Cart.total" },
      { name: "makeCart" },
      { name: "seed", parent: "makeCart" },
    ]),
    "src/shop/pricing.ts": ts([{ name: "applyDiscount" }, { name: "rounded" }]),
    // Deep down, and beside a folder whose name it starts with: the walk must reach both, each once.
    "src/shop/tax/rates/eu.ts": ts([{ name: "rate" }, { name: "Vat", kind: "type" }, { name: "Vat.of", kind: "method", parent: "Vat" }]),
    "src-old/legacy.ts": ts([{ name: "old" }]),
    "test/cart.test.ts": ts([{ name: "callback of `test` 'a cart'" }]),
    "test/fixture.zzqx": { language: null },
  },
  edges: [
    { from: "src/main.ts", to: "src/shop/cart.ts:makeCart", kind: "imports" },
    { from: "src/main.ts:main", to: "src/shop/cart.ts:makeCart" },
    { from: "test/cart.test.ts", to: "src/shop/cart.ts:makeCart", kind: "imports" },
    { from: "test/cart.test.ts:callback of `test` 'a cart'", to: "src/shop/cart.ts:makeCart" },
    { from: "src/shop/cart.ts:makeCart", to: "src/shop/cart.ts:seed" },
    { from: "src/shop/cart.ts:Cart.total", to: "map" },
    // A member read as a value on no proof, such as `shop.onOpen`: kept by the graph, and no call.
    { from: "src/shop/cart.ts:Cart.total", to: "onOpen", kind: "references" },
    { from: "src/shop/cart.ts:Cart.total", to: "reduce" },
    { from: "src/shop/cart.ts:callback of `map`", to: "src/shop/pricing.ts:applyDiscount" },
    { from: "src/shop/pricing.ts:rounded", to: "round", state: "external" },
    { from: "src/shop/pricing.ts:rounded", to: "parseFloat", state: "external" },
  ],
};

type Walk = { functions: Map<number, string>; dirs: number; files: number; widest: number };

/** Walks the page's data from the top folder down, as a person clicking every folder and file would. */
function walk(db: Database, layer: string): Walk {
  const out: Walk = { functions: new Map(), dirs: 0, files: 0, widest: 0 };
  const seen: number[] = [];
  const visit = (dir: string): number => {
    const level = new CodeGraphView(db, layer).tree(dir)!;
    out.dirs++;
    out.widest = Math.max(out.widest, level.children.length);
    let sum = 0;
    for (const child of level.children) {
      // One level only: each child sits directly in this folder.
      expect(childOf(level.path, child.path)).toBe(child.path);
      if (child.kind === "dir") {
        const inside = visit(child.path);
        expect(inside).toBe(child.functions);
        sum += inside;
      } else {
        out.files++;
        const one = new CodeGraphView(db, layer).file(child.path)!;
        const fns = one.symbols.filter((s) => FUNCTION_KINDS.has(s.kind));
        expect(fns.length).toBe(child.functions);
        expect(one.functions).toBe(child.functions);
        for (const s of fns) {
          seen.push(s.id);
          out.functions.set(s.id, `${child.path}:${s.qualifiedName}`);
        }
        // Each symbol's container is drawn on the same page.
        const ids = new Set(one.symbols.map((s) => s.id));
        for (const s of one.symbols) if (s.parent !== null) expect(ids.has(s.parent)).toBe(true);
        sum += child.functions;
      }
    }
    expect(sum).toBe(level.functions);
    return sum;
  };
  visit(".");
  // Exactly once: no function is reached twice.
  expect(seen.length).toBe(out.functions.size);
  return out;
}

function graphFunctionIds(db: Database, layer: string): Set<number> {
  const kinds = [...FUNCTION_KINDS];
  const rows = db.query(`SELECT id FROM symbols WHERE layer = ? AND kind IN (${kinds.map(() => "?").join(", ")})`).all(layer, ...kinds) as { id: number }[];
  return new Set(rows.map((r) => r.id));
}

describe("a small project", () => {
  let record: TestRecord;
  let db: Database;
  const layer = LAYER;

  beforeAll(() => {
    record = openRecord();
    db = record.openGraph();
    insertGraph(db, SHOP);
  });

  afterAll(() => {
    db.close();
    record.close();
  });

  test("walking from the top folder down finds every function the graph holds, each once", () => {
    const walked = walk(db, layer);
    expect(new Set(walked.functions.keys())).toEqual(graphFunctionIds(db, layer));
    expect(new Set(SHOP.files["src/shop/tax/rates/eu.ts"]!.symbols!.map((s) => s.kind ?? "function").filter((k) => k !== "type"))).toEqual(new Set(FUNCTION_KINDS));
    expect([...walked.functions.values()].sort()).toEqual(
      [
        "src-old/legacy.ts:old",
        "src/main.ts:main",
        "src/shop/cart.ts:Cart.total",
        "src/shop/cart.ts:callback of `map`",
        "src/shop/cart.ts:callback of `reduce`",
        "src/shop/cart.ts:makeCart",
        "src/shop/cart.ts:seed",
        "src/shop/pricing.ts:applyDiscount",
        "src/shop/pricing.ts:rounded",
        "src/shop/tax/rates/eu.ts:Vat.of",
        "src/shop/tax/rates/eu.ts:rate",
        "test/cart.test.ts:callback of `test` 'a cart'",
      ].sort(),
    );
  });

  test("the top folder shows its own folders and files only, with function counts and proven edges", () => {
    const top = new CodeGraphView(db, layer).tree(".")!;
    expect(top.children.map((c) => `${c.kind}:${c.path}:${c.functions}`)).toEqual(["dir:src:10", "dir:src-old:1", "dir:test:1", "file:README.md:0"]);
    expect(top.edges).toContainEqual({ from: "test", to: "src", calls: 1, imports: 1 });
    const src = new CodeGraphView(db, layer).tree("src")!;
    expect(src.children.map((c) => c.path)).toEqual(["src/shop", "src/huge.ts", "src/main.ts"]);
    expect(src.edges.find((l) => l.from === "src/main.ts" && l.to === "src/shop")).toMatchObject({ imports: 1 });
  });

  test("the top folder gives the layer's files per language, the most first, no language last", () => {
    expect(new CodeGraphView(db, layer).tree(".")!.languages).toEqual([
      { language: "TypeScript", files: 7 },
      { language: "Markdown", files: 1 },
      { language: null, files: 1 },
    ]);
  });

  test("a folder below the top gives no language counts: they are the whole repo's, shown at the top only", () => {
    expect(new CodeGraphView(db, layer).tree("src")!.languages).toEqual([]);
  });

  test("a file the graph could not parse is drawn, marked so", () => {
    const huge = new CodeGraphView(db, layer).tree("src")!.children.find((c) => c.path === "src/huge.ts")!;
    expect(huge).toMatchObject({ kind: "file", functions: 0 });
    expect(huge.kind === "file" && huge.notParsed).toContain("not parsed");
    expect(new CodeGraphView(db, layer).file("src/huge.ts")!.notParsed).toContain("not parsed");
    const readme = new CodeGraphView(db, layer).tree(".")!.children.find((c) => c.path === "README.md")!;
    expect(readme.kind === "file" && readme.notParsed).toBeNull();
  });

  test("a function with functions inside it holds them, and a class holds its methods", () => {
    const cart = new CodeGraphView(db, layer).file("src/shop/cart.ts")!;
    const by = (name: string) => cart.symbols.find((s) => s.qualifiedName === name)!;
    expect(by("seed").parent).toBe(by("makeCart").id);
    expect(by("Cart.total").parent).toBe(by("Cart").id);
    expect(by("callback of `map`").parent).toBe(by("Cart.total").id);
    expect(by("callback of `map`").unnamed).toBe(true);
    expect(by("makeCart").parent).toBeNull();
    // makeCart calls seed, in this file: a link on the file's page.
    expect(cart.edges).toContainEqual({ from: by("makeCart").id, to: by("seed").id, count: 1 });
  });

  test("one function's view opens each caller and callee by id, a caller inside a callback as its named function", () => {
    const id = (name: string) => (db.query("SELECT id FROM symbols WHERE layer = ? AND qualified_name = ?").get(layer, name) as { id: number }).id;
    const view = new CodeGraphView(db, layer);
    expect(view.functionView(id("applyDiscount"))!.callers.map((c) => [c.qualifiedName, c.id])).toEqual([["Cart.total", id("Cart.total")]]);
    expect(view.functionView(id("main"))!.callees.map((c) => [c.qualifiedName, c.id])).toEqual([["makeCart", id("makeCart")]]);
  });

  test("an unnamed function opens too, inside its container", () => {
    const cart = new CodeGraphView(db, layer).file("src/shop/cart.ts")!;
    const callback = cart.symbols.find((s) => s.qualifiedName === "callback of `map`")!;
    const view = new CodeGraphView(db, layer).functionView(callback.id)!;
    expect(view.unnamed).toBe(true);
    expect(view.parent).toBe(cart.symbols.find((s) => s.qualifiedName === "Cart.total")!.id);
    expect(view.callees.map((c) => c.qualifiedName)).toEqual(["applyDiscount"]);
  });

  test("a function shows its calls by state, and an unnamed one its own (trustmybot/tmb#252)", () => {
    const cart = new CodeGraphView(db, layer).file("src/shop/cart.ts")!;
    const by = (name: string) => cart.symbols.find((s) => s.qualifiedName === name)!;
    // Cart.total writes `.map(…)` and `.reduce(…)`, on no proven type; its callback calls applyDiscount.
    expect(by("Cart.total").calls).toEqual({ resolved: 0, external: 0, unresolved: 2 });
    expect(by("callback of `map`").calls).toEqual({ resolved: 1, external: 0, unresolved: 0 });
    const view = new CodeGraphView(db, layer).functionView(by("Cart.total").id)!;
    expect(view.card.calls).toEqual({ resolved: 1, external: 0, unresolved: 2 });
  });

  test("an external call is not counted as unresolved (trustmybot/tmb#477)", () => {
    const pricing = new CodeGraphView(db, layer).file("src/shop/pricing.ts")!;
    const rounded = pricing.symbols.find((s) => s.qualifiedName === "rounded")!;
    expect(rounded.calls).toEqual({ resolved: 0, external: 2, unresolved: 0 });
    expect(rounded.unresolved).toBe(0);
    expect(new CodeGraphView(db, layer).functionView(rounded.id)!.unresolved).toBe(0);
    // Unresolved calls still count.
    const total = new CodeGraphView(db, layer).file("src/shop/cart.ts")!.symbols.find((s) => s.qualifiedName === "Cart.total")!;
    expect(total.unresolved).toBe(2);
  });

  test("a member read as a value on no proof is not counted as an unresolved call", () => {
    const total = new CodeGraphView(db, layer).file("src/shop/cart.ts")!.symbols.find((s) => s.qualifiedName === "Cart.total")!;
    expect(total.unresolved).toBe(2);
    const view = new CodeGraphView(db, layer).functionView(total.id)!;
    expect(view.card.callees.map((c) => c.name)).toContain("onOpen");
    expect(view.unresolved).toBe(2);
  });

  test("search finds a function by part of its name, named ones first", () => {
    expect(new CodeGraphView(db, layer).search("applyDisc").map((h) => h.qualifiedName)).toEqual(["applyDiscount"]);
    expect(new CodeGraphView(db, layer).search("cart").map((h) => h.qualifiedName)).toEqual(["Cart", "makeCart", "Cart.total", "callback of `test` 'a cart'"]);
    expect(new CodeGraphView(db, layer).search("callback").every((h) => h.unnamed)).toBe(true);
    expect(new CodeGraphView(db, layer).search("%")).toEqual([]);
    expect(new CodeGraphView(db, layer).search("  ")).toEqual([]);
  });

  test("a folder, file or function the graph does not hold is no answer", () => {
    expect(new CodeGraphView(db, layer).tree("nope")).toBeNull();
    expect(new CodeGraphView(db, layer).file("src/nope.ts")).toBeNull();
    expect(new CodeGraphView(db, layer).functionView(999_999)).toBeNull();
    const module = db.query("SELECT id FROM symbols WHERE layer = ? AND kind = 'file' LIMIT 1").get(layer) as { id: number };
    expect(new CodeGraphView(db, layer).functionView(module.id)).toBeNull();
  });
});

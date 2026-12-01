// The dashboard's code graph page reads: walked from the top folder down, they reach every
// function the graph holds, each once; a function's view matches the agents' lookup; and no
// answer draws more than one level.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { childOf, CodeGraphView } from "../../../src/dashboard/graph/index.ts";
import { FUNCTION_KINDS } from "../../../src/engine/graph/build.ts";
import { indexProject, openView } from "../../../src/engine/workspace/fresh.ts";
import { lookupSymbol } from "../../../src/engine/graph/lookups.ts";
import { languageCounts, openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { git } from "../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const REPO = REPO_ROOT;
const HUMAN: Actor = { kind: "human" };

const PROJECT: Record<string, string> = {
  "README.md": "# Shop\n\nA small shop.\n",
  "src/shop/pricing.ts": `export function applyDiscount(price: number): number {
  return price * 0.9;
}

export function rounded(price: number): number {
  return Math.round(price) + parseFloat("0");
}
`,
  "src/shop/cart.ts": `import { applyDiscount } from "./pricing";

export class Cart {
  items: number[] = [];
  total(): number {
    return this.items.map((p) => applyDiscount(p)).reduce((a, b) => a + b, 0);
  }
}

export function makeCart(): Cart {
  function seed(c: Cart) {
    c.items.push(1);
  }
  const c = new Cart();
  seed(c);
  return c;
}
`,
  "src/main.ts": `import { makeCart } from "./shop/cart";

export function main(): number {
  return makeCart().total();
}
`,
  "test/cart.test.ts": `import { makeCart } from "../src/shop/cart";

test("a cart", () => {
  makeCart();
});
`,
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
  let project: string;
  let store: Store;
  let db: Database;
  let layer: string;

  beforeAll(async () => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-code-page-")));
    git(project, "init", "-q", "-b", "main");
    for (const [name, text] of Object.entries(PROJECT)) {
      mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
      writeFileSync(path.join(project, name), text);
    }
    writeFileSync(path.join(project, "src/huge.ts"), `export const big = "${"x".repeat(1_000_100)}";\n`);
    // A file in no language Linguist knows, for the files-per-language counts.
    writeFileSync(path.join(project, "test/fixture.zzqx"), "data\n");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "first");
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw opened.error;
    store = opened.store;
    writeSetting(store, HUMAN, "base_branch", "main");
    // These test name-based resolution, so the repo names them; the default is type-based resolution (trustmybot/tmb#337).
    writeSetting(store, HUMAN, "graph_resolution", "name-based");
    const view = await openView(project, store);
    db = view.db;
    layer = view.layer;
  });

  afterAll(() => {
    db.close();
    store.close();
    rmSync(project, { recursive: true, force: true });
  });

  test("walking from the top folder down finds every function the graph holds, each once", () => {
    const walked = walk(db, layer);
    expect(new Set(walked.functions.keys())).toEqual(graphFunctionIds(db, layer));
    expect([...walked.functions.values()].sort()).toEqual(
      [
        "src/main.ts:main",
        "src/shop/cart.ts:Cart.total",
        "src/shop/cart.ts:callback of `map`",
        "src/shop/cart.ts:callback of `reduce`",
        "src/shop/cart.ts:makeCart",
        "src/shop/cart.ts:seed",
        "src/shop/pricing.ts:applyDiscount",
        "src/shop/pricing.ts:rounded",
        "test/cart.test.ts:callback of `test` 'a cart'",
      ].sort(),
    );
  });

  test("the top folder shows its own folders and files only, with function counts and proven edges", () => {
    const top = new CodeGraphView(db, layer).tree(".")!;
    expect(top.children.map((c) => `${c.kind}:${c.path}:${c.functions}`)).toEqual(["dir:src:8", "dir:test:1", "file:README.md:0"]);
    expect(top.edges).toContainEqual({ from: "test", to: "src", calls: 1, imports: 1 });
    const src = new CodeGraphView(db, layer).tree("src")!;
    expect(src.children.map((c) => c.path)).toEqual(["src/shop", "src/huge.ts", "src/main.ts"]);
    expect(src.edges.find((l) => l.from === "src/main.ts" && l.to === "src/shop")).toMatchObject({ imports: 1 });
  });

  test("the top folder gives the layer's files per language from the engine's read, in its order, no language last", () => {
    const top = new CodeGraphView(db, layer).tree(".")!;
    expect(top.languages).toEqual(languageCounts(db, layer));
    expect(top.languages).toEqual([
      { language: "TypeScript", files: 5 },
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

  test("one function's view shows the same callers and callees as the agents' lookup", () => {
    for (const name of ["makeCart", "applyDiscount", "Cart.total", "main"]) {
      const card = lookupSymbol(db, layer, name).cards[0]!;
      const row = db.query("SELECT id FROM symbols WHERE layer = ? AND qualified_name = ? AND unnamed = 0").get(layer, name) as { id: number };
      const view = new CodeGraphView(db, layer).functionView(row.id)!;
      expect(view.card).toEqual(card);
      expect(view.callers.map(({ id: _id, ...ref }) => ref)).toEqual(card.callers);
      expect(view.callees.map((c) => c.qualifiedName)).toEqual(card.callees.filter((c) => c.target !== null).map((c) => c.target!.qualifiedName));
      // Each proven caller and callee in a function opens by its id.
      for (const ref of [...view.callers, ...view.callees]) if (ref.kind !== "file") expect(ref.id).not.toBeNull();
    }
    const applyDiscount = db.query("SELECT id FROM symbols WHERE layer = ? AND qualified_name = 'applyDiscount'").get(layer) as { id: number };
    // Called from inside an unnamed callback: reported from the nearest named function, as the lookup does.
    expect(new CodeGraphView(db, layer).functionView(applyDiscount.id)!.callers.map((c) => c.qualifiedName)).toEqual(["Cart.total"]);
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
    expect(view.card.callsNote).toContain("Unresolved calls: 2 of 3.");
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

describe("tmb's own repo", () => {
  let clone: string;
  let store: Store;

  beforeAll(() => {
    clone = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-code-page-self-")));
    git(REPO, "clone", "-q", "--no-hardlinks", "--depth", "1", `file://${REPO}`, clone);
    const opened = openProjectStore(clone, { create: true });
    if (!opened.ok) throw opened.error;
    store = opened.store;
    // CI checks out a detached HEAD: name the clone's commit as a branch of its own.
    git(clone, "checkout", "-q", "-B", "graph-base");
    writeSetting(store, HUMAN, "base_branch", "graph-base");
  });

  afterAll(() => {
    store.close();
    rmSync(clone, { recursive: true, force: true });
  });

  test("walking the page's data reaches all of its functions, one level at a time", async () => {
    await indexProject(clone, store, { rebuild: false });
    const view = await openView(clone, store);
    try {
      const all = graphFunctionIds(view.db, view.layer);
      expect(all.size).toBeGreaterThan(3000);
      const walked = walk(view.db, view.layer);
      expect(new Set(walked.functions.keys())).toEqual(all);
      // The top level is a handful of folders and files, not thousands of functions.
      expect(new CodeGraphView(view.db, view.layer).tree(".")!.children.length).toBeLessThan(60);
    } finally {
      view.db.close();
    }
  }, 180_000);
});

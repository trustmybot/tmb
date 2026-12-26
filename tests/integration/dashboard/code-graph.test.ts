// The Code page's reads over a graph built from code: walked from the top folder down they reach
// every function the graph holds, a function's view is the agents' lookup, and the file graph
// joins the files that call and import each other.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CodeGraphView } from "../../../src/dashboard/graph/index.ts";
import { lookupSymbol } from "../../../src/engine/graph/index.ts";
import { FUNCTION_KINDS, openProjectStore, openView, type Store, writeSetting } from "../../../src/engine/index.ts";
import { buildFirstGraph } from "../../lib/first-graph.ts";
import { gitRepo, RECORD_IGNORE } from "../../lib/project.ts";

setDefaultTimeout(30_000);

const PROJECT: Record<string, string> = {
  ".gitignore": RECORD_IGNORE,
  "src/shop/pricing.ts": "export function applyDiscount(price: number): number {\n  return price * 0.9;\n}\n",
  "src/shop/cart.ts": `import { applyDiscount } from "./pricing";

export class Cart {
  items: number[] = [];
  total(): number {
    return this.items.map((p) => applyDiscount(p)).reduce((a, b) => a + b, 0);
  }
}
`,
  "src/main.ts": `import { Cart } from "./shop/cart";

export function main(): number {
  return new Cart().total();
}
`,
};

let project: string;
let store: Store;
let db: Database;
let layer: string;

beforeAll(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-code-page-")));
  gitRepo(project, PROJECT);
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, { kind: "human" }, "base_branch", "main");
  writeSetting(store, { kind: "human" }, "graph_resolution", "name-based");
  await buildFirstGraph(project, store);
  ({ db, layer } = await openView(project, store));
});

afterAll(() => {
  db.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("walking from the top folder down finds every function the graph holds", () => {
  const view = new CodeGraphView(db, layer);
  const found: number[] = [];
  const visit = (dir: string) => {
    for (const child of view.tree(dir)!.children) {
      if (child.kind === "dir") visit(child.path);
      else found.push(...view.file(child.path)!.symbols.filter((s) => FUNCTION_KINDS.has(s.kind)).map((s) => s.id));
    }
  };
  visit(".");
  const held = db.query(`SELECT id FROM symbols WHERE layer = ? AND kind IN (${[...FUNCTION_KINDS].map(() => "?").join(", ")})`).all(layer, ...FUNCTION_KINDS) as { id: number }[];
  expect(found.sort((a, b) => a - b)).toEqual(held.map((r) => r.id).sort((a, b) => a - b));
  expect(found.length).toBeGreaterThan(3);
});

test("one function's view shows the same callers and callees as the agents' lookup, each opening by id", () => {
  for (const name of ["applyDiscount", "Cart.total", "main"]) {
    const card = lookupSymbol(db, layer, name).cards[0]!;
    const { id } = db.query("SELECT id FROM symbols WHERE layer = ? AND qualified_name = ? AND unnamed = 0").get(layer, name) as { id: number };
    const view = new CodeGraphView(db, layer).functionView(id)!;
    expect(view.card).toEqual(card);
    expect(view.callers.map(({ id: _id, word: _word, ...ref }) => ref)).toEqual(card.callers);
    expect(view.callees.map((c) => c.qualifiedName)).toEqual(card.callees.filter((c) => c.target !== null).map((c) => c.target!.qualifiedName));
    for (const ref of [...view.callers, ...view.callees]) if (ref.kind !== "file") expect(ref.id).not.toBeNull();
    if (name === "Cart.total") expect(view.card.callsNote).toContain("Unresolved calls: 2 of 3.");
  }
});

test("the file graph joins the files that call and import each other", () => {
  const graph = new CodeGraphView(db, layer).files();
  const edges = graph.edges.map((e) => `${graph.files[e.src]!.path} ${e.kind} ${graph.files[e.dst]!.path}`);
  expect(edges).toContain("src/shop/cart.ts calls src/shop/pricing.ts");
  expect(edges).toContain("src/shop/cart.ts imports src/shop/pricing.ts");
  expect(edges).toContain("src/main.ts imports src/shop/cart.ts");
});

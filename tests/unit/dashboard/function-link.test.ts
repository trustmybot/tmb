// The Code page's function links: a function is addressed by its file and qualified name, which
// find it again after the graph is rebuilt with new ids; an old address of a numeric id still
// opens it; and the function page lays its callers and callees out in columns grouped by file.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CodeGraphView, GraphReads } from "../../../src/dashboard/graph/index.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import { openView } from "../../../src/engine/workspace/fresh.ts";
import { openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { functionAddress, functionPlace, functionRead, placeParams, refPlace } from "../../../src/dashboard/web/views/code/address.ts";
import { FOCUS_ANCHOR, layoutColumn } from "../../../src/dashboard/web/views/code/graphStyle.ts";
import type { NodeRef } from "../../../src/dashboard/web/views/code/types.ts";
import { git } from "../../lib/git.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PORT = 4322;

const PROJECT: Record<string, string> = {
  "src/pricing.ts": `export function applyDiscount(price: number): number {
  return price * 0.9;
}
`,
  "src/cart.ts": `import { applyDiscount } from "./pricing";

export class Cart {
  items: number[] = [];
  total(): number {
    return this.items.map((p) => applyDiscount(p)).reduce((a, b) => a + b, 0);
  }
}
`,
  // Overloads: each signature with no body is a stub of the implementation below them.
  "src/parse.ts": `export function parse(x: string): number;
export function parse(x: number): number;
export function parse(x: string | number): number {
  return Number(x);
}

export class Reader {
  read(a: string): number;
  read(a: number): number;
  read(a: string | number): number {
    return parse(a);
  }
}
`,
};

/** A view of the graph at the base branch's tip, closed after `read`. */
async function withView<T>(project: string, store: Store, read: (graph: CodeGraphView, idOf: (p: string, q: string) => number) => T): Promise<T> {
  const view = await openView(project, store);
  try {
    const idOf = (p: string, q: string) =>
      (view.db.query("SELECT id FROM symbols WHERE layer = ? AND path = ? AND qualified_name = ? ORDER BY id LIMIT 1").get(view.layer, p, q) as { id: number }).id;
    return read(new CodeGraphView(view.db, view.layer), idOf);
  } finally {
    view.db.close();
  }
}

describe("a function found by its file and qualified name", () => {
  let project: string;
  let store: Store;

  beforeAll(() => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-function-link-")));
    git(project, "init", "-q", "-b", "main");
    for (const [name, text] of Object.entries(PROJECT)) {
      mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
      writeFileSync(path.join(project, name), text);
    }
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "first");
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw opened.error;
    store = opened.store;
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "graph_resolution", "name-based");
  });

  afterAll(() => {
    store.close();
    rmSync(project, { recursive: true, force: true });
  });

  test("the read by name answers the same function as the read by id", async () => {
    await withView(project, store, (graph, idOf) => {
      const byName = graph.functionByName("src/cart.ts", "Cart.total");
      expect(byName).not.toBeNull();
      expect(byName).toEqual(graph.functionView(idOf("src/cart.ts", "Cart.total")));
      expect(byName!.card.symbol).toMatchObject({ path: "src/cart.ts", qualifiedName: "Cart.total" });
      expect(byName!.parentName).toBe("Cart");
      expect(byName!.callees.map((c) => c.qualifiedName)).toContain("applyDiscount");
    });
  });

  test("a link to an overloaded function or method opens its implementation, not an overload stub", async () => {
    await withView(project, store, (graph) => {
      const fn = graph.functionByName("src/parse.ts", "parse")!;
      expect(fn.card.symbol).toMatchObject({ qualifiedName: "parse", startLine: 3, endLine: 5 });
      expect(fn.card.symbol.signature).toContain("x: string | number");
      const method = graph.functionByName("src/parse.ts", "Reader.read")!;
      expect(method.card.symbol).toMatchObject({ qualifiedName: "Reader.read", startLine: 10, endLine: 12 });
      expect(method.callees.map((c) => c.qualifiedName)).toContain("parse");
    });
  });

  test("a name the file does not hold, another file's name, and the file itself answer nothing", async () => {
    await withView(project, store, (graph) => {
      expect(graph.functionByName("src/cart.ts", "nope")).toBeNull();
      expect(graph.functionByName("src/cart.ts", "applyDiscount")).toBeNull();
      expect(graph.functionByName("src/cart.ts", "src/cart.ts")).toBeNull();
      expect(graph.functionByName("", "")).toBeNull();
    });
  });

  test("after the graph is rebuilt with new ids, the same address opens the same function", async () => {
    const before = await withView(project, store, (graph, idOf) => ({ id: idOf("src/cart.ts", "Cart.total"), view: graph.functionByName("src/cart.ts", "Cart.total")! }));
    // A new file listed first and a line added above shift every id the next build gives.
    writeFileSync(path.join(project, "src/a.ts"), "export function first(): number {\n  return 1;\n}\n");
    writeFileSync(path.join(project, "src/cart.ts"), `// The cart.\n${PROJECT["src/cart.ts"]}`);
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "second");
    await withView(project, store, (graph, idOf) => {
      const id = idOf("src/cart.ts", "Cart.total");
      expect(id).not.toBe(before.id);
      expect(graph.functionView(before.id)?.card.symbol.qualifiedName).not.toBe("Cart.total");
      const after = graph.functionByName("src/cart.ts", "Cart.total")!;
      expect(after.id).toBe(id);
      expect(after.card.symbol).toMatchObject({ path: "src/cart.ts", qualifiedName: "Cart.total", startLine: before.view.card.symbol.startLine! + 1 });
    });
  });

  test("GET /api/graph/function?path=&name= answers it, and the numeric route still does", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    const reads = new GraphReads(project, store, guard);
    const routes = new DashboardRoutes(store, HUMAN, {} as never, guard, reads, {} as never, {} as never).table(null);
    const get = (route: "/api/graph/function" | "/api/graph/function/:id", url: string, params: Record<string, string> = {}) =>
      routes[route](Object.assign(new Request(`http://${HOST}:${PORT}${url}`, { headers: { host: `${HOST}:${PORT}` } }), { params }));
    const byName = await get("/api/graph/function", "/api/graph/function?path=src%2Fcart.ts&name=Cart.total");
    expect(byName.status).toBe(200);
    const body = (await byName.json()) as { id: number; card: { symbol: { qualifiedName: string } } };
    expect(body.card.symbol.qualifiedName).toBe("Cart.total");
    const byId = await get("/api/graph/function/:id", `/api/graph/function/${body.id}`, { id: String(body.id) });
    expect(byId.status).toBe(200);
    expect(((await byId.json()) as { id: number }).id).toBe(body.id);
    expect((await get("/api/graph/function", "/api/graph/function?path=src%2Fcart.ts&name=nope")).status).toBe(404);
  });
});

describe("a function's address", () => {
  test("a named function's link carries its file and qualified name, and reads back to them", () => {
    const params = placeParams(functionPlace({ id: 41, path: "src/cart.ts", qualifiedName: "Cart.total", unnamed: false }));
    expect(params).toEqual({ dir: null, file: "src/cart.ts", fn: "Cart.total" });
    const address = functionAddress(params.file, params.fn);
    expect(address).toEqual({ by: "name", path: "src/cart.ts", name: "Cart.total" });
    expect(functionRead(address!, null)).toBe("graph/function?path=src%2Fcart.ts&name=Cart.total");
    expect(functionRead(address!, "shop")).toBe("graph/function?path=src%2Fcart.ts&name=Cart.total&repo=shop");
  });

  test("a name of digits in a file is still read by name", () => {
    expect(functionAddress("src/a.ts", "123")).toEqual({ by: "name", path: "src/a.ts", name: "123" });
  });

  test("an unnamed function has no stable name, so it keeps its numeric id", () => {
    const params = placeParams(functionPlace({ id: 7, path: "src/cart.ts", qualifiedName: "callback of `map`", unnamed: true }));
    expect(params).toEqual({ dir: null, file: null, fn: "7" });
    expect(functionAddress(params.file, params.fn)).toEqual({ by: "id", id: "7" });
  });

  test("an old #/code?fn=<digits> address still opens its function by id", () => {
    const address = functionAddress(null, "1234");
    expect(address).toEqual({ by: "id", id: "1234" });
    expect(functionRead(address!, null)).toBe("graph/function/1234?");
    expect(functionRead(address!, "shop")).toBe("graph/function/1234?repo=shop");
  });

  test("an address with no function, or a name with no file, names none", () => {
    expect(functionAddress("src/a.ts", null)).toBeNull();
    expect(functionAddress(null, "")).toBeNull();
    expect(functionAddress(null, "Cart.total")).toBeNull();
  });
});

describe("the function page's columns", () => {
  const ref = (qualifiedName: string, p: string, id: number | null = 1, kind = "function"): NodeRef => ({ id, qualifiedName, kind, path: p, lines: [3], moreLines: 0 });

  test("refs are grouped by file in the order each file first appears, one node each", () => {
    const column = layoutColumn([ref("a", "src/x.ts"), ref("b", "src/y.ts"), ref("c", "src/x.ts")], 0);
    expect(column.groups.map((g) => [g.path, g.nodes.map((n) => n.ref.qualifiedName)])).toEqual([
      ["src/x.ts", ["a", "c"]],
      ["src/y.ts", ["b"]],
    ]);
    // Groups stack without overlap, and each node sits inside its group.
    const [x, y] = column.groups;
    expect(y!.y).toBeGreaterThanOrEqual(x!.y + x!.h);
    for (const g of column.groups) for (const n of g.nodes) expect(n.y >= g.y && n.y < g.y + g.h).toBe(true);
    expect(column.more).toBeNull();
    expect(column.height).toBeGreaterThan(y!.y + y!.h);
  });

  test("a '+N more' box follows the groups when the card left some out, and an empty column has none", () => {
    const column = layoutColumn([ref("a", "src/x.ts")], 5);
    expect(column.more?.count).toBe(5);
    expect(column.more!.y).toBeGreaterThanOrEqual(column.groups[0]!.y + column.groups[0]!.h);
    expect(layoutColumn([], 0)).toMatchObject({ groups: [], more: null });
  });

  test("a caller or callee opens by its file and name, or its file when it has no id or is a file's top level", () => {
    expect(refPlace(ref("Cart.total", "src/cart.ts"))).toEqual({ file: "src/cart.ts", fn: "Cart.total" });
    expect(refPlace(ref("callback of `map`", "src/cart.ts", null))).toEqual({ file: "src/cart.ts" });
    expect(refPlace(ref("src/main.ts", "src/main.ts", null, "file"))).toEqual({ file: "src/main.ts" });
  });

  test("with many callers the focus card sits level with the first groups, its edges meeting it there", async () => {
    // Imported by a computed path: the tests' tsconfig has no JSX setting for a .tsx import.
    const { FunctionLevel } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code", "FunctionLevel.tsx"));
    const callers = Array.from({ length: 31 }, (_, i) => ({ ...ref(`caller${i}`, `src/c${i}.ts`), id: i + 10 }));
    const data = {
      commit: "c",
      baseBranch: "main",
      id: 1,
      name: "decide",
      unnamed: false,
      parent: null,
      parentName: null,
      card: { symbol: { kind: "function", qualifiedName: "decide", path: "src/decide.ts", startLine: 1, endLine: 9, signature: "", doc: "" }, calls: { internal: 0, external: 0 } },
      callers,
      callees: [ref("helper", "src/h.ts", 2)],
      more: { callers: 0, callees: 0 },
      unresolved: 0,
    };
    const html = renderToStaticMarkup(createElement(FunctionLevel, { data }));
    const focusStyle = /data-focus="true"[^>]*style="([^"]*)"/.exec(html)?.[1];
    expect(focusStyle).toBeDefined();
    const top = Number(/top:\s*(\d+(?:\.\d+)?)px/.exec(focusStyle!)?.[1]);
    const columnHeight = layoutColumn(callers, 0).height;
    // Within the first groups, far above the middle of the 31-caller column it used to be centred on.
    expect(top).toBeLessThanOrEqual(layoutColumn([callers[0]!], 0).height);
    expect(top).toBeLessThan(columnHeight / 4);
    expect(focusStyle).not.toContain("translate");
    // Every caller's and callee's edge still ends on the card.
    const edges = [...html.matchAll(/<path d="([^"]*)"/g)].map((m) => m[1]!);
    expect(edges).toHaveLength(32);
    for (const d of edges) expect(d).toMatch(new RegExp(`(^M[\\d.]+,${FOCUS_ANCHOR} |,${FOCUS_ANCHOR}$)`));
  });
});

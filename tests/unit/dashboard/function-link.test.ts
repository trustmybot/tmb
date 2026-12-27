// The Code page's function links: a function is addressed by its file and qualified name, which
// find it again after the graph is rebuilt with new ids; an old address of a numeric id still
// opens it; and the function page lays its callers and callees out in columns grouped by file.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import path from "node:path";
import { CodeGraphView, GraphBuilds, GraphReads } from "../../../src/dashboard/graph/index.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import { functionAddress, followed, functionPlace, functionRead, graphAddress, type GraphPath, nextTrail, pathOf, pathParams, placeParams, refStep, type Step } from "../../../src/dashboard/web/views/code/address.ts";
import { FOCUS_ANCHOR, layoutColumn } from "../../../src/dashboard/web/views/code/graphStyle.ts";
import type { NodeRef } from "../../../src/dashboard/web/views/code/types.ts";
import { gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { type HandGraph, insertGraph, LAYER } from "./graph-rows.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

setDefaultTimeout(30_000);

const PORT = 4322;

const SHOP: HandGraph = {
  files: {
    "src/pricing.ts": { lang: "typescript", symbols: [{ name: "applyDiscount" }] },
    "src/cart.ts": {
      lang: "typescript",
      symbols: [
        { name: "Cart", kind: "type" },
        { name: "Cart.total", kind: "method", parent: "Cart" },
        { name: "callback of `map`", parent: "Cart.total" },
      ],
    },
  },
  edges: [{ from: "src/cart.ts:callback of `map`", to: "src/pricing.ts:applyDiscount" }, { from: "src/cart.ts:Cart.total", to: "src/pricing.ts:applyDiscount" }],
};

describe("a function found by its file and qualified name", () => {
  let record: TestRecord;
  let db: Database;
  let commit: string;
  let idOf: (at: string) => number;
  let graph: CodeGraphView;

  beforeAll(() => {
    record = openRecord({ base_branch: "main" });
    commit = gitRepo(record.dir, { "a.txt": "a\n" });
    record.builtAt(commit);
    db = record.openGraph();
    idOf = insertGraph(db, SHOP);
    graph = new CodeGraphView(db, LAYER);
  });

  afterAll(() => {
    db.close();
    record.close();
  });

  test("the read by name answers the same function as the read by id", () => {
    const byName = graph.functionByName("src/cart.ts", "Cart.total");
    expect(byName).not.toBeNull();
    expect(byName).toEqual(graph.functionView(idOf("src/cart.ts:Cart.total")));
    expect(byName!.card.symbol).toMatchObject({ path: "src/cart.ts", qualifiedName: "Cart.total" });
    expect(byName!.parentName).toBe("Cart");
    expect(byName!.callees.map((c) => c.qualifiedName)).toContain("applyDiscount");
  });

  test("a name the file does not hold, another file's name, and the file itself answer nothing", () => {
    expect(graph.functionByName("src/cart.ts", "nope")).toBeNull();
    expect(graph.functionByName("src/cart.ts", "applyDiscount")).toBeNull();
    expect(graph.functionByName("src/cart.ts", "src/cart.ts")).toBeNull();
    expect(graph.functionByName("", "")).toBeNull();
  });

  test("after the graph is rebuilt with new ids, the same address opens the same function", () => {
    const before = idOf("src/cart.ts:Cart.total");
    const after = insertGraph(db, SHOP, 100)("src/cart.ts:Cart.total");
    expect(after).not.toBe(before);
    expect(graph.functionView(before)).toBeNull();
    expect(graph.functionByName("src/cart.ts", "Cart.total")!.id).toBe(after);
  });

  test("GET /api/graph/function?path=&name= answers it, and the numeric route still does", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    const reads = new GraphReads(record.dir, record.store, guard, new GraphBuilds(record.dir, record.store, async () => ({ ok: true })));
    const routes = new DashboardRoutes(record.store, { kind: "human" }, {} as never, guard, reads, {} as never, {} as never).table(null);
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

describe("the path to what the graph shows", () => {
  const fnStep = (fn: string, file = "src/a.ts"): Step => ({ file, fn });
  const start: GraphPath = { area: "dashboard", open: [], concept: "Dock", walk: [], here: null };
  /** The path an address of `path` gives again, as a reload or the browser's back button reads it. */
  const reloaded = (path: GraphPath, mainArea: string | null = null): GraphPath => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(pathParams(path))) if (value !== null) params.set(key, value);
    return pathOf(graphAddress(new URLSearchParams(params.toString())), path.here, mainArea);
  };

  test("each caller followed comes after the function it was followed from, and the address gives the path again", () => {
    const steps = [fnStep("PageDock"), fnStep("PageNav"), fnStep("App", "src/App b&c.tsx")];
    const last = steps.reduce(followed, start);
    expect(last).toEqual({ area: "dashboard", open: [], concept: "Dock", walk: steps.slice(0, 2), here: steps[2]! });
    expect(reloaded(last)).toEqual(last);
  });

  test("going back to a step cuts the path there, and the one shown changes nothing", () => {
    const last = [fnStep("a"), fnStep("b"), fnStep("c")].reduce(followed, start);
    expect(followed(last, fnStep("a"))).toEqual({ ...start, walk: [], here: fnStep("a") });
    expect(followed(last, fnStep("c"))).toEqual(last);
  });

  test("a link opened fresh shows a function under its main area and its file, and the path from there keeps both", () => {
    const fresh = pathOf(graphAddress(new URLSearchParams("file=src/a.ts&fn=f")), fnStep("f"), "web");
    expect(fresh).toEqual({ area: "web", open: [], concept: null, walk: [{ file: "src/a.ts" }], here: fnStep("f") });
    expect(pathParams(fresh)).toMatchObject({ area: "web", walk: null });
    const next = followed(fresh, fnStep("g", "src/b.ts"));
    expect(reloaded(next, "other")).toEqual({ area: "web", open: [], concept: null, walk: [{ file: "src/a.ts" }, fnStep("f")], here: fnStep("g", "src/b.ts") });
    expect(pathOf(graphAddress(new URLSearchParams("file=src/a.ts")), { file: "src/a.ts" }, "web").walk).toEqual([]);
  });

  test("a function and a file keep the boxes that were open in the area, in their order, with no step between a concept and its function", () => {
    const inside: GraphPath = { area: "dashboard", open: [{ kind: "area", name: "dashboard-web" }, { kind: "concept", name: "Dock: at the bottom/" }], concept: null, walk: [], here: null };
    const fn = followed(inside, fnStep("PageDock", "src/web/ui/PageNav.tsx"));
    expect(fn.walk).toEqual([]);
    const file = followed(inside, { file: "src/web/ui/PageNav.tsx" });
    const connections: GraphPath = { ...inside, concept: "Dock: at the bottom/" };
    for (const path of [inside, fn, followed(fn, fnStep("App")), file, followed(file, fnStep("PageDock", "src/web/ui/PageNav.tsx")), connections, followed(connections, fnStep("PageDock"))]) {
      expect(path.open).toEqual(inside.open);
      expect(reloaded(path, "other")).toEqual(path);
    }
  });

  test("an address that names an open folder or file keeps the smaller areas and leaves the rest out", () => {
    const at = (open: string) => graphAddress(new URLSearchParams({ area: "dashboard", open }));
    expect(at("dashboard-web\nsrc/web/ui/").open).toEqual([{ kind: "area", name: "dashboard-web" }]);
    expect(at("src/web/ui/\n./src/web/ui/PageNav.tsx").open).toEqual([]);
    expect(pathOf(graphAddress(new URLSearchParams("area=web&open=src/ui/&file=src/a.ts&fn=f")), fnStep("f"), null)).toEqual({ area: "web", open: [], concept: null, walk: [{ file: "src/a.ts" }], here: fnStep("f") });
  });

  test("keeps the last eight steps", () => {
    let trail: string[] = [];
    for (let i = 0; i < 12; i++) trail = nextTrail(trail, `${i}.ts`, `${i + 1}.ts`);
    expect(trail).toEqual(["4.ts", "5.ts", "6.ts", "7.ts", "8.ts", "9.ts", "10.ts", "11.ts"]);
    expect(nextTrail(trail, "12.ts", "6.ts")).toEqual(["4.ts", "5.ts"]);
  });
});

describe("the function page's columns", () => {
  const ref = (qualifiedName: string, p: string, id: number | null = 1, kind = "function"): NodeRef => ({ id, qualifiedName, kind, word: "Function", path: p, lines: [3], moreLines: 0 });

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
    expect(refStep(ref("Cart.total", "src/cart.ts"))).toEqual({ file: "src/cart.ts", fn: "Cart.total" });
    expect(refStep(ref("callback of `map`", "src/cart.ts", null))).toEqual({ file: "src/cart.ts" });
    expect(refStep(ref("src/main.ts", "src/main.ts", null, "file"))).toEqual({ file: "src/main.ts" });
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
      word: "Function",
      card: { symbol: { kind: "function", qualifiedName: "decide", path: "src/decide.ts", startLine: 1, endLine: 9, signature: "", doc: "" }, calls: { internal: 0, external: 0 } },
      concepts: [],
      fileConcepts: [],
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
    const edges = [...html.split("</header>")[1]!.matchAll(/<path d="([^"]*)" fill="none"/g)].map((m) => m[1]!);
    expect(edges).toHaveLength(32);
    for (const d of edges) expect(d).toMatch(new RegExp(`(^M[\\d.]+,${FOCUS_ANCHOR} |,${FOCUS_ANCHOR}$)`));
  });
});

// The Code page's file graph: GET /api/graph/files answers every file of the layer with its main
// area, and one edge per source file, target file and kind, weighed by the proven edges between them.
import { CALL_EDGES } from "@trustmybot/code-graph";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import path from "node:path";
import { CodeGraphView, GraphBuilds, GraphReads } from "../../../src/dashboard/graph/index.ts";
import type { FileEdgeKind } from "../../../src/dashboard/graph/code-graph-types.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import { gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { type HandGraph, insertGraph, LAYER } from "./graph-rows.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PORT = 4321;

const ts = (...names: string[]) => ({ lang: "typescript", language: "TypeScript", symbols: names.map((name) => ({ name })) });

const SHOP: HandGraph = {
  files: {
    "README.md": { language: "Markdown" },
    "src/pricing.ts": ts("applyDiscount", "tax"),
    "src/cart.ts": ts("total"),
    "src/main.ts": ts("main"),
    "src/prices.ts": ts("discounted"),
  },
  edges: [
    { from: "src/cart.ts", to: "src/pricing.ts:applyDiscount", kind: "imports" },
    { from: "src/cart.ts:total", to: "src/pricing.ts:applyDiscount" },
    { from: "src/cart.ts:total", to: "src/pricing.ts:applyDiscount" },
    { from: "src/cart.ts:total", to: "src/pricing.ts:tax" },
    { from: "src/main.ts:main", to: "src/cart.ts:total" },
    { from: "src/prices.ts:discounted", to: "src/pricing.ts:applyDiscount", kind: "references" },
    // Neither an edge within one file nor one that was not resolved is drawn.
    { from: "src/pricing.ts:tax", to: "src/pricing.ts:applyDiscount" },
    { from: "src/prices.ts:discounted", to: "map" },
  ],
};

/** Every kind of edge the file graph may hold: the code graph package's call edges, and imports. */
const KINDS = [...CALL_EDGES, "imports"];

type Edge = { src: number; dst: number; kind: string; weight: number };
type FilesBody = { files: { path: string; purpose: string }[]; edges: Edge[]; commit: string };

describe("the file graph of a small project", () => {
  let record: TestRecord;
  let db: Database;
  let commit: string;

  beforeAll(() => {
    record = openRecord({ base_branch: "main" });
    commit = gitRepo(record.dir, { "a.txt": "a\n" });
    record.builtAt(commit);
    db = record.openGraph();
    insertGraph(db, SHOP);
    db.run(`INSERT INTO areas (id, name, purpose, include, exclude, status, created_by, updated_by, created_at, updated_at)
      VALUES ('shop', 'shop', 'The shop''s code.', '["src/**"]', '[]', 'ok', 'human', 'human', '2026-01-01', '2026-01-01')`);
  });

  afterAll(() => {
    db.close();
    record.close();
  });

  const named = (body: { files: { path: string }[]; edges: Edge[] }) => body.edges.map((e) => `${body.files[e.src]!.path} ${e.kind} ${body.files[e.dst]!.path} ${e.weight}`);

  test("every file of the layer is listed, with its main area as its purpose", () => {
    const graph = new CodeGraphView(db, LAYER).files();
    expect(graph.files.map((f) => f.path)).toEqual(["README.md", "src/cart.ts", "src/main.ts", "src/prices.ts", "src/pricing.ts"]);
    expect(graph.files.find((f) => f.path === "README.md")!.purpose).toBe("");
    expect(graph.files.find((f) => f.path === "src/cart.ts")!.purpose).toBe("shop");
  });

  test("one edge per source file, target file and kind, weighed by the proven edges of that kind", () => {
    expect(named(new CodeGraphView(db, LAYER).files())).toEqual([
      "src/cart.ts calls src/pricing.ts 3",
      "src/cart.ts imports src/pricing.ts 1",
      "src/main.ts calls src/cart.ts 1",
      "src/prices.ts references src/pricing.ts 1",
    ]);
  });

  test("GET /api/graph/files answers the same graph, with the commit it was read at", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    const reads = new GraphReads(record.dir, record.store, guard, new GraphBuilds(record.dir, record.store, async () => ({ ok: true })));
    const routes = new DashboardRoutes(record.store, { kind: "human" }, {} as never, guard, reads, {} as never, {} as never).table(null);
    const req = Object.assign(new Request(`http://${HOST}:${PORT}/api/graph/files`, { headers: { host: `${HOST}:${PORT}` } }), { params: {} });
    const res = await routes["/api/graph/files"](req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as FilesBody;
    const direct = new CodeGraphView(db, LAYER).files();
    expect(body.files).toEqual(direct.files);
    expect(named(body)).toEqual(named(direct));
    expect(body.commit).toBe(commit);
  });
});

// The page's own pieces, loaded by a non-literal path as render-page.ts does, which keeps the
// pages, checked by the dashboard's own tsconfig, out of the root typecheck.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code");

describe("the kinds of edge the dashboard draws", () => {
  test("are the code graph package's own, on the page and in the server's type", async () => {
    const { FILE_EDGE_KINDS } = (await import(path.join(WEB, "types.ts"))) as { FILE_EDGE_KINDS: readonly string[] };
    expect([...FILE_EDGE_KINDS].sort()).toEqual([...KINDS].sort());
    const typed: Record<FileEdgeKind, true> = { calls: true, imports: true, runs: true, sources: true, instantiates: true, references: true };
    expect(Object.keys(typed).sort()).toEqual([...KINDS].sort());
  });
});

type Symbol = { id: number; kind: string; name: string; qualifiedName: string; unnamed: boolean; parent: number | null; startLine: number; endLine: number; signature: string; unresolved: number; callsOut: number; calls: { resolved: number; external: number; unresolved: number } };
type SymbolRow = { symbol: Symbol | null; callbacks: number; callsOut: number; unresolved: number };

const symbol = (id: number, name: string, parent: number | null, over: Partial<Symbol> = {}): Symbol => ({
  id,
  kind: "function",
  name,
  qualifiedName: name,
  unnamed: name.startsWith("callback"),
  parent,
  startLine: id,
  endLine: id,
  signature: "",
  unresolved: 0,
  callsOut: 0,
  calls: { resolved: 0, external: 0, unresolved: 0 },
  ...over,
});

describe("the file page's table of functions", () => {
  let symbolRows: (symbols: Symbol[]) => SymbolRow[];
  beforeAll(async () => {
    ({ symbolRows } = await import(path.join(WEB, "FileLevel.tsx")));
  });

  test("one row per named function, in source order, with the unnamed callbacks inside it folded in", () => {
    const rows = symbolRows([
      symbol(1, "Cart", null, { kind: "class" }),
      symbol(2, "total", 1, { callsOut: 1 }),
      symbol(3, "callback of `map`", 2, { callsOut: 2, unresolved: 1 }),
      // A callback inside a callback still belongs to the named function around them.
      symbol(4, "callback of `then`", 3),
      symbol(5, "seed", 2),
      symbol(6, "callback of `filter`", 5),
    ]);
    expect(rows.map((r) => [r.symbol?.name, r.callbacks, r.callsOut, r.unresolved])).toEqual([
      ["Cart", 0, 0, 0],
      ["total", 2, 3, 1],
      ["seed", 1, 0, 0],
    ]);
  });

  test("callbacks with no named function around them make one last row for the top of the file", () => {
    const rows = symbolRows([symbol(1, "callback of `test`", null), symbol(2, "main", null), symbol(3, "callback of `describe`", null)]);
    expect(rows.map((r) => [r.symbol?.name ?? null, r.callbacks])).toEqual([
      ["main", 0],
      [null, 2],
    ]);
    expect(symbolRows([])).toEqual([]);
  });
});

describe("the dependency graph's focus trail", () => {
  let nextTrail: (trail: string[], prev: string, next: string) => string[];
  beforeAll(async () => {
    ({ nextTrail } = await import(path.join(WEB, "DepGraph.tsx")));
  });

  test("a click on another file adds the one focused before; going back cuts the trail there", () => {
    let trail = nextTrail([], "a.ts", "b.ts");
    expect(trail).toEqual(["a.ts"]);
    trail = nextTrail(trail, "b.ts", "c.ts");
    expect(trail).toEqual(["a.ts", "b.ts"]);
    // The browser's back button, or a click on b.ts in the trail.
    expect(nextTrail(trail, "c.ts", "b.ts")).toEqual(["a.ts"]);
    expect(nextTrail(trail, "c.ts", "a.ts")).toEqual([]);
  });

  test("the trail keeps the last eight files", () => {
    let trail: string[] = [];
    for (let i = 0; i < 12; i++) trail = nextTrail(trail, `${i}.ts`, `${i + 1}.ts`);
    expect(trail).toEqual(["4.ts", "5.ts", "6.ts", "7.ts", "8.ts", "9.ts", "10.ts", "11.ts"]);
  });
});

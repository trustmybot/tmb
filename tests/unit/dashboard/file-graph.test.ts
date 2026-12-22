// The Code page's file graph: GET /api/graph/files answers every file of the layer with its main
// area, and one edge per source file, target file and kind, weighed by the proven edges between them.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CodeGraphView, GraphReads } from "../../../src/dashboard/graph/index.ts";
import type { FileEdgeKind } from "../../../src/dashboard/graph/code-graph-types.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import { openView } from "../../../src/engine/workspace/fresh.ts";
import { CALL_EDGES, openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import { upsertArea } from "../../../src/engine/graph/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { git } from "../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PORT = 4321;

const PROJECT: Record<string, string> = {
  "README.md": "# Shop\n",
  "src/pricing.ts": `export function applyDiscount(price: number): number {
  return price * 0.9;
}

export function tax(price: number): number {
  return price * 0.2;
}
`,
  "src/cart.ts": `import { applyDiscount, tax } from "./pricing";

export class Cart {
  items: number[] = [];
  total(): number {
    return applyDiscount(1) + applyDiscount(2) + tax(3);
  }
}
`,
  "src/main.ts": `import { Cart } from "./cart";

export function main(): number {
  return new Cart().total();
}
`,
  "src/prices.ts": `import { applyDiscount } from "./pricing";

export function discounted(prices: number[]): number[] {
  return prices.map(applyDiscount);
}
`,
};

/** Every kind of edge the file graph may hold: the code graph package's call edges, and imports. */
const KINDS = [...CALL_EDGES, "imports"];

type Edge = { src: number; dst: number; kind: string; weight: number };
type FilesBody = { files: { path: string; purpose: string }[]; edges: Edge[]; commit: string };

describe("the file graph of a small project", () => {
  let project: string;
  let store: Store;
  let db: Database;
  let layer: string;

  beforeAll(async () => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-file-graph-")));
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
    const view = await openView(project, store);
    db = view.db;
    layer = view.layer;
  });

  afterAll(() => {
    db.close();
    store.close();
    rmSync(project, { recursive: true, force: true });
  });

  /** The proven edges of `kind` from one file to another, counted straight from the edges table. */
  const counted = (src: string, dst: string, kind: string): number =>
    (
      db
        .query(
          `SELECT count(*) AS n FROM edges e JOIN symbols s ON s.id = e.src_id JOIN symbols d ON d.id = e.dst_id
            WHERE e.layer = ? AND e.dst_id IS NOT NULL AND s.path = ? AND d.path = ? AND e.kind = ?`,
        )
        .get(layer, src, dst, kind) as { n: number }
    ).n;

  const named = (body: { files: { path: string }[]; edges: Edge[] }) => body.edges.map((e) => ({ src: body.files[e.src]!.path, dst: body.files[e.dst]!.path, kind: e.kind, weight: e.weight }));

  test("every file of the layer is listed, with its main area as its purpose", () => {
    const placed = upsertArea(db, HUMAN, { name: "shop", purpose: "The shop's code.", include: ["src/**"], exclude: [] }, git(project, "rev-parse", "HEAD"));
    expect("reason" in placed).toBe(false);
    const graph = new CodeGraphView(db, layer).files();
    expect(graph.files.map((f) => f.path)).toEqual(["README.md", "src/cart.ts", "src/main.ts", "src/prices.ts", "src/pricing.ts"]);
    expect(graph.files.find((f) => f.path === "README.md")!.purpose).toBe("");
    expect(graph.files.find((f) => f.path === "src/cart.ts")!.purpose).toBe("shop");
  });

  test("one edge per source file, target file and kind, weighed by the proven edges of that kind", () => {
    const edges = named(new CodeGraphView(db, layer).files());
    // Each (src, dst, kind) once, never within one file.
    expect(new Set(edges.map((e) => `${e.src}>${e.dst}>${e.kind}`)).size).toBe(edges.length);
    for (const e of edges) {
      expect(e.src).not.toBe(e.dst);
      expect(e.weight).toBe(counted(e.src, e.dst, e.kind));
    }
    // cart calls applyDiscount twice and tax once.
    expect(edges.find((e) => e.src === "src/cart.ts" && e.dst === "src/pricing.ts" && e.kind === "calls")?.weight).toBe(3);
    expect(edges.some((e) => e.src === "src/main.ts" && e.dst === "src/cart.ts")).toBe(true);
    // prices hands applyDiscount to map without calling it.
    expect(edges.find((e) => e.src === "src/prices.ts" && e.dst === "src/pricing.ts" && e.kind === "references")?.weight).toBe(1);
    expect(edges.some((e) => e.src === "README.md" || e.dst === "README.md")).toBe(false);
    // No proven edge between two files is left out.
    const pairs = db
      .query(
        `SELECT DISTINCT s.path AS src, d.path AS dst, e.kind FROM edges e JOIN symbols s ON s.id = e.src_id JOIN symbols d ON d.id = e.dst_id
          WHERE e.layer = ? AND e.dst_id IS NOT NULL AND s.path <> d.path AND e.kind IN (${KINDS.map(() => "?").join(", ")})`,
      )
      .all(layer, ...KINDS) as { src: string; dst: string; kind: string }[];
    expect(pairs.length).toBe(edges.length);
  });

  test("GET /api/graph/files answers the same graph, read at the base branch", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    const reads = new GraphReads(project, store, guard);
    const routes = new DashboardRoutes(store, HUMAN, {} as never, guard, reads, {} as never, {} as never).table(null);
    const req = Object.assign(new Request(`http://${HOST}:${PORT}/api/graph/files`, { headers: { host: `${HOST}:${PORT}` } }), { params: {} });
    const res = await routes["/api/graph/files"](req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as FilesBody;
    const direct = new CodeGraphView(db, layer).files();
    expect(body.files.map((f) => f.path)).toEqual(direct.files.map((f) => f.path));
    expect(named(body)).toEqual(named(direct));
    expect(typeof body.commit).toBe("string");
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

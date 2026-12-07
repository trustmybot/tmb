// The Code page's file graph: GET /api/graph/files answers every file of the layer with its main
// area, and one edge per source file, target file and kind, weighed by the proven edges between them.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CodeGraphView, GraphReads } from "../../../src/dashboard/graph/index.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import { openView } from "../../../src/engine/workspace/fresh.ts";
import { openProjectStore, writeSetting } from "../../../src/engine/index.ts";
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
};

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
    expect(graph.files.map((f) => f.path)).toEqual(["README.md", "src/cart.ts", "src/main.ts", "src/pricing.ts"]);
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
    expect(edges.some((e) => e.src === "README.md" || e.dst === "README.md")).toBe(false);
    // No proven edge between two files is left out.
    const pairs = db
      .query(
        `SELECT DISTINCT s.path AS src, d.path AS dst, e.kind FROM edges e JOIN symbols s ON s.id = e.src_id JOIN symbols d ON d.id = e.dst_id
          WHERE e.layer = ? AND e.dst_id IS NOT NULL AND s.path <> d.path AND e.kind IN ('calls', 'instantiates', 'runs', 'sources', 'imports')`,
      )
      .all(layer) as { src: string; dst: string; kind: string }[];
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

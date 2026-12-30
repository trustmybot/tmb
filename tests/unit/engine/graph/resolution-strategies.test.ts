// tmb's `graph_resolution` setting picks the code graph's resolution strategy (trustmybot/tmb#311).
// Type-based resolution is the default (trustmybot/tmb#337); a repo's own setting wins over the
// workspace's, and changing it rebuilds the layer with the new strategy. How each strategy resolves a
// call is the @trustmybot/code-graph package's, and its tests hold it. The fixtures are small programs
// of their own; each expectation is read off the rule, not off the graph's output.
import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildLayer } from "../../../../src/engine/graph/index.ts";
import { BASE_LAYER, layerRow, machinePlaces, openGraphDb, stillBuiltWith } from "../../../../src/engine/graph/index.ts";
import { withBuiltinRuntime } from "../../../../src/engine/graph/typescript-runtime.ts";
import { indexProject, openView } from "../../../../src/engine/workspace/fresh.ts";
import { writeSetting } from "../../../../src/engine/index.ts";
import { resolutionStrategyOf } from "../../../../src/engine/workspace/settings.ts";
import { validateSetting } from "../../../../src/engine/workspace/setting-validation.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { installPinnedTools } from "../../../lib/pinned-tools.ts";
import { git } from "../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { writeFiles } from "../../../lib/project.ts";

setDefaultTimeout(30_000);

// Type-based resolution loads the TypeScript compiler from tmb's tools folder; the setup installs tmb's pinned copy.
beforeAll(installPinnedTools);

const HUMAN: Actor = { kind: "human" };

let project: string;
let store: Store | undefined;

function write(files: Record<string, string>): void {
  writeFiles(project, files);
}

/** Commits the files, and writes the untracked ones (installed packages) beside them. */
function commit(files: Record<string, string>, untracked: Record<string, string> = {}): string {
  write({ ".gitignore": ".tmb/\nnode_modules/\n", ...files });
  write(untracked);
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "first");
  return git(project, "rev-parse", "HEAD");
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-resolution-strategies-")));
  git(project, "init", "-q", "-b", "main");
});

afterEach(() => {
  store?.close();
  store = undefined;
  rmSync(project, { recursive: true, force: true });
});

type EdgeRow = { src: string; dst_name: string; line: number; kind: string; dst: string | null; resolution: string; call_state: string | null; strategy: string | null };

function edges(db: Database, layer: string): EdgeRow[] {
  return db
    .query(
      `SELECT s.path || ':' || s.qualified_name AS src, e.dst_name, e.line, e.kind, d.path || ':' || d.qualified_name AS dst, e.resolution, e.call_state, e.strategy
       FROM edges e JOIN symbols s ON s.id = e.src_id LEFT JOIN symbols d ON d.id = e.dst_id
       WHERE e.layer = ? ORDER BY s.path, e.line, e.dst_name, e.kind`,
    )
    .all(layer) as EdgeRow[];
}

/** The call named `name` that `src` makes. */
function call(rows: EdgeRow[], src: string, name: string): EdgeRow {
  const found = rows.filter((r) => r.src === src && r.dst_name === name && r.call_state !== null);
  if (found.length !== 1) throw new Error(`${found.length} calls of ${name} in ${src}`);
  return found[0]!;
}

// The page's first example: a value whose class only its type says. Name-based resolution do not
// follow a function's return type; the compiler does.
const CART = {
  "src/cart.ts": ["export class Cart {", "  total(): number {", "    return 1;", "  }", "}", "export function makeCart(): Cart {", "  return new Cart();", "}", ""].join("\n"),
  "src/use.ts": [
    'import { makeCart } from "./cart";',
    'import { pad } from "padder";',
    "export function checkout(): number {",
    "  const c = makeCart();",
    "  return c.total();",
    "}",
    "export function decode(text: string): unknown {",
    "  return JSON.parse(text);",
    "}",
    "export function apply(f: () => number): number {",
    "  return f();",
    "}",
    "export function padded(): string {",
    '  return pad("x");',
    "}",
    "",
  ].join("\n"),
};
// An installed package, which git does not hold.
const PADDER = {
  "node_modules/padder/package.json": JSON.stringify({ name: "padder", version: "1.0.0", types: "index.d.ts" }),
  "node_modules/padder/index.d.ts": "export declare function pad(s: string): string;\n",
};

describe("the setting", () => {
  test("graph_resolution takes name-based or type-based, for the workspace and for one repo", () => {
    expect(validateSetting("graph_resolution", "type-based")).toBe("type-based");
    expect(validateSetting("graph_resolution", "name-based")).toBe("name-based");
    expect(() => validateSetting("graph_resolution", "B")).toThrow("graph resolution must be name-based or type-based");
    expect(validateSetting("repos", { web: { base_branch: "main", graph_resolution: "type-based" } })).toEqual({ web: { base_branch: "main", graph_resolution: "type-based" } });
    expect(() => validateSetting("repos", { web: { base_branch: "main", graph_resolution: "A" } })).toThrow("graph resolution must be");
  });

  // The default itself, with nothing set, is in "the default strategy" below (trustmybot/tmb#337).
  test("a repo's own graph_resolution wins over the workspace's, which wins over the default", () => {
    const none = { account: null, wake_from: null, pr_merger: null, pr_tests: null, dashboard: null, host_billing: null, botob: null, tmb_files: null, role_hosts: null, issue_remote: null, attribution: null, host: null, host_roles: null, base_branch: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, sync: null, role_models: null, labels: null, types: null, fields: null, required: null } as const;
    expect(resolutionStrategyOf({ ...none, graph_resolution: "type-based" }, "web")).toBe("type-based");
    expect(resolutionStrategyOf({ ...none, graph_resolution: "type-based", repos: { web: { base_branch: "main", graph_resolution: "name-based" } }, sync: null }, "web")).toBe("name-based");
    expect(resolutionStrategyOf({ ...none, repos: { web: { base_branch: "main", graph_resolution: "type-based" } } }, "web")).toBe("type-based");
  });
});

// Type-based resolution is the default (CODE_GRAPH.md, "Name-based and type-based resolution"; CONFIG.md,
// graph_resolution): with nothing set, a language that has a tool has its calls resolved type-based, and a
// language with none is built by name-based resolution, which the layer's note says. A workspace or a
// repo that sets name-based keeps it, and the repo's own setting wins. A layer built by name-based
// resolution before this default is rebuilt type-based, as any change of strategy is.
describe("the default strategy", () => {
  const NONE = { account: null, wake_from: null, pr_merger: null, pr_tests: null, dashboard: null, host_billing: null, botob: null, tmb_files: null, role_hosts: null, issue_remote: null, attribution: null, host: null, host_roles: null, base_branch: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, sync: null, role_models: null, labels: null, types: null, fields: null, required: null } as const;

  function opened(dir: string): Store {
    const result = openCopiedProjectStore(dir);
    if (!result.ok) throw result.error;
    store = result.store;
    return result.store;
  }

  test("with nothing set, the strategy is type-based resolution, for the project folder and for a repo", () => {
    expect(resolutionStrategyOf(NONE, null)).toBe("type-based");
    expect(resolutionStrategyOf(NONE, "web")).toBe("type-based");
    expect(resolutionStrategyOf({ ...NONE, repos: { web: { base_branch: "main" } } }, "web")).toBe("type-based");
  });

  test("name-based set for the workspace or for one repo is kept, and the repo's own wins", () => {
    expect(resolutionStrategyOf({ ...NONE, graph_resolution: "name-based" }, null)).toBe("name-based");
    expect(resolutionStrategyOf({ ...NONE, graph_resolution: "name-based" }, "web")).toBe("name-based");
    expect(resolutionStrategyOf({ ...NONE, repos: { web: { base_branch: "main", graph_resolution: "name-based" } }, sync: null }, "web")).toBe("name-based");
    expect(resolutionStrategyOf({ ...NONE, graph_resolution: "name-based", repos: { web: { base_branch: "main", graph_resolution: "type-based" } } }, "web")).toBe("type-based");
    expect(resolutionStrategyOf({ ...NONE, graph_resolution: "type-based", repos: { web: { base_branch: "main", graph_resolution: "name-based" } }, sync: null }, "web")).toBe("name-based");
  });

  test("a repo indexed with nothing set has its calls resolved type-based", async () => {
    commit(CART, PADDER);
    const s = opened(project);
    writeSetting(s, HUMAN, "base_branch", "main");
    await indexProject(project, s, { rebuild: false });
    const view = await openView(project, s);
    expect(view.freshness.resolution).toEqual({ strategy: "type-based", note: null });
    expect(layerRow(view.db, BASE_LAYER)?.strategy).toBe("type-based");
    expect(call(edges(view.db, view.layer), "src/use.ts:checkout", "total")).toMatchObject({ dst: "src/cart.ts:Cart.total", call_state: "resolved", strategy: "type-based" });
    view.db.close();
  });

  test("a workspace that sets name-based is built by name-based resolution", async () => {
    commit(CART, PADDER);
    const s = opened(project);
    writeSetting(s, HUMAN, "base_branch", "main");
    writeSetting(s, HUMAN, "graph_resolution", "name-based");
    await buildFirstGraph(project, s);
    const view = await openView(project, s);
    expect(view.freshness.resolution).toEqual({ strategy: "name-based", note: null });
    expect(new Set(edges(view.db, view.layer).map((r) => r.strategy))).toEqual(new Set(["name-based"]));
    view.db.close();
  });

  test("a repo that sets name-based is built by name-based resolution, while the workspace names none", async () => {
    // A workspace of one repo, web, whose own policy sets name-based.
    const web = path.join(project, "web");
    mkdirSync(web, { recursive: true });
    git(web, "init", "-q", "-b", "main");
    for (const [file, text] of Object.entries({ ".gitignore": "node_modules/\n", ...CART })) {
      mkdirSync(path.dirname(path.join(web, file)), { recursive: true });
      writeFileSync(path.join(web, file), text);
    }
    git(web, "add", "-A");
    git(web, "commit", "-q", "-m", "first");
    const s = opened(project);
    writeSetting(s, HUMAN, "repos", { web: { base_branch: "main", graph_resolution: "name-based" } });
    await buildFirstGraph(project, s, "web");
    const view = await openView(project, s, { repo: "web" });
    expect(view.freshness.resolution).toEqual({ strategy: "name-based", note: null });
    expect(new Set(edges(view.db, view.layer).map((r) => r.strategy))).toEqual(new Set(["name-based"]));
    view.db.close();
  });

  test("a graph built by name-based resolution before this default is rebuilt type-based", async () => {
    const sha = commit(CART, PADDER);
    // The layer as an older tmb left it: built by name-based resolution, the default then, at this very commit.
    const db = openGraphDb(project, null);
    await buildLayer(db, project, sha, BASE_LAYER, { force: true, strategy: "name-based" });
    db.close();
    const s = opened(project);
    writeSetting(s, HUMAN, "base_branch", "main");
    const view = await openView(project, s);
    expect(layerRow(view.db, BASE_LAYER)?.strategy).toBe("type-based");
    expect(call(edges(view.db, view.layer), "src/use.ts:checkout", "total")).toMatchObject({ dst: "src/cart.ts:Cart.total", strategy: "type-based" });
    view.db.close();
  });
});

// tmb runs from source here, so "compiled" is given, and bun, which runs these tests, is the binary its script runs.
describe.skipIf(process.platform === "win32")("on a machine with no node or bun, a compiled tmb, which runs the compiler itself", () => {
  const compiled = { compiled: true, execPath: process.execPath };

  test("finds a layer no runtime could resolve due for a rebuild, and keeps the rebuilt one (trustmybot/tmb#887)", async () => {
    const head = commit(CART);
    const noRuntime = path.join(project, "empty-path");
    mkdirSync(noRuntime);
    const places = { ...machinePlaces(), searchPath: noRuntime };
    const db = openGraphDb(project);
    try {
      await buildLayer(db, project, head, BASE_LAYER, { strategy: "type-based", places });
      const degraded = layerRow(db, BASE_LAYER)!;
      expect(degraded.strategy_note).toContain("the TypeScript compiler cannot run");
      expect(stillBuiltWith(project, degraded.built_with, places)).toBe(true);
      expect(stillBuiltWith(project, degraded.built_with, places, compiled)).toBe(false);

      await buildLayer(db, project, head, BASE_LAYER, { strategy: "type-based", places: withBuiltinRuntime(places, compiled) });
      const rebuilt = layerRow(db, BASE_LAYER)!;
      expect(rebuilt.strategy_note ?? "").not.toContain("cannot run");
      expect(stillBuiltWith(project, rebuilt.built_with, places, compiled)).toBe(true);
    } finally {
      db.close();
    }
  });
});

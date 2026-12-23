// tmb's `graph_resolution` setting picks the code graph's resolution strategy (trustmybot/tmb#311).
// Type-based resolution is the default (trustmybot/tmb#337); a repo's own setting wins over the
// workspace's, and changing it rebuilds the layer with the new strategy. How each strategy resolves a
// call is the @trustmybot/code-graph package's, and its tests hold it. The fixtures are small programs
// of their own; each expectation is read off the rule, not off the graph's output.
import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildLayer } from "../../../../src/engine/graph/index.ts";
import { BASE_LAYER, graphDbPath, layerNoteText, layerRow, openGraphDb } from "../../../../src/engine/graph/index.ts";
import { indexProject, openView } from "../../../../src/engine/workspace/fresh.ts";
import { openProjectStore, writeSetting } from "../../../../src/engine/index.ts";
import { resolutionStrategyOf } from "../../../../src/engine/workspace/settings.ts";
import { validateSetting } from "../../../../src/engine/workspace/setting-validation.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { installPinnedTools } from "../../../lib/pinned-tools.ts";
import { git } from "../../../lib/git.ts";

setDefaultTimeout(30_000);

// Type-based resolution loads the TypeScript compiler from tmb's tools folder; the setup installs tmb's pinned copy.
beforeAll(installPinnedTools);

const HUMAN: Actor = { kind: "human" };

let project: string;
let store: Store | undefined;

function write(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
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

function nodes(db: Database, layer: string): unknown[] {
  return db.query("SELECT path, kind, qualified_name, start_line, end_line FROM symbols WHERE layer = ? ORDER BY path, start_line, qualified_name, kind").all(layer);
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

async function bothStrategies(files: Record<string, string>, untracked: Record<string, string> = {}) {
  const sha = commit(files, untracked);
  const db = openGraphDb(project, null);
  await buildLayer(db, project, sha, "a", { force: true });
  const b = await buildLayer(db, project, sha, "b", { force: true, strategy: "type-based" });
  return { db, a: edges(db, "a"), b: edges(db, "b"), stats: b };
}

describe("the setting", () => {
  test("name-based, set or not, changes nothing", async () => {
    const sha = commit(CART, PADDER);
    const db = openGraphDb(project, null);
    await buildLayer(db, project, sha, "unset", { force: true });
    const stats = await buildLayer(db, project, sha, "set", { force: true, strategy: "name-based" });
    expect(edges(db, "set")).toEqual(edges(db, "unset"));
    expect(stats).toMatchObject({ strategy: "name-based", strategyNote: null });
    expect(layerRow(db, "set")).toMatchObject({ strategy: "name-based", strategy_note: null });
    db.close();
  });

  test("graph_resolution takes name-based or type-based, for the workspace and for one repo", () => {
    expect(validateSetting("graph_resolution", "type-based")).toBe("type-based");
    expect(validateSetting("graph_resolution", "name-based")).toBe("name-based");
    expect(() => validateSetting("graph_resolution", "B")).toThrow("graph resolution must be name-based or type-based");
    expect(validateSetting("repos", { web: { base_branch: "main", graph_resolution: "type-based" } })).toEqual({ web: { base_branch: "main", graph_resolution: "type-based" } });
    expect(() => validateSetting("repos", { web: { base_branch: "main", graph_resolution: "A" } })).toThrow("graph resolution must be");
  });

  // The default itself, with nothing set, is in "the default strategy" below (trustmybot/tmb#337).
  test("a repo's own graph_resolution wins over the workspace's, which wins over the default", () => {
    const none = { account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host: null, host_roles: null, base_branch: null, branching_strategy: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null } as const;
    expect(resolutionStrategyOf({ ...none, graph_resolution: "type-based" }, "web")).toBe("type-based");
    expect(resolutionStrategyOf({ ...none, graph_resolution: "type-based", repos: { web: { base_branch: "main", graph_resolution: "name-based" } }, issue_sync: null }, "web")).toBe("name-based");
    expect(resolutionStrategyOf({ ...none, repos: { web: { base_branch: "main", graph_resolution: "type-based" } } }, "web")).toBe("type-based");
  });
});

// Type-based resolution is the default (CODE_GRAPH.md, "Name-based and type-based resolution"; CONFIG.md,
// graph_resolution): with nothing set, a language that has a tool has its calls resolved type-based, and a
// language with none is built by name-based resolution, which the layer's note says. A workspace or a
// repo that sets name-based keeps it, and the repo's own setting wins. A layer built by name-based
// resolution before this default is rebuilt type-based, as any change of strategy is.
describe("the default strategy", () => {
  const NONE = { account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host: null, host_roles: null, base_branch: null, branching_strategy: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null } as const;

  function opened(dir: string): Store {
    const result = openProjectStore(dir, { create: true });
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
    expect(resolutionStrategyOf({ ...NONE, repos: { web: { base_branch: "main", graph_resolution: "name-based" } }, issue_sync: null }, "web")).toBe("name-based");
    expect(resolutionStrategyOf({ ...NONE, graph_resolution: "name-based", repos: { web: { base_branch: "main", graph_resolution: "type-based" } } }, "web")).toBe("type-based");
    expect(resolutionStrategyOf({ ...NONE, graph_resolution: "type-based", repos: { web: { base_branch: "main", graph_resolution: "name-based" } }, issue_sync: null }, "web")).toBe("name-based");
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
    const view = await openView(project, s, { repo: "web" });
    expect(view.freshness.resolution).toEqual({ strategy: "name-based", note: null });
    expect(new Set(edges(view.db, view.layer).map((r) => r.strategy))).toEqual(new Set(["name-based"]));
    view.db.close();
  });

  test("in one repo, TypeScript is resolved type-based and bash, which has none, by name-based resolution; the note says so", async () => {
    commit({
      ...CART,
      "scripts/deploy.sh": ["#!/bin/bash", "greet() {", "  echo hi", "}", "deploy() {", "  greet", "}", 'deploy "$@"', ""].join("\n"),
    });
    const s = opened(project);
    writeSetting(s, HUMAN, "base_branch", "main");
    const view = await openView(project, s);
    expect(view.freshness.resolution.strategy).toBe("type-based");
    expect(view.freshness.resolution.note).toContain("bash: no language tool");
    expect(layerNoteText(layerRow(view.db, BASE_LAYER)?.strategy_note ?? null)).toBe(view.freshness.resolution.note);
    const rows = edges(view.db, view.layer);
    expect(call(rows, "src/use.ts:checkout", "total")).toMatchObject({ dst: "src/cart.ts:Cart.total", strategy: "type-based" });
    const bash = rows.filter((r) => r.src.startsWith("scripts/"));
    expect(bash.find((r) => r.src === "scripts/deploy.sh:deploy" && r.dst_name === "greet")).toMatchObject({ dst: "scripts/deploy.sh:greet", strategy: "name-based" });
    expect(bash.every((r) => r.strategy === "name-based")).toBe(true);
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

  test("a graph that predates the strategy of each layer records it as built by name-based resolution, and is rebuilt", () => {
    const file = graphDbPath(project, null);
    mkdirSync(path.dirname(file), { recursive: true });
    const old = new Database(file, { create: true });
    old.run("CREATE TABLE layers (layer TEXT PRIMARY KEY, commit_sha TEXT NOT NULL, extractor INTEGER NOT NULL, built_at TEXT NOT NULL, files INTEGER NOT NULL DEFAULT 0, symbols INTEGER NOT NULL DEFAULT 0, edges INTEGER NOT NULL DEFAULT 0, unresolved INTEGER NOT NULL DEFAULT 0, unresolved_imports INTEGER NOT NULL DEFAULT 0, functions INTEGER NOT NULL DEFAULT 0, not_parsed INTEGER NOT NULL DEFAULT 0, not_read TEXT NOT NULL DEFAULT '{}')");
    old.run("CREATE TABLE edges (layer TEXT NOT NULL, src_id INTEGER NOT NULL, dst_id INTEGER, dst_name TEXT NOT NULL, kind TEXT NOT NULL, resolution TEXT NOT NULL, line INTEGER, hint TEXT, call_state TEXT)");
    old.run("INSERT INTO layers (layer, commit_sha, extractor, built_at) VALUES ('base', 'abc', 12, 'then')");
    old.run("PRAGMA user_version = 6");
    old.close();
    const db = openGraphDb(project, null);
    expect(layerRow(db, "base")?.strategy).toBe("name-based");
    db.close();
  });
});

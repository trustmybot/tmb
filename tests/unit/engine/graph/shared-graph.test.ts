// The one graph file tmb and the `code-graph` command share, a repo's .code-graph/graph.db, and the copy
// of an earlier tmb's graph into it. Runs against real git repositories and the pinned code-graph command.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  BASE_LAYER,
  buildLayer,
  featureLayer,
  graphDbPath,
  listAreas,
  listConcepts,
  listDatabases,
  oldGraphDbPath,
  openGraphDb,
  recordMiss,
  removeArea,
  taskLayer,
  upsertArea,
  upsertConcept,
  upsertDatabase,
} from "../../../../src/engine/graph/index.ts";
import { indexProject, openView } from "../../../../src/engine/workspace/fresh.ts";
import { oldGraphs } from "../../../../src/engine/workspace/old-graph.ts";
import { writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { git } from "../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";
import { makeWorkspaceRepo } from "../../../lib/workspace.ts";

setDefaultTimeout(60_000);

const HUMAN: Actor = { kind: "human" };
const FILES = {
  ".gitignore": ".tmb/\n",
  "docs/design.md": "# Design\n\n## Discounts\n\nHow a discount works.\n",
  "src/pricing/discount.ts": "export function applyDiscount(total: number) { return total * 0.9; }\n",
  "src/cart.ts": 'import { applyDiscount } from "./pricing/discount";\nexport function cartTotal() { return applyDiscount(10); }\n',
};

let project: string;
let store: Store;

function newProject(files: Record<string, string> = FILES): void {
  gitRepo(project, files, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "checks", ["true"]);
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-shared-")));
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

type Db = ReturnType<typeof openGraphDb>;

function withGraph<T>(use: (db: Db) => T, repo: string | null = null): T {
  const db = openGraphDb(project, repo);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

const refusedNot = <T extends object>(result: T): T => {
  if ("reason" in result) throw new Error(String((result as { reason: string }).reason));
  return result;
};

/** Writes one of each declaration into the repo's graph, as an agent would. */
function declare(db: Db, repoDir: string): void {
  const commit = git(repoDir, "rev-parse", "main");
  refusedNot(upsertArea(db, HUMAN, { name: "pricing", purpose: "Prices.", include: ["src/pricing"], exclude: [], placements: [{ path: "src/cart.ts", qualifiedName: "cartTotal" }] }, commit));
  refusedNot(upsertArea(db, HUMAN, { name: "discounts", purpose: "Discounts.", include: ["src/pricing/discount.ts"], exclude: [], parent: "pricing" }, commit));
  refusedNot(upsertArea(db, HUMAN, { name: "tests", purpose: "Test code here.", include: ["docs/**"], exclude: [] }, commit));
  const written = upsertConcept(db, HUMAN, { name: "Loyalty", kind: "flow", body: "The cart takes a discount.", anchors: [{ path: "src/cart.ts", qualifiedName: "cartTotal" }], designPage: "docs/design.md#discounts" }, { repoDir, commit });
  expect(written.concept).not.toBeNull();
  refusedNot(upsertDatabase(db, HUMAN, { name: "shop", purpose: "The shop.", include: ["db/**"] }));
  recordMiss(db, HUMAN, "code_graph_find", "coupon", "nothing");
  recordMiss(db, HUMAN, "code_graph_find", "coupon", "nothing");
}

/** What a graph declares, as a reader sees it. */
function declared(db: Db) {
  return {
    areas: listAreas(db).map((a) => [a.name, a.purpose, a.parent, a.include, a.exclude, a.placements.map((p) => `${p.path}#${p.qualifiedName}`)]).sort(),
    concepts: listConcepts(db).map((c) => [c.name, c.kind, c.body, c.designPage, c.anchors.map((a) => `${a.path}#${a.qualifiedName}`)]),
    databases: listDatabases(db).map((d) => [d.name, d.purpose, d.include, d.exclude]),
    misses: db.query("SELECT actor, lookup, query, detail FROM misses ORDER BY id").all(),
  };
}

/** Builds the repo's graph with its declarations, then moves it to where an earlier tmb kept it. */
async function makeOldGraph(repo: string | null = null, more: (db: Db) => void = () => {}) {
  const repoDir = repo === null ? project : path.join(project, repo);
  const db = openGraphDb(project, repo);
  let was: ReturnType<typeof declared>;
  try {
    await buildLayer(db, repoDir, git(repoDir, "rev-parse", "main"), BASE_LAYER);
    declare(db, repoDir);
    more(db);
    was = declared(db);
  } finally {
    db.close();
  }
  const old = oldGraphDbPath(project, repo);
  mkdirSync(path.dirname(old), { recursive: true });
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(`${graphDbPath(project, repo)}${suffix}`)) renameSync(`${graphDbPath(project, repo)}${suffix}`, `${old}${suffix}`);
  }
  rmSync(path.join(repoDir, ".code-graph"), { recursive: true });
  return was;
}

const read = async (repo?: string) => {
  const view = await openView(project, store, repo === undefined ? {} : { repo });
  view.db.close();
  return view.freshness;
};

/** The part of a read's warning about the old graph; a missing language tool warns too. */
const copyWarning = async (): Promise<string> => {
  const warning = (await read()).warning ?? "";
  return warning.includes("old code graph") ? warning : "";
};

const codeGraph = (cwd: string, ...args: string[]) => {
  const bin = Bun.resolveSync("@trustmybot/code-graph/package.json", import.meta.dir);
  const run = Bun.spawnSync([process.execPath, path.join(path.dirname(bin), "bin", "code-graph.js"), ...args], { cwd });
  return `${run.stdout.toString()}${run.stderr.toString()}`;
};

describe("the graph file", () => {
  test("is the one the code-graph command reads, in the repo and in a linked worktree, and nothing goes under .tmb", async () => {
    newProject();
    await indexProject(project, store, { rebuild: false });
    const worktree = path.join(project, ".tmb", "wt");
    git(project, "worktree", "add", "-q", "--detach", worktree, "main");
    expect(graphDbPath(project)).toBe(path.join(project, ".code-graph", "graph.db"));
    for (const cwd of [project, worktree]) expect(codeGraph(cwd, "find", "applyDiscount")).toContain("src/pricing/discount.ts");
    expect(existsSync(path.join(worktree, ".code-graph"))).toBe(false);
    expect(existsSync(path.join(project, ".tmb", "graph.db"))).toBe(false);
    expect(git(project, "status", "--porcelain")).toBe("");
  });
});

describe("an earlier tmb's graph", () => {
  test("has every declaration in the shared one after the first build, and one removed later does not return", async () => {
    newProject();
    const was = await makeOldGraph();
    expect(await copyWarning()).toBe("");
    expect(withGraph(declared)).toEqual(was);
    expect(oldGraphs(project)).toMatchObject([{ repo: null, done: true }]);
    expect(existsSync(oldGraphDbPath(project, null))).toBe(true);

    withGraph((db) => refusedNot(removeArea(db, "discounts")));
    await indexProject(project, store, { rebuild: true });
    await read();
    expect(withGraph((db) => listAreas(db).map((a) => a.name))).not.toContain("discounts");
    expect(withGraph(declared).misses).toEqual(was.misses);
  });

  test("of an older schema is upgraded and copied", async () => {
    newProject();
    const was = await makeOldGraph();
    const { Database } = await import("bun:sqlite");
    const old = new Database(oldGraphDbPath(project, null));
    old.run("ALTER TABLE files DROP COLUMN language");
    old.run("ALTER TABLE files DROP COLUMN language_type");
    old.run("PRAGMA user_version = 17");
    old.close();
    expect(await copyWarning()).toBe("");
    expect(withGraph(declared)).toEqual(was);
  });

  test("leaves a name the shared file holds, but not its unwritten tests area", async () => {
    newProject();
    await makeOldGraph();
    withGraph((db) => refusedNot(upsertDatabase(db, HUMAN, { name: "shop", purpose: "Ours.", include: ["other/**"] })));
    await read();
    const now = withGraph(declared);
    expect(now.databases).toEqual([["shop", "Ours.", ["other/**"], []]]);
    expect(now.areas.find(([name]) => name === "tests")).toContainEqual(["docs/**"]);
    expect(oldGraphs(project)[0]!.done).toBe(true);
  });

  test("a refused declaration is named with why, the rest are copied, and the copy is not done until it is written", async () => {
    newProject();
    await makeOldGraph(null, (db) => db.run("UPDATE concept_anchors SET qualified_name = 'gone'"));
    const { warning } = await read();
    expect(warning).toContain("concept Loyalty (not in the base branch: src/cart.ts#gone)");
    expect(warning).toContain(oldGraphDbPath(project, null));
    expect(withGraph(declared).areas.map(([name]) => name)).toEqual(["discounts", "pricing", "tests"]);
    expect(oldGraphs(project)[0]).toMatchObject({ done: false, refused: [{ what: "concept Loyalty" }] });

    // A copied area removed while the copy is unfinished stays removed.
    withGraph((db) => refusedNot(removeArea(db, "discounts")));
    withGraph((db) => upsertConcept(db, HUMAN, { name: "Loyalty", kind: "rule", body: "New.", anchors: [{ path: "src/cart.ts", qualifiedName: "cartTotal" }] }, { repoDir: project, commit: git(project, "rev-parse", "main") }));
    expect(await copyWarning()).toBe("");
    expect(oldGraphs(project)[0]!.done).toBe(true);
    expect(withGraph(declared).areas.map(([name]) => name)).toEqual(["pricing", "tests"]);
    expect(withGraph(declared).concepts[0]).toContain("New.");
  });

  test("that cannot be read is said, and fails no lookup", async () => {
    newProject();
    mkdirSync(path.join(project, ".tmb"), { recursive: true });
    writeFileSync(oldGraphDbPath(project, null), "not a database ".repeat(500));
    expect((await read()).warning).toContain("are not all copied");
    expect(oldGraphs(project)[0]!.done).toBe(false);
  });

  test("is copied once by two processes at once", async () => {
    newProject();
    const was = await makeOldGraph();
    // The file is there already: two processes making one new graph file at once is code-graph's to order.
    withGraph(() => {});
    const script = `
      const { openView } = await import(${JSON.stringify(path.resolve(import.meta.dir, "../../../../src/engine/workspace/fresh.ts"))});
      const { openProjectStore } = await import(${JSON.stringify(path.resolve(import.meta.dir, "../../../../src/engine/index.ts"))});
      const opened = openProjectStore(${JSON.stringify(project)}, { create: false });
      const view = await openView(${JSON.stringify(project)}, opened.store);
      view.db.close();
      process.stdout.write(String((view.freshness.warning ?? "").includes("old code graph")));`;
    const runs = [1, 2].map(() => Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" }));
    const ended = await Promise.all(runs.map(async (run) => [await new Response(run.stdout).text(), await run.exited]));
    expect(ended).toEqual([["false", 0], ["false", 0]]);
    expect(withGraph(declared)).toEqual(was);
    expect(oldGraphs(project)[0]!.done).toBe(true);
  });

  test("in a workspace goes to each repo's own folder, and no tracked file changes", async () => {
    mkdirSync(path.join(project, "work"));
    const scratch = project;
    project = path.join(scratch, "work");
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
    const names = ["one", "two"];
    for (const name of names) makeWorkspaceRepo(scratch, project, name, "main", FILES);
    writeSetting(store, HUMAN, "repos", Object.fromEntries(names.map((name) => [name, { base_branch: "main", checks: ["true"] }])));
    try {
      const was = await makeOldGraph("two");
      for (const name of names) await read(name);
      for (const name of names) {
        expect(graphDbPath(project, name)).toBe(path.join(project, name, ".code-graph", "graph.db"));
        expect(existsSync(graphDbPath(project, name))).toBe(true);
        expect(git(path.join(project, name), "status", "--porcelain")).toBe("");
      }
      expect(withGraph(declared, "two")).toEqual(was);
      expect(withGraph(declared, "one").concepts).toEqual([]);
      expect(oldGraphs(project)).toMatchObject([{ repo: "two", done: true }]);
    } finally {
      project = scratch;
    }
  });
});

describe("layers", () => {
  test("one of an id the record does not hold stays, and one it holds as ended goes", async () => {
    newProject();
    await indexProject(project, store, { rebuild: false });
    store.createFeature(HUMAN, { name: "feat/done", repo: null, baseBranch: "main", baseCommit: git(project, "rev-parse", "main") } as never);
    const ended = store.findFeature("feat/done")!;
    store.updateFeature(HUMAN, ended.id, { state: "merged" });
    const unknown = [featureLayer("elsewhere"), taskLayer("elsewhere")];
    const db = openGraphDb(project);
    try {
      for (const layer of [...unknown, featureLayer(ended.id)]) await buildLayer(db, project, git(project, "rev-parse", "main"), layer);
    } finally {
      db.close();
    }
    await read();
    const layers = withGraph((graph) => (graph.query("SELECT layer FROM layers ORDER BY layer").all() as { layer: string }[]).map((row) => row.layer));
    expect(layers).toEqual([BASE_LAYER, ...unknown]);
  });
});

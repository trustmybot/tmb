// The one graph file tmb and the `code-graph` command share, a repo's .code-graph/graph.db, and the copy
// of an earlier tmb's graph into it. Runs against real git repositories and the pinned code-graph command.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openGraphDb as openCodeGraphDb } from "@trustmybot/code-graph";
import {
  BASE_LAYER,
  buildLayer,
  featureLayer,
  GRAPH_SCHEMA_VERSION,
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
import type { Store } from "../../../../src/engine/record/index.ts";
import { git } from "../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";
import { makeWorkspaceRepo } from "../../../lib/workspace.ts";

setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;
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
  refusedNot(upsertArea(db, HUMAN, { name: "pricing", purpose: "Prices.", include: ["src/pricing"], exclude: [], symbols: [{ path: "src/cart.ts", qualifiedName: "cartTotal" }] }, commit));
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
    areas: listAreas(db).map((a) => [a.name, a.purpose, a.parent, a.include, a.exclude, a.symbols.map((p) => `${p.path}#${p.qualifiedName}`)]).sort(),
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

/** Writes into the old file as a session on an older tmb does, making it when it is not there. */
async function olderTmb<T>(use: (db: Db) => T | Promise<T>): Promise<T> {
  const db = openCodeGraphDb(project, null, { program: "tmb", dataDir: ".tmb" });
  try {
    return await use(db);
  } finally {
    db.close();
  }
}

/** What doctor finds the shared graph lacks of the project's one old graph, each by name. */
const lacked = () => oldGraphs(project, null)[0]!.lacks?.map(({ what, differs }) => (differs ? `${what} differs` : what)) ?? null;
const names = (db: Db) => listAreas(db).map((area) => area.name).sort();
const writeArea = (db: Db, name: string, purpose: string) => refusedNot(upsertArea(db, HUMAN, { name, purpose, include: ["src/pricing"], exclude: [], symbols: [{ path: "src/cart.ts", qualifiedName: "cartTotal" }] }, git(project, "rev-parse", "main")));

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
    expect(oldGraphs(project, null)).toMatchObject([{ repo: null, orphan: false, lacks: [] }]);
    expect(existsSync(oldGraphDbPath(project, null))).toBe(true);

    withGraph((db) => refusedNot(removeArea(db, "discounts")));
    withGraph((db) => writeArea(db, "tests", "Rewritten."));
    await indexProject(project, store, { rebuild: true });
    await read();
    expect(withGraph((db) => listAreas(db).map((a) => a.name))).not.toContain("discounts");
    expect(withGraph(declared).misses).toEqual(was.misses);
  });

  test("is copied again into a shared graph deleted and built again, and nothing of it is known before that", async () => {
    newProject();
    const was = await makeOldGraph();
    await read();
    rmSync(path.join(project, ".code-graph"), { recursive: true });

    // Built again by the code-graph command or an index, with no lookup by tmb yet.
    const db = openGraphDb(project);
    try {
      await buildLayer(db, project, git(project, "rev-parse", "main"), BASE_LAYER);
    } finally {
      db.close();
    }
    expect(lacked()).toBeNull();

    expect(await copyWarning()).toBe("");
    expect(withGraph(declared)).toEqual(was);
    expect(lacked()).toEqual([]);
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

  // Schema 30, of code-graph 0.1.0-dev.41.gh114, is this one without the column edges.type_only.
  const toPreviousSchema = async (file: string): Promise<void> => {
    const { Database } = await import("bun:sqlite");
    const db = new Database(file);
    db.run("ALTER TABLE edges DROP COLUMN type_only");
    db.run("PRAGMA user_version = 30");
    db.close();
  };

  test("of the previous code-graph is copied with its areas, their symbols and its concepts", async () => {
    newProject();
    const was = await makeOldGraph();
    await toPreviousSchema(oldGraphDbPath(project, null));
    expect(await copyWarning()).toBe("");
    const now = withGraph(declared);
    expect(now).toEqual(was);
    expect(now.areas).toContainEqual(["pricing", "Prices.", null, ["src/pricing"], [], ["src/cart.ts#cartTotal"]]);
    expect(now.concepts).toEqual([["Loyalty", "flow", "The cart takes a discount.", "docs/design.md#discounts", ["src/cart.ts#cartTotal"]]]);
  });

  test("a shared graph the previous code-graph made keeps its areas, their symbols and its concepts", async () => {
    newProject();
    await indexProject(project, store, { rebuild: false });
    const was = withGraph((db) => {
      declare(db, project);
      return declared(db);
    });
    await toPreviousSchema(graphDbPath(project));
    await read();
    expect(withGraph(declared)).toEqual(was);
    expect(was.areas).toContainEqual(["pricing", "Prices.", null, ["src/pricing"], [], ["src/cart.ts#cartTotal"]]);
  });

  // A mark as this build writes it but for the schema, and one as a build that did not count the schema wrote it.
  test.each([["that counts the schema", ` schema ${GRAPH_SCHEMA_VERSION - 1}`], ["from before the schema was counted", ""]])("already copied, with a mark %s, is upgraded by the next lookup once the graph schema went up, though neither it nor the base moved", async (_which, counted) => {
    newProject();
    await makeOldGraph();
    await read();
    const file = oldGraphDbPath(project, null);
    const { Database } = await import("bun:sqlite");
    const schemaOf = (): number => {
      const db = new Database(file);
      try {
        return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
      } finally {
        db.close();
      }
    };
    const old = new Database(file);
    old.run("PRAGMA user_version = 17");
    old.close();
    withGraph((db) => refusedNot(removeArea(db, "discounts")));
    // The mark says the file and the base are as they are now.
    const stamps = [file, `${file}-wal`].map((part) => {
      const stat = statSync(part, { bigint: true, throwIfNoEntry: false });
      return stat === undefined || stat.size === 0n ? "" : `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
    });
    const mark = JSON.parse(readFileSync(`${file}.copied.json`, "utf8")) as object;
    writeFileSync(`${file}.copied.json`, JSON.stringify({ ...mark, at: `${git(project, "rev-parse", "main")} ${stamps.join(" ")}${counted}` }));
    expect(oldGraphs(project, null)).toMatchObject([{ lacks: null, problem: null, upgradeDue: true }]);

    expect(await copyWarning()).toBe("");
    expect(schemaOf()).toBe(GRAPH_SCHEMA_VERSION);
    // The mark still holds: what was removed since the copy stays removed.
    expect(withGraph(names)).not.toContain("discounts");
    expect(lacked()).toEqual(["area discounts"]);
  });

  test("copies an area with its search words, and names them apart from its purpose when they are lacked", async () => {
    newProject();
    await makeOldGraph(null, (db) => writeArea(db, "stock", "What is left\n\nAlso asked as: inventory, warehouse"));
    const stock = () => withGraph((db) => listAreas(db).find(({ name }) => name === "stock"));
    expect(await copyWarning()).toBe("");
    expect(stock()).toMatchObject({ purpose: "What is left", searchTerms: "inventory, warehouse" });
    withGraph((db) => refusedNot(removeArea(db, "stock")));
    expect(oldGraphs(project, null)[0]!.lacks).toMatchObject([{ what: "area stock", reads: expect.stringMatching(/^purpose What is left; search terms inventory, warehouse; include /) }]);
  });

  test("leaves a name the shared file holds, but not its unwritten tests area", async () => {
    newProject();
    await makeOldGraph();
    withGraph((db) => refusedNot(upsertDatabase(db, HUMAN, { name: "shop", purpose: "Ours.", include: ["other/**"] })));
    await read();
    const now = withGraph(declared);
    expect(now.databases).toEqual([["shop", "Ours.", ["other/**"], []]]);
    expect(now.areas.find(([name]) => name === "tests")).toContainEqual(["docs/**"]);
    expect(lacked()).toEqual(["database shop differs"]);
  });

  test("a refused declaration is named with why, the rest are copied, and the copy is not done until it is written", async () => {
    newProject();
    await makeOldGraph(null, (db) => db.run("UPDATE concept_anchors SET qualified_name = 'gone'"));
    const { warning } = await read();
    expect(warning).toContain("concept Loyalty (not in the base branch: src/cart.ts#gone)");
    expect(warning).toContain(oldGraphDbPath(project, null));
    expect(withGraph(declared).areas.map(([name]) => name)).toEqual(["discounts", "pricing", "tests"]);
    expect(lacked()).toEqual(["concept Loyalty"]);

    // A copied area removed while the copy is unfinished stays removed.
    withGraph((db) => refusedNot(removeArea(db, "discounts")));
    withGraph((db) => upsertConcept(db, HUMAN, { name: "Loyalty", kind: "rule", body: "New.", anchors: [{ path: "src/cart.ts", qualifiedName: "cartTotal" }] }, { repoDir: project, commit: git(project, "rev-parse", "main") }));
    expect(await copyWarning()).toBe("");
    // Doctor names what the shared graph does not hold as the old one says it, settled or not.
    expect(lacked()).toEqual(["area discounts", "concept Loyalty differs"]);
    expect(withGraph(declared).areas.map(([name]) => name)).toEqual(["pricing", "tests"]);
    expect(withGraph(declared).concepts[0]).toContain("New.");
  });

  test("keeps what an older tmb writes into it after the copy until the next lookup has carried it over", async () => {
    newProject();
    await makeOldGraph();
    await read();
    await olderTmb((db) => {
      writeArea(db, "late", "Late.");
      refusedNot(upsertDatabase(db, HUMAN, { name: "audit", purpose: "Audit.", include: ["audit/**"] }));
      upsertConcept(db, HUMAN, { name: "Refunds", kind: "rule", body: "No refunds.", anchors: [{ path: "src/cart.ts", qualifiedName: "cartTotal" }] }, { repoDir: project, commit: git(project, "rev-parse", "main") });
      recordMiss(db, HUMAN, "code_graph_find", "coupon", "nothing");
    });
    expect(lacked()).toEqual(["area late", "concept Refunds", "database audit", "miss code_graph_find coupon"]);

    expect(await copyWarning()).toBe("");
    const now = withGraph(declared);
    expect(withGraph(names)).toContain("late");
    expect(now.databases.map(([name]) => name)).toContain("audit");
    expect(now.concepts.map(([name]) => name)).toContain("Refunds");
    expect(now.misses).toHaveLength(3);
    expect(lacked()).toEqual([]);
  });

  test("names one changed there after its copy, keeps the file, and writes it over nothing", async () => {
    newProject();
    await makeOldGraph();
    await read();
    withGraph((db) => refusedNot(removeArea(db, "discounts")));
    await olderTmb((db) => {
      writeArea(db, "pricing", "Changed.");
      refusedNot(upsertArea(db, HUMAN, { name: "discounts", purpose: "Changed too.", include: ["src/pricing/discount.ts"], exclude: [], parent: "pricing" }, git(project, "rev-parse", "main")));
    });
    const warning = await copyWarning();
    expect(warning).toContain('area pricing (changed in the old graph after its copy, which now says ["Changed.",');
    expect(warning).toContain('area discounts (changed in the old graph after its copy, which now says ["Changed too.","pricing",');
    expect(warning).toContain("write it there as the old graph now says it");
    expect(warning).toContain(`delete ${oldGraphDbPath(project, null)} by hand`);
    expect(withGraph(declared).areas.find(([name]) => name === "pricing")![1]).toBe("Prices.");
    expect(withGraph(names)).not.toContain("discounts");
    expect(existsSync(oldGraphDbPath(project, null))).toBe(true);

    // Written in the shared graph as the old one says it, it is carried over.
    withGraph((db) => writeArea(db, "pricing", "Changed."));
    expect(await copyWarning()).not.toContain("area pricing");
    expect(lacked()).toEqual(["area discounts"]);
  });

  test("names what the shared graph, restored from before the copy, no longer holds, and no lookup brings it back", async () => {
    newProject();
    const was = await makeOldGraph();
    const db = openGraphDb(project);
    try {
      await buildLayer(db, project, git(project, "rev-parse", "main"), BASE_LAYER);
    } finally {
      db.close();
    }
    const backup = path.join(project, "backup.db");
    copyFileSync(graphDbPath(project), backup);
    await read();
    expect(withGraph(declared)).toEqual(was);
    expect(lacked()).toEqual([]);

    for (const suffix of ["-wal", "-shm"]) rmSync(`${graphDbPath(project)}${suffix}`, { force: true });
    copyFileSync(backup, graphDbPath(project));
    // The base moving has the next lookup compare again.
    git(project, "commit", "-qm", "second", "--allow-empty");
    expect(await copyWarning()).toBe("");
    expect(withGraph(names)).toEqual(["tests"]);
    expect(withGraph(declared).concepts).toEqual([]);
    expect(lacked()).toEqual(["area tests", "area pricing", "area discounts", "concept Loyalty", "database shop", "miss code_graph_find coupon", "miss code_graph_find coupon"]);
  });

  test("has doctor name one written in both graphs after the copy, with another text in each", async () => {
    newProject();
    await makeOldGraph();
    await read();
    withGraph((db) => writeArea(db, "late", "Shared."));
    await olderTmb((db) => writeArea(db, "late", "Old."));
    expect(lacked()).toEqual(["area late differs"]);
  });

  test("has doctor name one the shared graph, put back to a point after the copy, holds as before", async () => {
    newProject();
    await makeOldGraph();
    await read();
    const aside = path.join(project, "aside.db");
    copyFileSync(graphDbPath(project), aside);
    await olderTmb((db) => writeArea(db, "pricing", "Changed."));
    withGraph((db) => writeArea(db, "pricing", "Changed."));
    expect(await copyWarning()).toBe("");
    for (const suffix of ["-wal", "-shm"]) rmSync(`${graphDbPath(project)}${suffix}`, { force: true });
    copyFileSync(aside, graphDbPath(project));
    expect(lacked()).toEqual(["area pricing differs"]);
  });

  test("made again after it was deleted is compared afresh, and what was removed from the shared graph stays removed", async () => {
    newProject();
    await makeOldGraph();
    await read();
    withGraph((db) => refusedNot(removeArea(db, "discounts")));
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${oldGraphDbPath(project, null)}${suffix}`, { force: true });

    await olderTmb(async (db) => {
      await buildLayer(db, project, git(project, "rev-parse", "main"), BASE_LAYER);
      declare(db, project);
      writeArea(db, "late", "Late.");
    });
    expect(lacked()).toEqual(["area late", "area discounts"]);
    expect(await copyWarning()).toBe("");
    expect(withGraph(names)).toEqual(["late", "pricing", "tests"]);
    expect(lacked()).toEqual(["area discounts"]);
  });

  test("is not opened by a lookup while neither it nor the base has moved", async () => {
    newProject();
    await makeOldGraph(null, (db) => db.run("UPDATE concept_anchors SET qualified_name = 'gone'"));
    await read();
    const old = oldGraphDbPath(project, null);
    // Takes the right to open it away, which moves neither its size nor its time of writing.
    chmodSync(old, 0o000);
    try {
      expect(await copyWarning()).toContain("concept Loyalty (not in the base branch");
    } finally {
      chmodSync(old, 0o644);
    }
    // The base moving is what has the refused one tried again.
    writeFileSync(path.join(project, "src", "cart.ts"), `${FILES["src/cart.ts"]}export function gone() {}\n`);
    git(project, "commit", "-qam", "gone");
    expect(await copyWarning()).toBe("");
    expect(withGraph(declared).concepts.map(([name]) => name)).toEqual(["Loyalty"]);
  });

  test("that cannot be read is said, and fails no lookup", async () => {
    newProject();
    mkdirSync(path.join(project, ".tmb"), { recursive: true });
    writeFileSync(oldGraphDbPath(project, null), "not a database ".repeat(500));
    expect((await read()).warning).toContain("are not all copied");
    expect(lacked()).toBeNull();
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
    expect(lacked()).toEqual([]);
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
      expect(oldGraphs(project, names)).toMatchObject([{ repo: "two", orphan: false, lacks: [] }]);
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

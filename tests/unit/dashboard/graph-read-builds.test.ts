// The builds a page's read starts: a read never builds in the request. One of a repo with no graph
// asks for its build and answers at once that it is being built; one of a repo whose graph is behind
// answers from it and asks for the build; and no build of one repo holds up a read of another.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commitFiles, gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { built, graphDashboard, heldRunner } from "./graph-dashboard.ts";
import { insertGraph } from "./graph-rows.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let record: TestRecord;
let commits: Record<string, string>;

beforeEach(() => {
  record = openRecord({ graph_resolution: "name-based" });
  commits = {};
  for (const repo of ["api", "docs", "shop"]) commits[repo] = gitRepo(path.join(record.dir, repo), { "a.txt": `${repo}\n` });
  record.set("repos", { api: { base_branch: "main" }, docs: { base_branch: "main" }, shop: { base_branch: "main" } });
});

afterEach(() => record.close());

/** Gives `repo` an empty graph, as a build at `commit` leaves it. */
function buildAt(repo: string, commit = commits[repo]!): void {
  const db = record.openGraph(repo);
  insertGraph(db, { files: {} });
  db.close();
  record.builtAt(commit, repo);
}

const tree = (repo: string) => `/api/graph/tree?path=.&repo=${repo}`;
type Answer = { error?: string; message?: string; commit?: string; build?: { state: string; since: string } };

describe("a read of a repo with no graph", () => {
  test("starts its build and answers building at once; its other reads, its button and all join that one build", async () => {
    const { runner, calls, nextStart, repos } = heldRunner();
    const { get, post, buildOf } = graphDashboard(record, runner);
    const started = nextStart();
    const read = await get(tree("shop"));
    expect(read.status).toBe(409);
    expect(await read.json()).toMatchObject({ error: "building", build: { repo: "shop", state: "running", since: expect.any(String), target: commits.shop } });
    await started;
    expect(((await (await get("/api/graph/files?repo=shop")).json()) as Answer).build).toMatchObject({ state: "running", since: expect.any(String), target: commits.shop });
    await Promise.all([post({ repo: "shop" }), post({ all: true })]);
    expect((await buildOf("shop")).state).toBe("running");
    buildAt("shop");
    calls[0]!.end(built("shop"));
    await Bun.sleep(0);
    expect((await buildOf("shop")).state).toBe("succeeded");
    expect((await get(tree("shop"))).status).toBe(200);
    calls[1]!.end(built("api"));
    await Bun.sleep(0);
    calls[2]!.end(built("docs"));
    await Bun.sleep(0);
    expect(repos()).toEqual(["shop", "api", "docs"]);
  });

  test("waits behind another repo's build as queued, and is built next", async () => {
    const { runner, calls, nextStart, repos } = heldRunner();
    const { get } = graphDashboard(record, runner);
    await get(tree("api"));
    expect(((await (await get(tree("shop"))).json()) as Answer).build).toMatchObject({ state: "queued", since: expect.any(String) });
    const started = nextStart();
    calls[0]!.end(built("api"));
    await started;
    expect(((await (await get(tree("shop"))).json()) as Answer).build).toMatchObject({ state: "running" });
    expect(repos()).toEqual(["api", "shop"]);
  });

  test("whose build failed says why and starts no other, until the base branch moves or the Human asks", async () => {
    const { runner, calls, nextStart } = heldRunner();
    const { get, post } = graphDashboard(record, runner);
    let started = nextStart();
    await get(tree("shop"));
    await started;
    calls[0]!.end({ exitCode: 1, stderr: "disk full" });
    await Bun.sleep(0);
    expect(await (await get(tree("shop"))).json()).toEqual({ error: "not_indexed", message: "the code graph of shop is not built yet: disk full" });
    expect(calls).toHaveLength(1);

    started = nextStart();
    await post({ repo: "shop" });
    await started;
    calls[1]!.end({ exitCode: 1, stderr: "disk full" });
    await Bun.sleep(0);
    commitFiles(path.join(record.dir, "shop"), { "b.txt": "b\n" }, "second");
    started = nextStart();
    expect(((await (await get(tree("shop"))).json()) as Answer).error).toBe("building");
    await started;
    expect(calls).toHaveLength(3);
  });
});

describe("a read of a repo with a graph", () => {
  test("answers from it while another repo is built, and while its own is", async () => {
    buildAt("api");
    const { runner, calls, nextStart } = heldRunner();
    const { get, post } = graphDashboard(record, runner);
    let started = nextStart();
    await get(tree("shop"));
    await started;
    const read = await get(tree("api"));
    expect(read.status).toBe(200);
    expect(((await read.json()) as Answer).commit).toBe(commits.api!);
    expect(calls).toHaveLength(1);
    await post({ repo: "api" });
    started = nextStart();
    calls[0]!.end(built("shop"));
    await started;
    expect((await get(tree("api"))).status).toBe(200);
  });

  test("that is behind the base branch answers at its own commit and starts one build; the status says so", async () => {
    buildAt("api");
    const moved = commitFiles(path.join(record.dir, "api"), { "b.txt": "b\n" }, "second");
    const began = Date.UTC(2026, 11, 23, 9, 30, 0);
    const { runner, calls, nextStart } = heldRunner();
    const { get } = graphDashboard(record, runner, () => began);
    const started = nextStart();
    for (let read = 0; read < 2; read++) expect(((await (await get(tree("api"))).json()) as Answer).commit).toBe(commits.api!);
    await started;
    const status = async () => (await get("/api/graph/status?repo=api")).json();
    expect(await status()).toEqual({ commit: commits.api, rebuilding: true, since: new Date(began).toISOString(), target: moved, due: true });
    buildAt("api", moved);
    calls[0]!.end(built("api"));
    await Bun.sleep(0);
    expect(await status()).toEqual({ commit: moved, rebuilding: false, since: null, target: moved, due: false });
    expect(((await (await get(tree("api"))).json()) as Answer).commit).toBe(moved);
    expect(calls).toHaveLength(1);
  });

  test("a build that ends and leaves the graph behind is not started again by the next read, unless the graph is gone since", async () => {
    buildAt("api", "c0ffee");
    const { runner, calls, nextStart } = heldRunner();
    const { get } = graphDashboard(record, runner);
    const started = nextStart();
    await get(tree("api"));
    await started;
    calls[0]!.end(built("api"));
    await Bun.sleep(0);
    expect((await get(tree("api"))).status).toBe(200);
    await Bun.sleep(20);
    expect(calls).toHaveLength(1);
    rmSync(path.dirname(record.graphFile("api")), { recursive: true });
    expect(((await (await get(tree("api"))).json()) as Answer).error).toBe("building");
    expect(calls).toHaveLength(2);
  });
});

describe("the repo cards", () => {
  test("tell a repo whose graph is only at the old place from one never indexed, and leave that file there", async () => {
    const old = path.join(record.dir, ".tmb", "graphs", "docs.db");
    mkdirSync(path.dirname(old), { recursive: true });
    writeFileSync(old, "an earlier tmb's graph");
    buildAt("api");
    const { runner, calls } = heldRunner();
    const { get } = graphDashboard(record, runner);
    const cards = async () => ((await (await get("/api/graph/repo-cards")).json()) as { repos: { repo: string; state: string }[] }).repos;
    const [api, docs, shop] = await cards();
    expect(api).toMatchObject({ repo: "api", state: "indexed" });
    expect(docs).toEqual({ repo: "docs", state: "old_place", file: path.join(".tmb", "graphs", "docs.db") } as never);
    expect(shop).toEqual({ repo: "shop", state: "not_indexed" });
    expect(calls).toHaveLength(0);
    buildAt("docs");
    expect((await cards())[1]).toMatchObject({ repo: "docs", state: "indexed" });
    expect(existsSync(old)).toBe(true);
  });
});

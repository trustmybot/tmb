// While a real build runs in its own process, the dashboard's reads answer: the first read of a repo
// with no graph says at once that it is being built, a read of a graph that is behind answers from it
// as last built, and the status says a build runs. The graph a build leaves is current until the
// resolution strategy changes.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { childIndexer, GraphBuilds, GraphReads, type GraphStatus } from "../../../src/dashboard/graph/index.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import { openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { git } from "../../lib/git.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { onceBuilt } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PORT = 4323;
/** Files in the graph: enough that the build outlasts the reads made while it runs. */
const FILES = 400;
/** The longest a graph read may take, whatever is being built. */
const ANSWER_MS = 2_000;
const SELF = [process.execPath, `--config=${path.join(REPO_ROOT, "bunfig.toml")}`, path.join(REPO_ROOT, "src", "cli", "index.ts")];

function source(index: number): string {
  const lines = [`export function f${index}(n: number): number {`, "  let total = n;"];
  for (let i = 0; i < 40; i++) lines.push(`  total += ${i} * n;`);
  lines.push("  return total;", "}", "");
  return lines.join("\n");
}

describe("the dashboard during a real rebuild", () => {
  let project: string;
  let store: Store;

  beforeAll(() => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-graph-rebuild-")));
    git(project, "init", "-q", "-b", "main");
    mkdirSync(path.join(project, "src"), { recursive: true });
    writeFileSync(path.join(project, "src/first.ts"), source(0));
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

  function dashboard() {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    const routes = new DashboardRoutes(store, HUMAN, {} as never, guard, new GraphReads(project, store, guard, new GraphBuilds(project, store, childIndexer(project, undefined, () => SELF))), {} as never, {} as never).table(null);
    const request = (route: string) => Object.assign(new Request(`http://${HOST}:${PORT}${route}`, { headers: { host: `${HOST}:${PORT}` } }), { params: {} });
    const tree = async () => routes["/api/graph/tree"](request("/api/graph/tree"));
    const status = async () => (await routes["/api/graph/status"](request("/api/graph/status")).json()) as GraphStatus;
    const ended = async () => {
      while ((await status()).rebuilding) await Bun.sleep(20);
    };
    return { tree, status, ended };
  }

  test("the first read says at once that the graph is being built, and a read of a graph that is behind answers as last built", async () => {
    const { tree, status, ended } = dashboard();
    const first = git(project, "rev-parse", "HEAD");
    const asked = performance.now();
    const building = await tree();
    expect(performance.now() - asked).toBeLessThan(ANSWER_MS);
    expect([building.status, ((await building.json()) as { error: string }).error]).toEqual([409, "building"]);
    const built = await onceBuilt(tree);
    expect([built.status, ((await built.json()) as { commit: string }).commit]).toEqual([200, first]);
    // The graph answers a moment before its build's process exits, and a read made in between joins that build.
    await ended();

    for (let i = 1; i <= FILES; i++) writeFileSync(path.join(project, `src/m${i}.ts`), source(i));
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "many files");
    const head = git(project, "rev-parse", "HEAD");
    const behindAsked = performance.now();
    const behind = await tree();
    expect(performance.now() - behindAsked).toBeLessThan(ANSWER_MS);
    expect([behind.status, ((await behind.json()) as { commit: string }).commit]).toEqual([200, first]);
    await Bun.sleep(0);
    expect(await status()).toMatchObject({ rebuilding: true, since: expect.any(String), target: head });
    await ended();
    expect(await status()).toEqual({ commit: head, rebuilding: false, since: null, target: head, due: false });
    expect(((await (await tree()).json()) as { commit: string }).commit).toBe(head);
  });

  test("a built graph is current: a read of it starts no build, until the resolution strategy changes at the same commit", async () => {
    const { tree, status, ended } = dashboard();
    const head = git(project, "rev-parse", "HEAD");
    expect((await tree()).status).toBe(200);
    await Bun.sleep(0);
    expect(await status()).toEqual({ commit: head, rebuilding: false, since: null, target: head, due: false });

    writeSetting(store, HUMAN, "graph_resolution", "type-based");
    const changed = dashboard();
    expect(await changed.status()).toEqual({ commit: head, rebuilding: false, since: null, target: head, due: true });
    // Back to the strategy the graph was built by before the read, so the read starts no build.
    writeSetting(store, HUMAN, "graph_resolution", "name-based");
    expect((await tree()).status).toBe(200);
    await ended();
    expect((await dashboard().status()).due).toBe(false);
  });
});

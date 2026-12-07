// The Code page's graph status: GET /api/graph/status answers the commit the graph is at, and while
// a read rebuilds the graph after the base branch moved, that a rebuild runs and its target commit,
// without waiting for the rebuild.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GraphReads, type GraphStatus } from "../../../src/dashboard/graph/index.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import { openProjectStore, openView, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { git } from "../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PORT = 4322;

function write(project: string, name: string, text: string): void {
  mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
  writeFileSync(path.join(project, name), text);
}

describe("the graph's status", () => {
  let project: string;
  let store: Store;

  beforeAll(() => {
    project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-graph-status-")));
    git(project, "init", "-q", "-b", "main");
    write(project, "src/a.ts", "export function a(): number {\n  return 1;\n}\n");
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

  /** GET `route` through the dashboard's routes over `reads`. */
  const getter = (reads: GraphReads, guard: RequestGuard) => {
    const routes = new DashboardRoutes(store, HUMAN, {} as never, guard, reads, {} as never, {} as never).table(null);
    return (route: "/api/graph/status" | "/api/graph/tree") =>
      routes[route](Object.assign(new Request(`http://${HOST}:${PORT}${route}`, { headers: { host: `${HOST}:${PORT}` } }), { params: {} }));
  };

  test("answers at once while a read is rebuilding the graph, then the new commit once it is done", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    const plain = getter(new GraphReads(project, store, guard), guard);
    const first = git(project, "rev-parse", "HEAD");
    // Never built yet: the graph is at no commit, and no rebuild runs.
    expect(await (await plain("/api/graph/status")).json()).toEqual({ commit: null, rebuilding: false, target: first });
    expect((await plain("/api/graph/tree")).status).toBe(200);
    expect(await (await plain("/api/graph/status")).json()).toEqual({ commit: first, rebuilding: false, target: first });

    // The base branch moves on: the next read rebuilds the graph, held open here until the test lets it go on.
    write(project, "src/b.ts", "export function b(): number {\n  return 2;\n}\n");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "second");
    const second = git(project, "rev-parse", "HEAD");
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered = () => {};
    const inRead = new Promise<void>((resolve) => (entered = resolve));
    const get = getter(
      new GraphReads(project, store, guard, async (...args) => {
        entered();
        await held;
        return openView(...args);
      }),
      guard,
    );
    const read = get("/api/graph/tree");
    await inRead;
    expect(await (await get("/api/graph/status")).json()).toEqual({ commit: first, rebuilding: true, target: second });
    release();
    expect((await read).status).toBe(200);
    expect(await (await get("/api/graph/status")).json()).toEqual({ commit: second, rebuilding: false, target: second });
  });

  test("a read of a graph already at the base branch is no rebuild", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    let seen: GraphStatus | null = null;
    const reads: GraphReads = new GraphReads(project, store, guard, async (...args) => {
      seen = (await reads.status(Object.assign(new Request(`http://${HOST}:${PORT}/api/graph/status`, { headers: { host: `${HOST}:${PORT}` } }), { params: {} })).json()) as GraphStatus;
      return openView(...args);
    });
    const routes = new DashboardRoutes(store, HUMAN, {} as never, guard, reads, {} as never, {} as never).table(null);
    const res = await routes["/api/graph/tree"](Object.assign(new Request(`http://${HOST}:${PORT}/api/graph/tree`, { headers: { host: `${HOST}:${PORT}` } }), { params: {} }));
    expect(res.status).toBe(200);
    expect(seen).not.toBeNull();
    expect(seen!.rebuilding).toBe(false);
  });
});

// The Code page's graph status: GET /api/graph/status answers the commit the graph is at, and while
// a read rebuilds the graph after the base branch moved, that a rebuild runs and its target commit,
// without waiting for the rebuild.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GraphReads, type GraphStatus, STATUS_CACHE_MS } from "../../../src/dashboard/graph/index.ts";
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
    expect(await (await plain("/api/graph/status")).json()).toEqual({ commit: null, rebuilding: false, since: null, target: first, due: true });
    expect((await plain("/api/graph/tree")).status).toBe(200);
    expect(await (await plain("/api/graph/status")).json()).toEqual({ commit: first, rebuilding: false, since: null, target: first, due: false });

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
    expect(await (await get("/api/graph/status")).json()).toEqual({ commit: first, rebuilding: true, since: expect.any(String), target: second, due: true });
    release();
    expect((await read).status).toBe(200);
    expect(await (await get("/api/graph/status")).json()).toEqual({ commit: second, rebuilding: false, since: null, target: second, due: false });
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

  /** GET /api/graph/status of `reads`. */
  const statusOf = async (reads: GraphReads) =>
    (await reads.status(Object.assign(new Request(`http://${HOST}:${PORT}/api/graph/status`, { headers: { host: `${HOST}:${PORT}` } }), { params: {} })).json()) as GraphStatus;

  test("a change of resolution strategy at the same commit is a rebuild coming, and a read of it reports the rebuild while it runs", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    const head = git(project, "rev-parse", "HEAD");
    expect((await getter(new GraphReads(project, store, guard), guard)("/api/graph/tree")).status).toBe(200);
    expect(await statusOf(new GraphReads(project, store, guard))).toEqual({ commit: head, rebuilding: false, since: null, target: head, due: false });

    writeSetting(store, HUMAN, "graph_resolution", "type-based");
    try {
      expect(await statusOf(new GraphReads(project, store, guard))).toEqual({ commit: head, rebuilding: false, since: null, target: head, due: true });
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let entered = () => {};
      const inRead = new Promise<void>((resolve) => (entered = resolve));
      const reads = new GraphReads(project, store, guard, async (...args) => {
        entered();
        await held;
        return openView(...args);
      });
      const read = getter(reads, guard)("/api/graph/tree");
      await inRead;
      expect(await statusOf(reads)).toEqual({ commit: head, rebuilding: true, since: expect.any(String), target: head, due: true });
      // Back to the strategy the graph was built by before the read goes on, so the read builds nothing.
      writeSetting(store, HUMAN, "graph_resolution", "name-based");
      release();
      expect((await read).status).toBe(200);
    } finally {
      writeSetting(store, HUMAN, "graph_resolution", "name-based");
    }
    expect(await statusOf(new GraphReads(project, store, guard))).toEqual({ commit: head, rebuilding: false, since: null, target: head, due: false });
  });

  test("a running rebuild reports when its read began, so the page can tick its elapsed time, and none once it ends", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    expect((await getter(new GraphReads(project, store, guard), guard)("/api/graph/tree")).status).toBe(200);
    write(project, "src/d.ts", "export function d(): number {\n  return 4;\n}\n");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "fourth");
    const began = Date.UTC(2026, 11, 21, 9, 30, 0);
    let clock = began;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered = () => {};
    const inRead = new Promise<void>((resolve) => (entered = resolve));
    const reads = new GraphReads(
      project,
      store,
      guard,
      async (...args) => {
        entered();
        await held;
        return openView(...args);
      },
      () => clock,
    );
    const read = getter(reads, guard)("/api/graph/tree");
    await inRead;
    clock += 42_000;
    const running = await statusOf(reads);
    expect(running.rebuilding).toBe(true);
    expect(running.since).toBe(new Date(began).toISOString());
    release();
    expect((await read).status).toBe(200);
    const ended = await statusOf(reads);
    expect(ended.rebuilding).toBe(false);
    expect(ended.since).toBeNull();
  });

  test("status requests within the cache window share one read of git and the graph file; a later one, or one after a read, reads them again", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    let clock = 1_000_000;
    const reads = new GraphReads(project, store, guard, openView, () => clock);
    expect((await getter(reads, guard)("/api/graph/tree")).status).toBe(200);
    const before = git(project, "rev-parse", "HEAD");
    expect(await statusOf(reads)).toEqual({ commit: before, rebuilding: false, since: null, target: before, due: false });

    write(project, "src/c.ts", "export function c(): number {\n  return 3;\n}\n");
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "third");
    const after = git(project, "rev-parse", "HEAD");
    // Inside the window: the answer read before the base branch moved, so git ran once.
    clock += STATUS_CACHE_MS - 1;
    expect(await statusOf(reads)).toEqual({ commit: before, rebuilding: false, since: null, target: before, due: false });
    // The window over: git and the graph file are read again.
    clock += 1;
    expect(await statusOf(reads)).toEqual({ commit: before, rebuilding: false, since: null, target: after, due: true });
    // A read brings the graph forward and drops the cached answer, so the next status sees it at once.
    expect((await getter(reads, guard)("/api/graph/tree")).status).toBe(200);
    expect(await statusOf(reads)).toEqual({ commit: after, rebuilding: false, since: null, target: after, due: false });
  });
});

// While a real rebuild runs (code-graph builds off the caller's thread since 0.1.0-dev.25), the
// dashboard answers a status request before the rebuild ends and says `rebuilding: true`; a second
// graph read that arrives meanwhile waits its turn and shares the finished rebuild. The graph it
// leaves is current until the resolution strategy changes.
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
const PORT = 4323;
/** Files in the graph: enough that the build outlasts a status request. */
const FILES = 400;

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

  const request = (route: string) => Object.assign(new Request(`http://${HOST}:${PORT}${route}`, { headers: { host: `${HOST}:${PORT}` } }), { params: {} });

  test("answers a status request before the rebuild ends with rebuilding true, and two reads share the one rebuild", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    let opens = 0;
    let builtMs = 0;
    const reads = new GraphReads(project, store, guard, async (...args) => {
      opens++;
      const began = performance.now();
      try {
        return await openView(...args);
      } finally {
        builtMs = Math.max(builtMs, performance.now() - began);
      }
    });
    const routes = new DashboardRoutes(store, HUMAN, {} as never, guard, reads, {} as never, {} as never).table(null);
    expect((await routes["/api/graph/tree"](request("/api/graph/tree"))).status).toBe(200);

    for (let i = 1; i <= FILES; i++) writeFileSync(path.join(project, `src/m${i}.ts`), source(i));
    git(project, "add", "-A");
    git(project, "commit", "-q", "-m", "many files");
    const head = git(project, "rev-parse", "HEAD");

    let settled = 0;
    const firstRead = routes["/api/graph/tree"](request("/api/graph/tree")).then((res) => (settled++, res));
    const secondRead = routes["/api/graph/tree"](request("/api/graph/tree")).then((res) => (settled++, res));
    // Let the first read reach its build before asking.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const asked = performance.now();
    const status = (await routes["/api/graph/status"](request("/api/graph/status")).json()) as GraphStatus;
    const answeredMs = performance.now() - asked;
    expect(settled).toBe(0);
    expect(status.rebuilding).toBe(true);
    expect(status.target).toBe(head);

    expect((await firstRead).status).toBe(200);
    expect((await secondRead).status).toBe(200);
    expect(answeredMs).toBeLessThan(builtMs / 2);
    // The second read found the graph current: both opened it, but only one built.
    expect(opens).toBe(3);
    const after = (await reads.status(request("/api/graph/status")).json()) as GraphStatus;
    expect(after).toEqual({ commit: head, rebuilding: false, since: null, target: head, due: false });
  });

  test("a built graph is current: a read of it is no rebuild, until the resolution strategy changes at the same commit", async () => {
    const guard = new RequestGuard();
    guard.listenOn(PORT);
    const head = git(project, "rev-parse", "HEAD");
    let seen: GraphStatus | null = null;
    const reads: GraphReads = new GraphReads(project, store, guard, async (...args) => {
      seen = (await reads.status(request("/api/graph/status")).json()) as GraphStatus;
      return openView(...args);
    });
    const routes = new DashboardRoutes(store, HUMAN, {} as never, guard, reads, {} as never, {} as never).table(null);
    const statusNow = async () => (await new GraphReads(project, store, guard).status(request("/api/graph/status")).json()) as GraphStatus;
    expect((await routes["/api/graph/tree"](request("/api/graph/tree"))).status).toBe(200);
    expect(seen!.rebuilding).toBe(false);
    expect(await statusNow()).toEqual({ commit: head, rebuilding: false, since: null, target: head, due: false });

    writeSetting(store, HUMAN, "graph_resolution", "type-based");
    try {
      expect(await statusNow()).toEqual({ commit: head, rebuilding: false, since: null, target: head, due: true });
      // While a read of it runs, the status says a rebuild runs.
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let entered = () => {};
      const inRead = new Promise<void>((resolve) => (entered = resolve));
      const slow = new GraphReads(project, store, guard, async (...args) => {
        entered();
        await held;
        return openView(...args);
      });
      const read = new DashboardRoutes(store, HUMAN, {} as never, guard, slow, {} as never, {} as never).table(null)["/api/graph/tree"](request("/api/graph/tree"));
      await inRead;
      expect(await (await slow.status(request("/api/graph/status"))).json()).toEqual({ commit: head, rebuilding: true, since: expect.any(String), target: head, due: true });
      // Back to the strategy the graph was built by before the read goes on, so the read builds nothing.
      writeSetting(store, HUMAN, "graph_resolution", "name-based");
      release();
      expect((await read).status).toBe(200);
    } finally {
      writeSetting(store, HUMAN, "graph_resolution", "name-based");
    }
  });
});

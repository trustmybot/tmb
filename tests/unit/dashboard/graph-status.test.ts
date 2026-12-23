// The Code page's graph status: GET /api/graph/status answers the commit the graph is at, and while
// a read runs that rebuilds it, that a rebuild runs, since when and to which commit, without waiting
// for the read. The graph's rows are made by hand; a real build is in tests/integration/dashboard.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { GraphReads, type GraphStatus, STATUS_CACHE_MS } from "../../../src/dashboard/graph/index.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import { git } from "../../lib/git.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { handOpen, insertGraph, insertLayer } from "./graph-rows.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PORT = 4322;

describe("the graph's status", () => {
  let record: TestRecord;
  let first: string;
  let guard: RequestGuard;

  beforeEach(() => {
    record = openRecord({ base_branch: "main" });
    first = gitRepo(record.dir, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    guard = new RequestGuard();
    guard.listenOn(PORT);
  });

  afterEach(() => record.close());

  const request = (route: string) => Object.assign(new Request(`http://${HOST}:${PORT}${route}`, { headers: { host: `${HOST}:${PORT}` } }), { params: {} });
  const statusOf = async (reads: GraphReads) => (await reads.status(request("/api/graph/status")).json()) as GraphStatus;
  const treeOf = (reads: GraphReads) => new DashboardRoutes(record.store, { kind: "human" }, {} as never, guard, reads, {} as never, {} as never).table(null)["/api/graph/tree"](request("/api/graph/tree"));

  /** The record's graph with no files, so a read of its top folder answers. */
  const emptyGraph = () => {
    const db = record.openGraph();
    insertGraph(db, { files: {} });
    db.close();
  };

  test("answers at once while a read is rebuilding the graph, with when it began, and a second read waits its turn", async () => {
    emptyGraph();
    const began = Date.UTC(2026, 11, 21, 9, 30, 0);
    let clock = began;
    let opens = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered = () => {};
    const inRead = new Promise<void>((resolve) => (entered = resolve));
    const reads = new GraphReads(
      record.dir,
      record.store,
      guard,
      handOpen(() => record.openGraph(), first, () => {
        opens++;
        entered();
        return held;
      }),
      () => clock,
    );
    // Never built yet: the graph is at no commit, and no rebuild runs.
    expect(await statusOf(reads)).toEqual({ commit: null, rebuilding: false, since: null, target: first, due: true });

    const read = treeOf(reads);
    const second = treeOf(reads);
    await inRead;
    clock += 42_000;
    expect(await statusOf(reads)).toEqual({ commit: null, rebuilding: true, since: new Date(began).toISOString(), target: first, due: true });
    expect(opens).toBe(1);
    release();
    expect((await read).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(opens).toBe(2);
    expect(await statusOf(reads)).toMatchObject({ rebuilding: false, since: null });
  });

  test("status requests within the cache window share one read of git and the graph file; a later one, or one after a read, reads them again", async () => {
    emptyGraph();
    const db = record.openGraph();
    insertLayer(db, first);
    db.close();
    let clock = 1_000_000;
    const reads = new GraphReads(record.dir, record.store, guard, handOpen(() => record.openGraph(), first), () => clock);
    expect(await statusOf(reads)).toMatchObject({ commit: first, target: first });

    const after = commitFiles(record.dir, { "b.txt": "b\n" }, "second");
    expect(git(record.dir, "rev-parse", "main")).toBe(after);
    // Inside the window: the answer read before the base branch moved, so git ran once.
    clock += STATUS_CACHE_MS - 1;
    expect(await statusOf(reads)).toMatchObject({ commit: first, target: first });
    // The window over: git and the graph file are read again.
    clock += 1;
    expect(await statusOf(reads)).toEqual({ commit: first, rebuilding: false, since: null, target: after, due: true });
    // A read may bring the graph forward, so it drops the cached answer and the next status sees it at once.
    const moved = record.openGraph();
    insertLayer(moved, after);
    moved.close();
    expect(await statusOf(reads)).toMatchObject({ commit: first });
    expect((await treeOf(reads)).status).toBe(200);
    expect(await statusOf(reads)).toMatchObject({ commit: after, target: after });
  });
});

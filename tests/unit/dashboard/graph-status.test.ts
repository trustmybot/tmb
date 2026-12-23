// The Code page's graph status: GET /api/graph/status answers the commit the graph is at and whether
// the next read asks for a build, from one read of git and the graph file shared by every tab that
// polls it. What it says while a build runs is in graph-read-builds.test.ts.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type GraphStatus, STATUS_CACHE_MS } from "../../../src/dashboard/graph/index.ts";
import { git } from "../../lib/git.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { graphDashboard, heldRunner } from "./graph-dashboard.ts";
import { insertLayer } from "./graph-rows.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

describe("the graph's status", () => {
  let record: TestRecord;
  let first: string;

  beforeEach(() => {
    record = openRecord({ base_branch: "main" });
    first = gitRepo(record.dir, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
  });

  afterEach(() => record.close());

  const at = (commit: string) => {
    const db = record.openGraph();
    insertLayer(db, commit);
    db.close();
  };

  test("answers no commit for a graph not built yet, and that the next read asks for its build", async () => {
    const { get } = graphDashboard(record, heldRunner().runner);
    expect(await (await get("/api/graph/status")).json()).toEqual({ commit: null, rebuilding: false, since: null, target: first, due: true });
  });

  test("status requests within the cache window share one read of git and the graph file; a later one, or one after a build, reads them again", async () => {
    at(first);
    let clock = 1_000_000;
    const { runner, calls, nextStart } = heldRunner();
    const { get, post } = graphDashboard(record, runner, () => clock);
    const statusNow = async () => (await (await get("/api/graph/status")).json()) as GraphStatus;
    expect(await statusNow()).toMatchObject({ commit: first, target: first });

    const after = commitFiles(record.dir, { "b.txt": "b\n" }, "second");
    expect(git(record.dir, "rev-parse", "main")).toBe(after);
    // Inside the window: the answer read before the base branch moved, so git ran once.
    clock += STATUS_CACHE_MS - 1;
    expect(await statusNow()).toMatchObject({ commit: first, target: first });
    // The window over: git and the graph file are read again.
    clock += 1;
    expect(await statusNow()).toEqual({ commit: first, rebuilding: false, since: null, target: after, due: true });
    // A build moves the graph, so its end drops the cached answer and the next status sees it at once.
    const started = nextStart();
    await post({});
    await started;
    expect(await statusNow()).toMatchObject({ commit: first, rebuilding: true });
    at(after);
    calls[0]!.end({ exitCode: 0, stdout: JSON.stringify({ repo: null, files: 2 }) });
    await Bun.sleep(0);
    expect(await statusNow()).toMatchObject({ commit: after, target: after, rebuilding: false });
  });
});

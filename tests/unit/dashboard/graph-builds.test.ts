// Code graph builds started from the Code Graph page: POST /api/graph/build runs a build of this tmb in the
// project folder as a child process, one repo with --repo or every repo in one run, never two at
// once; GET /api/graph/builds answers each repo's build; a read of a repo being built is refused, and
// a read of a repo with no graph says why in words instead of a bare error.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type BuildRunner, childIndexer, GraphBuilds, GraphReads, indexCommand, lastLines, ownCommand, REASON_LINES } from "../../../src/dashboard/graph/index.ts";
import { HOST, RequestGuard } from "../../../src/dashboard/http/index.ts";
import { DashboardRoutes } from "../../../src/dashboard/routes/routes.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { git } from "../../lib/git.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { handOpen, insertGraph } from "./graph-rows.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PORT = 4323;
const SELF = ["/bin/tmb"];

let record: TestRecord;
let scratch: string;
let store: Store;

beforeAll(() => {
  record = openRecord();
  ({ dir: scratch, store } = record);
  gitRepo(path.join(scratch, "shop"), { "src/main.ts": "export function checkout(): number {\n  return 1;\n}\n" });
  gitRepo(path.join(scratch, "api"), { "src/app.ts": "export function serve(): number {\n  return 1;\n}\n" });
  mkdirSync(path.join(scratch, "empty"), { recursive: true });
  git(path.join(scratch, "empty"), "init", "-q", "-b", "main");
  gitRepo(path.join(scratch, "broken"), { "src/b.ts": "export function b(): void {}\n" });
  record.set("repos", { shop: { base_branch: "main" }, api: { base_branch: "main" }, empty: { base_branch: "main" }, broken: { base_branch: "main" } });
  mkdirSync(path.dirname(record.graphFile("broken")), { recursive: true });
  writeFileSync(record.graphFile("broken"), "not a graph");
});

afterAll(() => record.close());

/** The graph of shop, holding no file, so a read of its top folder answers. */
function shopGraph() {
  const db = record.openGraph("shop");
  insertGraph(db, { files: {} });
  return db;
}

/** A read with no graph to open, as a repo with none gives. */
const nothingToOpen = handOpen(() => {
  throw new Error("no graph to open");
});

/** A build runner the test ends by hand: each call is recorded with its command and folder, and waits for `end`. */
function heldRunner() {
  const calls: { command: readonly string[]; cwd: string; end: (result: { exitCode: number; stdout?: string; stderr?: string }) => void }[] = [];
  let started = () => {};
  const runner: BuildRunner = (command, cwd) =>
    new Promise((resolve) => {
      calls.push({ command, cwd, end: ({ exitCode, stdout = "", stderr = "" }) => resolve({ exitCode, stdout, stderr }) });
      started();
    });
  const nextStart = () => new Promise<void>((resolve) => (started = resolve));
  return { runner, calls, nextStart };
}

/** The exit and answer of a run that built each of `repos`. */
const built = (...repos: string[]) => ({ exitCode: 0, stdout: JSON.stringify(repos.map((repo) => ({ repo, files: 1 }))) });

function dashboard(runner: BuildRunner, open: ConstructorParameters<typeof GraphReads>[3] = nothingToOpen) {
  const guard = new RequestGuard();
  guard.listenOn(PORT);
  const builds = new GraphBuilds(scratch, store, childIndexer(scratch, runner, () => SELF));
  const reads = new GraphReads(scratch, store, guard, open, undefined, builds);
  const routes = new DashboardRoutes(store, HUMAN, {} as never, guard, reads, {} as never, {} as never).table(null);
  const request = (route: string, init: RequestInit = {}) =>
    Object.assign(new Request(`http://${HOST}:${PORT}${route}`, { ...init, headers: { host: `${HOST}:${PORT}`, ...(init.headers as Record<string, string>) } }), { params: {} });
  const get = async (route: string) => {
    const [pathname] = route.split("?") as [keyof typeof routes];
    return (routes[pathname] as (req: Request) => Response | Promise<Response>)(request(route));
  };
  const post = (body: unknown, token: string = guard.token) =>
    routes["/api/graph/build"].POST(request("/api/graph/build", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-tmb-token": token } }));
  const buildsNow = async () => ((await (await get("/api/graph/builds")).json()) as { builds: { repo: string; state: string; reason?: string }[] }).builds;
  return { get, post, buildsNow };
}

describe("the build's command", () => {
  test("is this tmb's own executable, plus its entry file when run from source", () => {
    expect(ownCommand("/$bunfs/root/tmb", "/usr/local/bin/tmb")).toEqual(["/usr/local/bin/tmb"]);
    expect(ownCommand("B:/~BUN/root/tmb.exe", "C:\\tmb.exe")).toEqual(["C:\\tmb.exe"]);
    expect(ownCommand("/src/tmb/src/cli/index.ts", "/usr/bin/bun")).toEqual(["/usr/bin/bun", "/src/tmb/src/cli/index.ts"]);
  });

  test("indexes one repo with --repo, or every repo in one run, and reparses all with --rebuild", () => {
    expect(indexCommand("shop", false, SELF)).toEqual(["/bin/tmb", "dashboard", "--build-graph", "--repo", "shop"]);
    expect(indexCommand("shop", true, SELF)).toEqual(["/bin/tmb", "dashboard", "--build-graph", "--repo", "shop", "--rebuild"]);
    expect(indexCommand(null, false, SELF)).toEqual(["/bin/tmb", "dashboard", "--build-graph"]);
  });

  test("a failure's reason is its last lines that hold text", () => {
    const output = Array.from({ length: REASON_LINES + 5 }, (_, i) => `line ${i}`).join("\n\n");
    const reason = lastLines(output);
    expect(reason.split("\n")).toHaveLength(REASON_LINES);
    expect(reason.endsWith(`line ${REASON_LINES + 4}`)).toBe(true);
    expect(lastLines("\n \n")).toBe("");
  });
});

describe("POST /api/graph/build", () => {
  test("runs the index for the named repo in the project folder and answers at once; a second request starts nothing and says it runs", async () => {
    const { runner, calls, nextStart } = heldRunner();
    const { post, buildsNow, get } = dashboard(runner);
    const started = nextStart();
    const first = await post({ repo: "shop" });
    expect(first.status).toBe(200);
    expect(((await first.json()) as any).builds).toEqual([{ repo: "shop", started: true, state: "queued", message: "building the code graph of shop" }]);
    await started;
    expect(calls.map((c) => [c.command, c.cwd])).toEqual([[["/bin/tmb", "dashboard", "--build-graph", "--repo", "shop"], scratch]]);

    const again = await post({ repo: "shop" });
    expect(((await again.json()) as any).builds).toEqual([{ repo: "shop", started: false, state: "running", message: "the code graph of shop is already being built" }]);
    expect(calls).toHaveLength(1);

    const running = (await buildsNow()).find((b) => b.repo === "shop")!;
    expect(running).toMatchObject({ state: "running", since: expect.any(String), rebuild: false });
    // The page's status shows the build as a rebuild running, with when it began.
    expect(await (await get("/api/graph/status?repo=shop")).json()).toMatchObject({ rebuilding: true, since: (running as any).since });
    // Other reads answer while it runs.
    expect((await get("/api/graph/repo-cards")).status).toBe(200);

    calls[0]!.end(built("shop"));
    await Bun.sleep(0);
    expect((await buildsNow()).find((b) => b.repo === "shop")).toMatchObject({ state: "succeeded", endedAt: expect.any(String) });
    expect(await (await get("/api/graph/status?repo=shop")).json()).toMatchObject({ rebuilding: false, since: null });
  });

  test("a read of a repo being built is refused as building, never a second build", async () => {
    const { runner, calls, nextStart } = heldRunner();
    const { post, get } = dashboard(runner);
    const started = nextStart();
    await post({ repo: "api", rebuild: true });
    await started;
    expect(calls[0]!.command).toEqual(["/bin/tmb", "dashboard", "--build-graph", "--repo", "api", "--rebuild"]);
    const read = await get("/api/graph/tree?repo=api");
    expect(read.status).toBe(409);
    expect(((await read.json()) as any).error).toBe("building");
    calls[0]!.end(built("api"));
  });

  test("never two writers to one graph: a build waits for a read that may update it, and reads after its start are refused", async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered = () => {};
    const inRead = new Promise<void>((resolve) => (entered = resolve));
    const { runner, calls, nextStart } = heldRunner();
    const { post, get, buildsNow } = dashboard(
      runner,
      handOpen(shopGraph, "c0ffee", () => {
        entered();
        return held;
      }),
    );
    // A read of shop is under way and may update its graph.
    const read = get("/api/graph/tree?path=.&repo=shop");
    await inRead;
    const started = nextStart();
    expect((await post({ repo: "shop" })).status).toBe(200);
    await Bun.sleep(20);
    // The build waits for the read's turn to end: no child runs while the read may write.
    expect(calls).toHaveLength(0);
    expect((await buildsNow()).find((b) => b.repo === "shop")!.state).toBe("queued");
    release();
    expect((await read).status).toBe(200);
    await started;
    expect(calls).toHaveLength(1);
    // While the build runs, a read of shop updates nothing: it is refused, and status shows the build.
    const refused = await get("/api/graph/tree?path=.&repo=shop");
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe("building");
    expect(await (await get("/api/graph/status?repo=shop")).json()).toMatchObject({ rebuilding: true, target: git(path.join(scratch, "shop"), "rev-parse", "main") });
    calls[0]!.end(built("shop"));
    await Bun.sleep(0);
    expect(await (await get("/api/graph/status?repo=shop")).json()).toMatchObject({ rebuilding: false, since: null });
  });

  test("builds run one after another", async () => {
    const { runner, calls, nextStart } = heldRunner();
    const { post, buildsNow } = dashboard(runner);
    const started = nextStart();
    await post({ repo: "shop" });
    await post({ repo: "api" });
    await started;
    expect(calls).toHaveLength(1);
    expect((await buildsNow()).find((b) => b.repo === "api")!.state).toBe("queued");
    const second = nextStart();
    calls[0]!.end(built("shop"));
    await second;
    expect(calls.map((c) => c.command[c.command.indexOf("--repo") + 1])).toEqual(["shop", "api"]);
    calls[1]!.end(built("api"));
  });

  test("a failed build keeps its last output lines as the reason", async () => {
    const { runner, calls, nextStart } = heldRunner();
    const { post, buildsNow } = dashboard(runner);
    const started = nextStart();
    await post({ repo: "broken" });
    await started;
    calls[0]!.end({ exitCode: 1, stderr: "broken: file is not a database\n" });
    await Bun.sleep(0);
    expect((await buildsNow()).find((b) => b.repo === "broken")).toMatchObject({ state: "failed", reason: "broken: file is not a database" });
  });

  test("one repo's run that exits 0 and leaves its graph as it is fails with what the run said", async () => {
    const { runner, calls, nextStart } = heldRunner();
    const { post, buildsNow } = dashboard(runner);
    const started = nextStart();
    await post({ repo: "shop" });
    await started;
    calls[0]!.end({ exitCode: 0, stdout: JSON.stringify([{ repo: "shop", skipped: "Left the code graph as it is." }]) });
    await Bun.sleep(0);
    expect((await buildsNow()).find((b) => b.repo === "shop")).toMatchObject({ state: "failed", reason: "not built: Left the code graph as it is." });
  });

  test.each([
    ["nothing", ""],
    ["an empty list", "[]"],
    ["text that is not JSON", "done"],
    ["only another repo", built("api").stdout],
  ])("a run that exits 0 and answers %s fails the build of the repo asked for", async (_, stdout) => {
    const { runner, calls, nextStart } = heldRunner();
    const { post, buildsNow } = dashboard(runner);
    const started = nextStart();
    await post({ repo: "shop" });
    await started;
    calls[0]!.end({ exitCode: 0, stdout });
    await Bun.sleep(0);
    expect((await buildsNow()).find((b) => b.repo === "shop")).toMatchObject({ state: "failed", reason: "the build gave no result for shop" });
  });

  test("the project's one repo, named null on both sides, is built or has no result", async () => {
    const outcomeOf = async (stdout: string) => (await childIndexer(scratch, async () => ({ exitCode: 0, stdout, stderr: "" }), () => SELF)(null, false))(null);
    expect(await outcomeOf(JSON.stringify({ repo: null, files: 1 }))).toEqual({ ok: true });
    expect(await outcomeOf("")).toEqual({ ok: false, reason: "the build gave no result for the project's repo" });
  });

  test("a build that cannot start fails with why", async () => {
    const { post, buildsNow } = dashboard(() => Promise.reject(new Error("no such file /bin/tmb")));
    await post({ repo: "shop" });
    await Bun.sleep(0);
    expect((await buildsNow()).find((b) => b.repo === "shop")).toMatchObject({ state: "failed", reason: "the build could not start: no such file /bin/tmb" });
  });

  test("a repo with no commit is refused in words; one that is no repo of the workspace is not found", async () => {
    const { post } = dashboard(heldRunner().runner);
    const empty = await post({ repo: "empty" });
    expect(empty.status).toBe(409);
    expect(((await empty.json()) as any).message).toBe("empty has no commit on its base branch main yet, so it has no code to build a graph from");
    expect((await post({ repo: "nope" })).status).toBe(404);
    expect((await post({ repo: 3 })).status).toBe(400);
    expect((await post({ repo: "shop", all: true })).status).toBe(400);
  });

  test("needs the page's token, as every change does", async () => {
    const { runner, calls } = heldRunner();
    const { post } = dashboard(runner);
    expect((await post({ repo: "shop" }, "wrong")).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  test("all runs one index for every repo with a commit, and tells each repo's outcome from its answer", async () => {
    const { runner, calls, nextStart } = heldRunner();
    const { post, buildsNow } = dashboard(runner);
    const started = nextStart();
    const answer = ((await (await post({ all: true })).json()) as any).builds;
    expect(answer.map((b: any) => [b.repo, b.started])).toEqual([
      ["api", true],
      ["broken", true],
      ["empty", false],
      ["shop", true],
    ]);
    expect(answer.find((b: any) => b.repo === "empty").message).toContain("has no commit");
    await started;
    expect(calls.map((c) => [c.command, c.cwd])).toEqual([[["/bin/tmb", "dashboard", "--build-graph"], scratch]]);
    expect((await buildsNow()).map((b) => [b.repo, b.state])).toEqual([
      ["api", "running"],
      ["broken", "running"],
      ["empty", "idle"],
      ["shop", "running"],
    ]);
    // A second request for all while it runs starts nothing.
    expect(((await (await post({ all: true })).json()) as any).builds.filter((b: any) => b.started)).toEqual([]);
    calls[0]!.end({
      exitCode: 1,
      stdout: JSON.stringify([{ repo: "api", files: 1 }, { repo: "broken", error: "file is not a database" }, { repo: "empty", skipped: "no commit yet" }, { repo: "shop", files: 1 }]),
    });
    await Bun.sleep(0);
    expect((await buildsNow()).map((b) => [b.repo, b.state, b.reason])).toEqual([
      ["api", "succeeded", undefined],
      ["broken", "failed", "file is not a database"],
      ["empty", "idle", undefined],
      ["shop", "succeeded", undefined],
    ]);
  });
});

describe("a graph read with no graph to answer from", () => {
  test("says why in words: no commit on the base branch, or a graph file that cannot be read", async () => {
    const { get } = dashboard(heldRunner().runner);
    const empty = await get("/api/graph/tree?repo=empty");
    expect(empty.status).toBe(409);
    expect(await empty.json()).toEqual({ error: "no_commit", message: "empty has no commit on its base branch yet, so it has no code to build a graph from" });
    const broken = await get("/api/graph/tree?repo=broken");
    expect(broken.status).toBe(409);
    const body = (await broken.json()) as { error: string; message: string };
    expect(body.error).toBe("unreadable");
    expect(body.message).toContain("the code graph of broken cannot be read");
  });

  test("the cards tell a repo with no commit from one not built yet", async () => {
    const { get } = dashboard(heldRunner().runner);
    const cards = ((await (await get("/api/graph/repo-cards")).json()) as { repos: { repo: string; state: string }[] }).repos;
    expect(cards.find((c) => c.repo === "empty")).toEqual({ repo: "empty", state: "no_commit" });
    expect(cards.find((c) => c.repo === "broken")!.state).toBe("unreadable");
  });
});

test("the button's child process builds the repo it names and leaves the others untouched", async () => {
  const fixture = openRecord();
  try {
    for (const repo of ["shop", "api"]) gitRepo(path.join(fixture.dir, repo), { "a.ts": "export function pick(): void {}\n" });
    fixture.set("repos", { shop: { base_branch: "main" }, api: { base_branch: "main" } });
    fixture.set("graph_resolution", "name-based");
    const self = [process.execPath, `--config=${path.join(REPO_ROOT, "bunfig.toml")}`, path.join(REPO_ROOT, "src", "cli", "index.ts")];
    const builds = new GraphBuilds(fixture.dir, fixture.store, childIndexer(fixture.dir, undefined, () => self));
    builds.start({ repo: "shop" });
    while (builds.busy("shop")) await Bun.sleep(50);
    expect(builds.list().map((b) => [b.repo, b.state])).toEqual([
      ["api", "idle"],
      ["shop", "succeeded"],
    ]);
    expect(existsSync(fixture.graphFile("shop"))).toBe(true);
    expect(existsSync(fixture.graphFile("api"))).toBe(false);
  } finally {
    fixture.close();
  }
});

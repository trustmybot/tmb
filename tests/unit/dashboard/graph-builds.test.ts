// Code graph builds started from the Code Graph page: POST /api/graph/build runs a build of this tmb in the
// project folder as a child process, one repo after another, never two at once; GET /api/graph/builds
// answers each repo's build; and a read of a repo no build can help says why in words. The builds a
// read starts are in graph-read-builds.test.ts.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type BuildRunner, childIndexer, GraphBuilds, indexCommand, lastLines, ownCommand, REASON_LINES } from "../../../src/dashboard/graph/index.ts";
import { git } from "../../lib/git.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { built, graphDashboard, heldRunner, SELF } from "./graph-dashboard.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let record: TestRecord;
let scratch: string;

beforeAll(() => {
  record = openRecord();
  scratch = record.dir;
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

const dashboard = (runner: BuildRunner) => graphDashboard(record, runner);

describe("the build's command", () => {
  test("is this tmb's own executable, plus its entry file when run from source", () => {
    expect(ownCommand("/$bunfs/root/tmb", "/usr/local/bin/tmb")).toEqual(["/usr/local/bin/tmb"]);
    expect(ownCommand("B:/~BUN/root/tmb.exe", "C:\\tmb.exe")).toEqual(["C:\\tmb.exe"]);
    expect(ownCommand("/src/tmb/src/cli/index.ts", "/usr/bin/bun")).toEqual(["/usr/bin/bun", "/src/tmb/src/cli/index.ts"]);
  });

  test("indexes one repo with --repo, or the project's one repo, and reparses all with --rebuild", () => {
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
    expect(((await first.json()) as any).builds).toEqual([{ repo: "shop", started: true, state: "running", message: "building the code graph of shop" }]);
    await started;
    expect(calls.map((c) => [c.command, c.cwd])).toEqual([[["/bin/tmb", "dashboard", "--build-graph", "--repo", "shop"], scratch]]);

    const again = await post({ repo: "shop" });
    expect(((await again.json()) as any).builds).toEqual([{ repo: "shop", started: false, state: "running", message: "the code graph of shop is already being built" }]);
    expect(calls).toHaveLength(1);

    const running = (await buildsNow()).find((b) => b.repo === "shop")!;
    expect(running).toMatchObject({ state: "running", since: expect.any(String), rebuild: false, target: git(path.join(scratch, "shop"), "rev-parse", "main") });
    // The page's status shows the build as a rebuild running, with when it began.
    expect(await (await get("/api/graph/status?repo=shop")).json()).toMatchObject({ rebuilding: true, since: (running as any).since });
    // Other reads answer while it runs.
    expect((await get("/api/graph/repo-cards")).status).toBe(200);

    calls[0]!.end(built("shop"));
    await Bun.sleep(0);
    expect((await buildsNow()).find((b) => b.repo === "shop")).toMatchObject({ state: "succeeded", endedAt: expect.any(String) });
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
    const outcomeOf = async (stdout: string) => (await childIndexer(scratch, async () => ({ exitCode: 0, stdout, stderr: "" }), () => SELF)(null, false));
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

  test("all builds every repo with a commit, one after another, and tells each repo's own state and outcome", async () => {
    const { runner, calls, nextStart, repos } = heldRunner();
    const { post, buildsNow } = dashboard(runner);
    let started = nextStart();
    const answer = ((await (await post({ all: true })).json()) as any).builds;
    expect(answer.map((b: any) => [b.repo, b.started])).toEqual([
      ["api", true],
      ["broken", true],
      ["empty", false],
      ["shop", true],
    ]);
    expect(answer.find((b: any) => b.repo === "empty").message).toContain("has no commit");
    await started;
    expect(calls.map((c) => [c.command, c.cwd])).toEqual([[["/bin/tmb", "dashboard", "--build-graph", "--repo", "api"], scratch]]);
    expect((await buildsNow()).map((b) => [b.repo, b.state])).toEqual([
      ["api", "running"],
      ["broken", "queued"],
      ["empty", "idle"],
      ["shop", "queued"],
    ]);
    // A second request for all while it runs starts nothing.
    expect(((await (await post({ all: true })).json()) as any).builds.filter((b: any) => b.started)).toEqual([]);
    started = nextStart();
    calls[0]!.end(built("api"));
    await started;
    started = nextStart();
    calls[1]!.end({ exitCode: 1, stdout: JSON.stringify([{ repo: "broken", error: "file is not a database" }]) });
    await started;
    expect((await buildsNow()).map((b) => [b.repo, b.state, b.reason])).toEqual([
      ["api", "succeeded", undefined],
      ["broken", "failed", "file is not a database"],
      ["empty", "idle", undefined],
      ["shop", "running", undefined],
    ]);
    calls[2]!.end(built("shop"));
    await Bun.sleep(0);
    expect((await buildsNow()).find((b) => b.repo === "shop")!.state).toBe("succeeded");
    expect(repos()).toEqual(["api", "broken", "shop"]);
  });

  test("a repo's button and all pressed in the same instant, in either order, build that repo once, shown running until its outcome", async () => {
    for (const asked of [[{ repo: "shop" }, { all: true }], [{ all: true }, { repo: "shop" }]]) {
      const { runner, calls, nextStart, repos } = heldRunner();
      const { post, buildOf } = dashboard(runner);
      let started = nextStart();
      await Promise.all(asked.map((body) => post(body)));
      for (let ended = 0; ended < 3; ended++) {
        await started;
        const repo = repos()[ended]!;
        expect((await buildOf(repo)).state).toBe("running");
        started = nextStart();
        calls[ended]!.end(repo === "shop" ? { exitCode: 1, stderr: "disk full" } : built(repo));
        await Bun.sleep(0);
      }
      expect(await buildOf("shop")).toMatchObject({ state: "failed", reason: "disk full" });
      await Bun.sleep(20);
      expect(repos().toSorted()).toEqual(["api", "broken", "shop"]);
    }
  });

  test("a rebuild from scratch asked for while the repo's build is still queued makes that one build reparse every file", async () => {
    const { runner, calls, nextStart } = heldRunner();
    const { post } = dashboard(runner);
    let started = nextStart();
    await post({ repo: "api" });
    await post({ repo: "shop" });
    expect(((await (await post({ repo: "shop", rebuild: true })).json()) as any).builds[0]).toMatchObject({ started: false, state: "queued" });
    await started;
    started = nextStart();
    calls[0]!.end(built("api"));
    await started;
    expect(calls[1]!.command).toEqual(["/bin/tmb", "dashboard", "--build-graph", "--repo", "shop", "--rebuild"]);
    calls[1]!.end(built("shop"));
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
    while (["queued", "running"].includes(builds.of("shop")!.state)) await Bun.sleep(50);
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

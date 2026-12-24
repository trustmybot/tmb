// The Human builds code graphs from the dashboard (the Code Graph page's buttons): the dashboard,
// started from another folder than the project's, runs the build as a child process in the project
// folder, keeps answering while it runs, and the graph reads answer once it ends. A page opened on a
// repo with no graph starts its build and shows the graph when the build ends.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { childIndexer, GraphBuilds } from "../../../src/dashboard/graph/index.ts";
import { openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import { openRecord } from "../../lib/record.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const CLI = path.join(REPO_ROOT, "src", "cli", "index.ts");

let scratch: string;
let project: string;
let elsewhere: string;
let child: ChildProcess;
let base: string;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-builds-")));
  project = path.join(scratch, "ws");
  elsewhere = path.join(scratch, "elsewhere");
  mkdirSync(elsewhere, { recursive: true });
  gitRepo(path.join(project, "shop"), { "src/main.ts": "export function checkout(): number {\n  return 1;\n}\n" });
  gitRepo(path.join(project, "api"), { "src/app.ts": "export function serve(): number {\n  return 1;\n}\n" });
  gitRepo(path.join(project, "docs"), { "src/page.ts": "export function first(): void {}\nexport function second(): void {}\n" });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  writeSetting(opened.store, { kind: "human" }, "repos", { shop: { base_branch: "main" }, api: { base_branch: "main" }, docs: { base_branch: "main" } });
  writeSetting(opened.store, { kind: "human" }, "graph_resolution", "name-based");
  opened.store.close();
  // Started from a folder that is not the project's: the build must still run in the project folder.
  child = spawn(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, CLI, "dashboard", "--port", "0", "--project", project], { cwd: elsewhere, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr!.on("data", (chunk) => (stderr += String(chunk)));
  base = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`tmb dashboard did not start: ${stderr}`)), 30_000);
    child.once("exit", (code) => reject(new Error(`tmb dashboard exited ${code}: ${stderr}`)));
    createInterface({ input: child.stdout! }).on("line", (line) => {
      const match = /: (http:\/\/127\.0\.0\.1:\d+\/)$/.exec(line);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]!);
      }
    });
  });
}, 60_000);

afterAll(() => {
  child?.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const get = (route: string) => fetch(new URL(`api/${route}`, base));

async function post(body: unknown): Promise<Response> {
  const { token } = (await (await get("token")).json()) as { token: string };
  return fetch(new URL("api/graph/build", base), { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: JSON.stringify(body) });
}

type Build = { repo: string; state: string; reason?: string };

async function buildOf(repo: string): Promise<Build> {
  return ((await (await get("graph/builds")).json()) as { builds: Build[] }).builds.find((b) => b.repo === repo)!;
}

async function ended(repo: string): Promise<Build> {
  for (let tries = 0; tries < 200; tries++) {
    const build = await buildOf(repo);
    if (build.state !== "queued" && build.state !== "running") return build;
    await Bun.sleep(100);
  }
  throw new Error(`the build of ${repo} did not end`);
}

test("a build of one repo runs in the project folder while the dashboard answers, and its graph answers once it ends", async () => {
  expect(await buildOf("shop")).toEqual({ repo: "shop", state: "idle" });
  const answer = await post({ repo: "shop" });
  expect(answer.status).toBe(200);
  expect((await get("summary")).status).toBe(200);
  const build = await ended("shop");
  expect(build).toMatchObject({ state: "succeeded" });
  const tree = (await (await get("graph/tree?path=.&repo=shop")).json()) as { functions: number };
  expect(tree.functions).toBe(1);
  // --repo built shop alone.
  expect(((await (await get("graph/repo-cards")).json()) as { repos: { repo: string; state: string }[] }).repos.map((c) => [c.repo, c.state])).toEqual([
    ["api", "not_indexed"],
    ["docs", "not_indexed"],
    ["shop", "indexed"],
  ]);
});

test("a page opened on a repo with no graph starts its build, and shows the graph once it ends, without a reload", async () => {
  const steps: RenderStep[] = [{ hash: "#/code?repo=docs", texts: ["2 functions", "From the graph of main"] }];
  const page = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, path.join(import.meta.dir, "render-page.ts"), base, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8" });
  if (page.status !== 0) throw new Error(`the page did not render: ${page.stderr}`);
  const [shown] = JSON.parse(page.stdout) as RenderedStep[];
  expect(shown!.reads.filter((read) => read.includes("graph/tree?path=.&repo=docs")).length).toBeGreaterThan(1);
  expect(await buildOf("docs")).toMatchObject({ state: "succeeded" });
});

test("all builds every repo", async () => {
  expect((await post({ all: true })).status).toBe(200);
  expect(await ended("api")).toMatchObject({ state: "succeeded" });
  expect(await ended("shop")).toMatchObject({ state: "succeeded" });
  expect(await ended("docs")).toMatchObject({ state: "succeeded" });
  expect(((await (await get("graph/repo-cards")).json()) as { repos: { state: string }[] }).repos.map((c) => c.state)).toEqual(["indexed", "indexed", "indexed"]);
});

test("the button's child process builds the repo it names and leaves the others untouched", async () => {
  const fixture = openRecord();
  try {
    for (const repo of ["shop", "api"]) gitRepo(path.join(fixture.dir, repo), { "a.ts": "export function pick(): void {}\n" });
    fixture.set("repos", { shop: { base_branch: "main" }, api: { base_branch: "main" } });
    fixture.set("graph_resolution", "name-based");
    const self = [process.execPath, `--config=${path.join(REPO_ROOT, "bunfig.toml")}`, CLI];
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
